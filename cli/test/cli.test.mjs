import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  getMaxLocalEvidenceBytesForPath,
  MAX_LOCAL_EVIDENCE_BYTES,
  MAX_VIDEO_EVIDENCE_BYTES,
  runCli,
} from '../src/commands.mjs';
import {
  callMcpJsonRpc,
  CLAUDE_CODE_ADD_CMD,
  cleanPraxloopConfigs,
  clearDetectCliBinariesCache,
  CLI_USER_AGENT,
  detectCliBinaries,
  detectInstalledClientTargets,
  getNextArchivedConfigName,
  inspectPraxloopConfigHygiene,
  isClientConfiguredForCli,
  maskProjectToken,
  mergeCodexTomlConfig,
  mergeJsonMcpConfig,
  PRAXLOOP_MCP_URL,
  REFERENCE_IMAGE_EXTENSIONS,
  REFERENCES_README_TEXT,
  SUPPORTED_CLI_BINARIES,
  SUPPORTED_CLIENT_TARGETS,
} from '../src/config.mjs';
import { evaluateStopHookEnvelope, runStopHook } from '../src/hook.mjs';
import {
  acquireWakeLock,
  applyRunOverrides,
  buildAgentSpawnSpec,
  buildCmdExeCommandLine,
  buildSupervisorPrompt,
  createUnsafeCommandShimDir,
  createWakeLockManager,
  detectContextOrTurnLimit,
  extractServerStateFromEnvelope,
  formatDurationCompact,
  formatFailoverRail,
  killProcessTree,
  mapCliBinaryToClientName,
  mapClientNameToCliBinary,
  parseRateLimitSignal,
  parseResetTimestamp,
  PRODUCTION_COMPLETE_STAR_NOTE,
  renderStatusPanel,
  reportRunnerCooldown,
  resolveAgentOrder,
  shouldExitSupervisor,
  shouldPrintStarNote,
  shouldUseAnsiPanel,
  unwrapWindowsCmdShim,
} from '../src/run.mjs';
import {
  checkForCliUpdate,
  formatUpdateWarning,
  getUpdateCachePath,
  isNewerSemver,
  parseStrictSemver,
  readUpdateCache,
  shouldRunUpdateCheck,
  shouldUseYellowAnsi,
  UPDATE_CACHE_TTL_MS,
  UPDATE_NEGATIVE_CACHE_TTL_MS,
} from '../src/update-check.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '../bin/praxloop.mjs');

function makeStreamCapture({ isTTY = false, columns = 80 } = {}) {
  let buf = '';
  return {
    stream: {
      isTTY,
      columns,
      write(chunk) {
        buf += String(chunk);
        return true;
      },
    },
    read: () => buf,
  };
}

function makeTempWorkspace(t, projectName = 'project') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'praxloop-cli-test-'));
  const projectDir = path.join(root, projectName);
  const homeDir = path.join(root, 'home');
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, projectDir, homeDir, binDir };
}

async function startMockServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  return baseUrl;
}

function readReqBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

test('--version and help output via CLI entrypoint', () => {
  const ver = execFileSync(process.execPath, [BIN_PATH, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(ver, '0.7.0');

  const help = execFileSync(process.execPath, [BIN_PATH, 'help'], { encoding: 'utf8' });
  assert.match(help, /praxloop run/);
  assert.match(help, /--plain/);
  assert.match(help, /praxloop init/);
  assert.match(help, /praxloop clean/);
  assert.match(help, /praxloop doctor/);
  assert.match(help, /praxloop prefs/);
  assert.match(help, /praxloop tail/);
  assert.match(help, /praxloop hash/);
  assert.match(help, /praxloop open/);
  assert.match(help, /praxloop status/);
  assert.match(help, /praxloop check/);
  assert.match(help, /praxloop hook-stop/);
});

function makeOfflineFetch() {
  return async () => {
    throw new Error('offline in test');
  };
}

function makeMockMcpHandshakeFetch({ version = '1.9.0', toolCount = 22, sse = false } = {}) {
  return async (url, init = {}) => {
    const body = JSON.parse(String(init.body || '{}'));
    let rpcPayload;
    if (body.method === 'initialize') {
      rpcPayload = {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'praxloop', version },
        },
      };
    } else if (body.method === 'tools/list') {
      const tools = Array.from({ length: toolCount }, (_, idx) => ({
        name: `tool_${idx + 1}`,
        description: 'Mock tool',
        inputSchema: { type: 'object' },
      }));
      rpcPayload = { jsonrpc: '2.0', id: body.id, result: { tools } };
    } else {
      rpcPayload = { jsonrpc: '2.0', id: body.id, result: {} };
    }
    if (sse) {
      return new Response(`event: message\ndata: ${JSON.stringify(rpcPayload)}\n\n`, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    }
    return new Response(JSON.stringify(rpcPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

test('mergeJsonMcpConfig preserves existing top-level keys and servers', () => {
  const existing = JSON.stringify({
    theme: 'dark',
    mcpServers: {
      otherTool: { url: 'https://example.com/mcp' },
    },
  });
  const merged = JSON.parse(mergeJsonMcpConfig(existing, 'praxloop', { url: PRAXLOOP_MCP_URL }));
  assert.equal(merged.theme, 'dark');
  assert.deepEqual(merged.mcpServers.otherTool, { url: 'https://example.com/mcp' });
  assert.deepEqual(merged.mcpServers.praxloop, { url: PRAXLOOP_MCP_URL });
});

test('mergeCodexTomlConfig preserves existing sections and replaces existing praxloop block cleanly', () => {
  const initial = [
    'model = "gpt-5"',
    '',
    '[mcp_servers.other]',
    'url = "https://other.example/mcp"',
    '',
    '[mcp_servers.praxloop]',
    'url = "http://old.local/mcp"',
    '',
    '[profiles.fast]',
    'approval = "never"',
    '',
  ].join('\n');
  const merged = mergeCodexTomlConfig(initial, PRAXLOOP_MCP_URL);
  assert.match(merged, /model = "gpt-5"/);
  assert.match(merged, /\[mcp_servers\.other\]\r?\nurl = "https:\/\/other\.example\/mcp"/);
  assert.match(merged, /\[mcp_servers\.praxloop\]\r?\nurl = "https:\/\/praxloop\.pro\/mcp"/);
  assert.doesNotMatch(merged, /old\.local/);
  assert.match(merged, /\[profiles\.fast\]\r?\napproval = "never"/);
});

test('init creates .bak backups, preserves existing MCP servers, updates TOML/JSON, creates references/, and appends .gitignore idempotently', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);

  const cursorPath = path.join(projectDir, '.cursor', 'mcp.json');
  fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
  const originalCursor = JSON.stringify({ mcpServers: { github: { url: 'https://gh.example/mcp' } } }, null, 2);
  fs.writeFileSync(cursorPath, originalCursor, 'utf8');

  const agyPath = path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
  fs.mkdirSync(path.dirname(agyPath), { recursive: true });
  fs.writeFileSync(agyPath, '{"mcpServers":{"local":{"serverUrl":"http://localhost:9000"}}}', 'utf8');

  const codexPath = path.join(homeDir, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(codexPath), { recursive: true });
  fs.writeFileSync(codexPath, '[mcp_servers.existing]\nurl = "https://existing.test"\n', 'utf8');

  const geminiPath = path.join(homeDir, '.gemini', 'settings.json');
  fs.writeFileSync(geminiPath, '{"mcpServers":{"foo":{"httpUrl":"https://foo.test"}}}', 'utf8');

  const desktopDir = path.join(homeDir, 'AppData', 'Roaming', 'Claude');
  fs.mkdirSync(desktopDir, { recursive: true });
  const desktopPath = path.join(desktopDir, 'claude_desktop_config.json');
  fs.writeFileSync(desktopPath, '{"mcpServers":{"keep":{"command":"node"}}}', 'utf8');

  fs.writeFileSync(path.join(projectDir, '.gitignore'), 'node_modules/\n.praxloop.json\n', 'utf8');

  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(
    [
      'init',
      '--client',
      'claude-code,cursor,antigravity,claude-desktop,codex,gemini',
      '--no-exec',
      '--dir',
      projectDir,
    ],
    {
      stdout: out.stream,
      stderr: err.stream,
      cwd: projectDir,
      homeDir,
      platform: 'win32',
      env: { PATH: '', APPDATA: path.join(homeDir, 'AppData', 'Roaming') },
      fetchImpl: makeOfflineFetch(),
    }
  );

  assert.equal(code, 0, err.read());
  assert.match(out.read(), new RegExp(CLAUDE_CODE_ADD_CMD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  assert.equal(fs.readFileSync(`${cursorPath}.bak`, 'utf8'), originalCursor);
  assert.equal(fs.existsSync(`${agyPath}.bak`), true);
  assert.equal(fs.existsSync(`${codexPath}.bak`), true);
  assert.equal(fs.existsSync(`${geminiPath}.bak`), true);
  assert.equal(fs.existsSync(`${desktopPath}.bak`), true);

  const cursorJson = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
  assert.deepEqual(cursorJson.mcpServers.github, { url: 'https://gh.example/mcp' });
  assert.deepEqual(cursorJson.mcpServers.praxloop, { url: PRAXLOOP_MCP_URL });

  const agyJson = JSON.parse(fs.readFileSync(agyPath, 'utf8'));
  assert.deepEqual(agyJson.mcpServers.local, { serverUrl: 'http://localhost:9000' });
  assert.deepEqual(agyJson.mcpServers.praxloop, { serverUrl: PRAXLOOP_MCP_URL });

  const desktopJson = JSON.parse(fs.readFileSync(desktopPath, 'utf8'));
  assert.deepEqual(desktopJson.mcpServers.keep, { command: 'node' });
  assert.deepEqual(desktopJson.mcpServers.praxloop, {
    command: 'npx',
    args: ['-y', 'mcp-remote', PRAXLOOP_MCP_URL],
  });

  const geminiJson = JSON.parse(fs.readFileSync(geminiPath, 'utf8'));
  assert.deepEqual(geminiJson.mcpServers.foo, { httpUrl: 'https://foo.test' });
  assert.deepEqual(geminiJson.mcpServers.praxloop, { httpUrl: PRAXLOOP_MCP_URL });

  const codexToml = fs.readFileSync(codexPath, 'utf8');
  assert.match(codexToml, /\[mcp_servers\.existing\]/);
  assert.match(codexToml, /\[mcp_servers\.praxloop\]\r?\nurl = "https:\/\/praxloop\.pro\/mcp"/);

  const gitignoreLines = fs
    .readFileSync(path.join(projectDir, '.gitignore'), 'utf8')
    .trim()
    .split(/\r?\n/);
  assert.deepEqual(gitignoreLines, [
    'node_modules/',
    '.praxloop.json',
    '.praxloop-old*.json',
    '.praxloop/',
  ]);

  // .praxloop/references/ and README.txt auto-created
  const refsReadmePath = path.join(projectDir, '.praxloop', 'references', 'README.txt');
  assert.equal(fs.existsSync(refsReadmePath), true);
  assert.match(fs.readFileSync(refsReadmePath, 'utf8'), /up to 25/i);

  // Drop a user file in references/ and ensure re-running init preserves it
  const userRefFile = path.join(projectDir, '.praxloop', 'references', 'mood.png');
  fs.writeFileSync(userRefFile, 'user-image-bytes', 'utf8');

  const out2 = makeStreamCapture();
  const code2 = await runCli(['init', '--client', 'cursor', '--dir', projectDir], {
    stdout: out2.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });
  assert.equal(code2, 0);
  const gitignoreLines2 = fs
    .readFileSync(path.join(projectDir, '.gitignore'), 'utf8')
    .trim()
    .split(/\r?\n/);
  assert.equal(gitignoreLines2.length, 4);
  assert.equal(fs.readFileSync(userRefFile, 'utf8'), 'user-image-bytes');
});

test('init supports interactive client selection and executes claude mcp add when installed', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const fakeClaude = path.join(binDir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
  fs.writeFileSync(fakeClaude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const stdin = new PassThrough();
  stdin.end('1,3\n');
  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const execCalls = [];

  const code = await runCli(['init', '--dir', projectDir], {
    interactive: true,
    stdin,
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: binDir, PATHEXT: '.CMD;.EXE' },
    fetchImpl: makeOfflineFetch(),
    execImpl: (cmd, args) => {
      execCalls.push([cmd, ...args]);
      return { status: 0, stdout: '', stderr: '' };
    },
  });

  assert.equal(code, 0, err.read());
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].join(' '), CLAUDE_CODE_ADD_CMD);
  assert.equal(fs.existsSync(path.join(projectDir, '.cursor', 'mcp.json')), true);
});

test('config hygiene deletes unrelated variants, preserves rules files, and archives -old configs into .praxloop/confighistory/', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);

  // Active anchor + protected rules + stray variants + old configs
  fs.writeFileSync(path.join(projectDir, '.praxloop.json'), '{"view_id":"active"}', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.praxloop-rules.md'), '# Rules\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.praxloop-rules.json'), '{"rules":[]}', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.praxloop.rc3.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.praxloop2.0.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.praxloop-bak.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.praxloop-old.json'), '{"view_id":"oldA"}', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.praxloop-old1.json'), '{"view_id":"oldB"}', 'utf8');

  // Seed existing file in confighistory to test collision-safe increment
  const historyDir = path.join(projectDir, '.praxloop', 'confighistory');
  fs.mkdirSync(historyDir, { recursive: true });
  fs.writeFileSync(path.join(historyDir, '.praxloop-old.json'), '{"view_id":"existing0"}', 'utf8');

  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(['init', '--client', 'cursor', '--dir', projectDir], {
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });
  assert.equal(code, 0, err.read());

  // Unrelated variants deleted
  assert.equal(fs.existsSync(path.join(projectDir, '.praxloop.rc3.json')), false);
  assert.equal(fs.existsSync(path.join(projectDir, '.praxloop2.0.json')), false);
  assert.equal(fs.existsSync(path.join(projectDir, '.praxloop-bak.json')), false);

  // Active and rules files preserved untouched
  assert.equal(fs.readFileSync(path.join(projectDir, '.praxloop.json'), 'utf8'), '{"view_id":"active"}');
  assert.equal(fs.readFileSync(path.join(projectDir, '.praxloop-rules.md'), 'utf8'), '# Rules\n');
  assert.equal(fs.readFileSync(path.join(projectDir, '.praxloop-rules.json'), 'utf8'), '{"rules":[]}');

  // Root -old files moved into confighistory without overwriting existing .praxloop-old.json
  assert.equal(fs.existsSync(path.join(projectDir, '.praxloop-old.json')), false);
  assert.equal(fs.existsSync(path.join(projectDir, '.praxloop-old1.json')), false);
  assert.equal(fs.readFileSync(path.join(historyDir, '.praxloop-old.json'), 'utf8'), '{"view_id":"existing0"}');
  assert.equal(fs.readFileSync(path.join(historyDir, '.praxloop-old1.json'), 'utf8'), '{"view_id":"oldA"}');
  assert.equal(fs.readFileSync(path.join(historyDir, '.praxloop-old2.json'), 'utf8'), '{"view_id":"oldB"}');

  // Explicit archiveActive archives .praxloop.json too
  const res = cleanPraxloopConfigs(projectDir, { archiveActive: true });
  assert.equal(res.archived.length, 1);
  assert.equal(fs.existsSync(path.join(projectDir, '.praxloop.json')), false);
  assert.equal(fs.readFileSync(path.join(historyDir, '.praxloop-old3.json'), 'utf8'), '{"view_id":"active"}');
});

test('init --hook and --global-hook write hook script, create .bak backups, merge idempotently, and quote paths with spaces', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t, 'my space project');

  const claudeSettingsPath = path.join(projectDir, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(claudeSettingsPath), { recursive: true });
  const initialSettings = JSON.stringify(
    {
      model: 'claude-sonnet-4-5',
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre' }] }],
        Stop: [{ matcher: 'custom', hooks: [{ type: 'command', command: 'echo other-stop' }] }],
      },
    },
    null,
    2
  );
  fs.writeFileSync(claudeSettingsPath, initialSettings, 'utf8');

  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(['init', '--client', 'cursor', '--hook', '--dir', projectDir], {
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });
  assert.equal(code, 0, err.read());

  const hookScriptPath = path.join(projectDir, '.claude', 'hooks', 'praxloop-stop.mjs');
  assert.equal(fs.existsSync(hookScriptPath), true);
  assert.equal(fs.readFileSync(`${claudeSettingsPath}.bak`, 'utf8'), initialSettings);

  const settingsAfterFirst = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'));
  assert.equal(settingsAfterFirst.model, 'claude-sonnet-4-5');
  assert.equal(settingsAfterFirst.hooks.PreToolUse.length, 1);
  assert.equal(settingsAfterFirst.hooks.Stop.length, 2);
  assert.equal(settingsAfterFirst.hooks.Stop[1].hooks[0].command, 'node ".claude/hooks/praxloop-stop.mjs"');

  // Re-run init --hook: idempotent, no duplicate Stop hook entries, creates hook .bak
  const code2 = await runCli(['init', '--client', 'cursor', '--hook', '--dir', projectDir], {
    stdout: makeStreamCapture().stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });
  assert.equal(code2, 0);
  assert.equal(fs.existsSync(`${hookScriptPath}.bak`), true);
  const settingsAfterSecond = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'));
  assert.equal(settingsAfterSecond.hooks.Stop.length, 2);

  // Global hook quotes full path with spaces if homeDir has spaces
  const globalHome = path.join(homeDir, 'user with space');
  fs.mkdirSync(globalHome, { recursive: true });
  const code3 = await runCli(['init', '--client', 'cursor', '--global-hook', '--dir', projectDir], {
    stdout: makeStreamCapture().stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir: globalHome,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });
  assert.equal(code3, 0);
  const globalSettings = JSON.parse(
    fs.readFileSync(path.join(globalHome, '.claude', 'settings.json'), 'utf8')
  );
  const expectedGlobalHookPath = path.join(globalHome, '.claude', 'hooks', 'praxloop-stop.mjs');
  assert.equal(globalSettings.hooks.Stop[0].hooks[0].command, `node "${expectedGlobalHookPath}"`);
});

test('evaluateStopHookEnvelope enforces infinite_loop and standard loop stop rules', () => {
  // infinite_loop === true: blocks across MUST_CONTINUE, AWAITING_USER_ACCEPTANCE, PRODUCTION_COMPLETE
  for (const loopStatus of [
    'MUST_CONTINUE',
    'AWAITING_BLUEPRINT_APPROVAL',
    'AWAITING_USER_ACCEPTANCE',
    'PRODUCTION_COMPLETE',
  ]) {
    const decision = evaluateStopHookEnvelope({
      phase: 'PHASE_4_LOOP_IMPROVEMENT',
      loop_status: loopStatus,
      next_required_tool: 'submit_loop_improvement',
      state_snapshot: { infinite_loop: true, improvement_cycle: 3 },
    });
    assert.equal(decision.block, true, `expected block for infinite_loop status=${loopStatus}`);
    assert.match(decision.reason, /Infinite Loop is active/);
  }

  // infinite_loop === true allows stop ONLY on paused, AWAITING_USER_SETUP, AWAITING_CREDENTIALS, or .praxloop/stop
  assert.equal(
    evaluateStopHookEnvelope({
      phase: 'PHASE_4_LOOP_IMPROVEMENT',
      loop_status: 'MUST_CONTINUE',
      state_snapshot: { infinite_loop: true, paused: true },
    }).block,
    false
  );
  assert.equal(
    evaluateStopHookEnvelope({
      phase: 'PHASE_4_LOOP_IMPROVEMENT',
      loop_status: 'MUST_CONTINUE',
      stop_forbidden_reason: 'Project is paused by owner.',
      state_snapshot: { infinite_loop: true },
    }).block,
    false
  );
  assert.equal(
    evaluateStopHookEnvelope({
      phase: 'AWAITING_USER_SETUP',
      loop_status: 'AWAITING_USER_SETUP',
      state_snapshot: { infinite_loop: true },
    }).block,
    false
  );
  assert.equal(
    evaluateStopHookEnvelope({
      phase: 'AWAITING_CREDENTIALS',
      loop_status: 'AWAITING_CREDENTIALS',
      state_snapshot: { infinite_loop: true },
    }).block,
    false
  );
  assert.equal(
    evaluateStopHookEnvelope(
      {
        phase: 'PHASE_4_LOOP_IMPROVEMENT',
        loop_status: 'MUST_CONTINUE',
        state_snapshot: { infinite_loop: true },
      },
      { stopFileExists: true }
    ).block,
    false
  );

  // infinite_loop === false: blocks MUST_CONTINUE when not paused; allows terminal/waiting statuses
  const stdBlock = evaluateStopHookEnvelope({
    phase: 'PHASE_2_MILESTONE_BUILD',
    loop_status: 'MUST_CONTINUE',
    completion_percent: 45,
    next_required_tool: 'submit_milestone_build',
    state_snapshot: { infinite_loop: false },
  });
  assert.equal(stdBlock.block, true);
  assert.match(stdBlock.reason, /45%/);

  for (const allowedStatus of [
    'AWAITING_USER_SETUP',
    'AWAITING_CREDENTIALS',
    'AWAITING_BLUEPRINT_APPROVAL',
    'AWAITING_USER_ACCEPTANCE',
    'PRODUCTION_COMPLETE',
  ]) {
    assert.equal(
      evaluateStopHookEnvelope({
        phase: allowedStatus,
        loop_status: allowedStatus,
        state_snapshot: { infinite_loop: false },
      }).block,
      false
    );
  }
});

function runNodeScriptAsync(scriptPath, { cwd, input = '' }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('installed .claude/hooks/praxloop-stop.mjs script blocks/allows via real HTTP MCP mock and never leaks token', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_supersecrettokenvalue1234567890abcdef123456';

  let serverEnvelope = {
    project_token: secretToken,
    phase: 'PHASE_4_LOOP_IMPROVEMENT',
    loop_status: 'MUST_CONTINUE',
    completion_percent: 80,
    next_required_tool: 'submit_loop_improvement',
    stop_forbidden_reason: 'Infinite Loop active.',
    state_snapshot: {
      infinite_loop: true,
      improvement_cycle: 4,
      paused: false,
    },
  };
  let failServer = false;

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      await readReqBody(req);
      if (failServer) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Server error for ${secretToken}` }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'praxloop-stop-hook',
          result: {
            structuredContent: serverEnvelope,
            content: [{ type: 'text', text: JSON.stringify(serverEnvelope) }],
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await runCli(['init', '--client', 'cursor', '--hook', '--dir', projectDir], {
    stdout: makeStreamCapture().stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });

  const hookScriptPath = path.join(projectDir, '.claude', 'hooks', 'praxloop-stop.mjs');

  // 1. No .praxloop.json -> exit 0, empty stdout
  const noAnchorRes = await runNodeScriptAsync(hookScriptPath, {
    cwd: projectDir,
    input: JSON.stringify({ cwd: projectDir, stop_hook_active: true }),
  });
  assert.equal(noAnchorRes.status, 0);
  assert.equal(noAnchorRes.stdout.trim(), '');

  // Write .praxloop.json
  fs.writeFileSync(
    path.join(projectDir, '.praxloop.json'),
    JSON.stringify({
      project_token: secretToken,
      view_id: 'view_hook_1',
      live_dashboard_url: `${baseUrl}/p/view_hook_1`,
      endpoint: `${baseUrl}/mcp`,
      domain_pack: 'web_saas',
    }),
    'utf8'
  );

  // 2. Infinite loop active + stop_hook_active: true -> outputs block decision
  const blockRes = await runNodeScriptAsync(hookScriptPath, {
    cwd: projectDir,
    input: JSON.stringify({ cwd: projectDir, stop_hook_active: true }),
  });
  assert.equal(blockRes.status, 0, blockRes.stderr);
  const blockJson = JSON.parse(blockRes.stdout.trim());
  assert.equal(blockJson.decision, 'block');
  assert.match(blockJson.reason, /cycle: 4/);
  assert.equal(blockRes.stdout.includes(secretToken), false);
  assert.equal(blockRes.stderr.includes(secretToken), false);

  // 3. Server 500 -> fail-open exit 0, no stdout block, token redacted from stderr
  failServer = true;
  const failOpenRes = await runNodeScriptAsync(hookScriptPath, {
    cwd: projectDir,
    input: JSON.stringify({ cwd: projectDir }),
  });
  assert.equal(failOpenRes.status, 0);
  assert.equal(failOpenRes.stdout.trim(), '');
  assert.match(failOpenRes.stderr, /Fail-open/);
  assert.equal(failOpenRes.stderr.includes(secretToken), false);

  // 4. .praxloop/stop sentinel allows stop without even hitting server
  fs.mkdirSync(path.join(projectDir, '.praxloop'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, '.praxloop', 'stop'), 'stop\n', 'utf8');
  failServer = false;
  const sentinelRes = await runNodeScriptAsync(hookScriptPath, {
    cwd: projectDir,
    input: JSON.stringify({ cwd: projectDir }),
  });
  assert.equal(sentinelRes.status, 0);
  assert.equal(sentinelRes.stdout.trim(), '');

  // Also test runStopHook directly with invalid stdin JSON
  fs.unlinkSync(path.join(projectDir, '.praxloop', 'stop'));
  const stdin = new PassThrough();
  stdin.end('{not-valid-json');
  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const hookCode = await runStopHook({
    stdin,
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
  });
  assert.equal(hookCode, 0);
  assert.equal(JSON.parse(out.read().trim()).decision, 'block');
});

test('doctor verifies Node, .praxloop.json, hygiene, gitignore, references, prefs, Stop hook, and live /healthz + /mcp', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_doctortoken0123456789abcdef0123456789abcdef';
  let mcpVersion = '1.8.0';
  let mcpToolsCount = 22;

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/healthz' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', db_connected: true }));
      return;
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'praxloop', version: mcpVersion },
            },
          })
        );
        return;
      }
      if (body.method === 'tools/list') {
        const tools = Array.from({ length: mcpToolsCount }, (_, idx) => ({
          name: `tool_${idx + 1}`,
          description: 'Mock tool',
          inputSchema: { type: 'object' },
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools } }));
        return;
      }
      if (body.method === 'tools/call' && body.params?.name === 'get_next_step') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              structuredContent: {
                phase: 'PHASE_2_MILESTONE_BUILD',
                loop_status: 'MUST_CONTINUE',
              },
            },
          })
        );
        return;
      }
    }
    res.writeHead(404);
    res.end();
  });

  await runCli(['init', '--client', 'cursor', '--hook', '--dir', projectDir], {
    stdout: makeStreamCapture().stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });

  fs.writeFileSync(
    path.join(projectDir, '.praxloop.json'),
    JSON.stringify({
      project_token: secretToken,
      view_id: 'view_doc_1',
      live_dashboard_url: `${baseUrl}/p/view_doc_1`,
      endpoint: `${baseUrl}/mcp`,
      domain_pack: 'cli_library',
    }),
    'utf8'
  );

  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(['doctor', '--json', '--dir', projectDir], {
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
  });
  assert.equal(code, 0, err.read() + out.read());
  assert.equal(out.read().includes(secretToken), false);
  const report = JSON.parse(out.read());
  assert.equal(report.ok, true);
  assert.equal(report.errors, 0);
  const remoteMcp = report.checks.find((c) => c.name === 'remote_mcp');
  assert.equal(remoteMcp.status, 'ok');
  assert.equal(remoteMcp.extra.version, '1.8.0');
  assert.equal(remoteMcp.extra.tool_count, 22);

  // Mismatch tool count & stray root file -> exit 1
  mcpToolsCount = 21;
  fs.writeFileSync(path.join(projectDir, '.praxloop-stray.json'), '{}', 'utf8');
  const outBad = makeStreamCapture();
  const codeBad = await runCli(['doctor', '--json', '--dir', projectDir], {
    stdout: outBad.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
  });
  assert.equal(codeBad, 1);
  const badReport = JSON.parse(outBad.read());
  assert.equal(badReport.ok, false);
  assert.equal(badReport.checks.find((c) => c.name === 'config_hygiene').status, 'error');
  assert.equal(badReport.checks.find((c) => c.name === 'remote_mcp').status, 'error');
});

test('prefs manages ~/.praxloop-prefs.json locally with schema validation and .bak backups', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);

  // path
  const pathOut = makeStreamCapture();
  assert.equal(await runCli(['prefs', 'path'], { stdout: pathOut.stream, cwd: projectDir, homeDir }), 0);
  assert.equal(pathOut.read().trim(), path.join(homeDir, '.praxloop-prefs.json'));

  // set valid prefs
  assert.equal(
    await runCli(['prefs', 'set', 'skills_mode', 'github_and_installed'], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    0
  );
  assert.equal(
    await runCli(['prefs', 'set', 'infinite_loop', 'true'], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    0
  );
  assert.equal(
    await runCli(['prefs', 'set', 'decisions.github_skills', 'always_allow'], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    0
  );

  // Backup file created on second write
  assert.equal(fs.existsSync(path.join(homeDir, '.praxloop-prefs.json.bak')), true);

  // view + validate
  const viewOut = makeStreamCapture();
  assert.equal(
    await runCli(['prefs', 'view', '--json'], { stdout: viewOut.stream, cwd: projectDir, homeDir }),
    0
  );
  const viewJson = JSON.parse(viewOut.read());
  assert.equal(viewJson.prefs.skills_mode, 'github_and_installed');
  assert.equal(viewJson.prefs.infinite_loop, true);
  assert.equal(viewJson.prefs.decisions.github_skills, 'always_allow');

  assert.equal(
    await runCli(['prefs', 'validate'], { stdout: makeStreamCapture().stream, cwd: projectDir, homeDir }),
    0
  );

  // Reject invalid keys and enums
  assert.equal(
    await runCli(['prefs', 'set', 'unknown_key', 'foo'], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    1
  );
  assert.equal(
    await runCli(['prefs', 'set', 'checkpoints_mode', 'bogus'], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    1
  );

  // clear requires --yes in non-interactive mode
  assert.equal(
    await runCli(['prefs', 'clear'], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    1
  );
  assert.equal(
    await runCli(['prefs', 'clear', '--yes'], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    0
  );
  assert.equal(fs.existsSync(path.join(homeDir, '.praxloop-prefs.json')), false);
  assert.equal(fs.existsSync(path.join(homeDir, '.praxloop-prefs.json.bak')), true);
});

test('tail streams live SSE events and falls back to MCP polling on 404 or --poll', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_tailtoken0123456789abcdef0123456789abcdef';
  let returnSse404 = false;

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/api/sse/view_tail_1' && req.method === 'GET') {
      if (returnSse404) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Private project' }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.write(
        `event: snapshot\ndata: ${JSON.stringify({
          viewId: 'view_tail_1',
          phase: 'PHASE_2_MILESTONE_BUILD',
          loop_iteration: 2,
          active_milestone_code: 'M1',
          requirements_verified: 3,
          requirements_total: 5,
          open_bugs: 0,
        })}\n\n`
      );
      setTimeout(() => {
        if (!res.writableEnded) {
          res.write(
            `event: activity\ndata: ${JSON.stringify({
              eventType: 'MILESTONE_PASSED',
              phase: 'PHASE_2_MILESTONE_BUILD',
              summary: 'M1 passed checks.',
              timestamp: '2026-12-19T00:00:00.000Z',
            })}\n\n`
          );
          res.end();
        }
      }, 25);
      return;
    }

    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase: 'PHASE_4_LOOP_IMPROVEMENT',
              loop_status: 'MUST_CONTINUE',
              state_snapshot: {
                loop_iteration: 5,
                improvement_cycle: 2,
                current_milestone: '__LOOP_IMPROVEMENT__',
                verified_reqs: '5/5',
                open_bugs: 0,
              },
            },
          },
        })
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  fs.writeFileSync(
    path.join(projectDir, '.praxloop.json'),
    JSON.stringify({
      project_token: secretToken,
      view_id: 'view_tail_1',
      live_dashboard_url: `${baseUrl}/p/view_tail_1`,
      endpoint: `${baseUrl}/mcp`,
      domain_pack: 'web_saas',
    }),
    'utf8'
  );

  // 1. SSE --once
  const sseOut = makeStreamCapture();
  const sseErr = makeStreamCapture();
  const sseCode = await runCli(['tail', '--once', '--dir', projectDir], {
    stdout: sseOut.stream,
    stderr: sseErr.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(sseCode, 0, sseErr.read());
  assert.match(sseOut.read(), /phase=PHASE_2_MILESTONE_BUILD/);
  assert.match(sseOut.read(), /milestone=M1/);
  assert.equal(sseOut.read().includes(secretToken), false);

  // 2. Fallback to polling when SSE returns 404
  returnSse404 = true;
  const pollOut = makeStreamCapture();
  const pollErr = makeStreamCapture();
  const pollCode = await runCli(['tail', '--once', '--json', '--dir', projectDir], {
    stdout: pollOut.stream,
    stderr: pollErr.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(pollCode, 0, pollErr.read());
  const pollEvent = JSON.parse(pollOut.read().trim());
  assert.equal(pollEvent.event, 'snapshot');
  assert.equal(pollEvent.data.phase, 'PHASE_4_LOOP_IMPROVEMENT');
  assert.equal(pollEvent.data.improvement_cycle, 2);
  assert.equal(pollOut.read().includes(secretToken), false);
});

test('hash outputs normalized { path, label, size_bytes, sha256 } JSON and rejects invalid inputs', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  const refsDir = path.join(projectDir, '.praxloop', 'references');
  fs.mkdirSync(refsDir, { recursive: true });
  const fileA = path.join(refsDir, 'shot1.png');
  const contentA = Buffer.from('png-mock-data-12345');
  fs.writeFileSync(fileA, contentA);
  const expectedSha = crypto.createHash('sha256').update(contentA).digest('hex');

  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(['hash', path.join('.praxloop', 'references', 'shot1.png'), '--dir', projectDir], {
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(code, 0, err.read());
  const parsed = JSON.parse(out.read());
  assert.deepEqual(parsed, [
    {
      path: '.praxloop/references/shot1.png',
      label: 'shot1.png',
      size_bytes: contentA.length,
      sha256: expectedSha,
    },
  ]);

  // Empty file rejected
  const emptyFile = path.join(refsDir, 'empty.png');
  fs.writeFileSync(emptyFile, '');
  assert.equal(
    await runCli(['hash', emptyFile], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    1
  );

  // Directory rejected
  assert.equal(
    await runCli(['hash', refsDir], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    1
  );

  // Missing file rejected
  assert.equal(
    await runCli(['hash', 'does-not-exist.png', '--dir', projectDir], {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
    }),
    1
  );
});

test('open and status read .praxloop.json without ever leaking raw project_token', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_0123456789abcdef0123456789abcdef0123456789abcdef';
  const anchor = {
    project_token: secretToken,
    view_id: 'view_abc123xyz',
    live_dashboard_url: 'https://praxloop.pro/p/view_abc123xyz',
    endpoint: 'https://praxloop.pro/mcp',
    domain_pack: 'web_saas',
  };
  fs.writeFileSync(path.join(projectDir, '.praxloop.json'), JSON.stringify(anchor, null, 2), 'utf8');

  const openedUrls = [];
  const openOut = makeStreamCapture();
  const openErr = makeStreamCapture();
  const openCode = await runCli(['open', '--dir', projectDir], {
    stdout: openOut.stream,
    stderr: openErr.stream,
    cwd: projectDir,
    homeDir,
    openBrowserImpl: (url) => {
      openedUrls.push(url);
      return true;
    },
  });
  assert.equal(openCode, 0, openErr.read());
  assert.deepEqual(openedUrls, ['https://praxloop.pro/p/view_abc123xyz']);
  assert.match(openOut.read(), /https:\/\/praxloop\.pro\/p\/view_abc123xyz/);
  assert.equal(openOut.read().includes(secretToken), false);
  assert.equal(openErr.read().includes(secretToken), false);

  const statusOut = makeStreamCapture();
  const statusErr = makeStreamCapture();
  const statusCode = await runCli(['status', '--dir', projectDir], {
    stdout: statusOut.stream,
    stderr: statusErr.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(statusCode, 0, statusErr.read());
  const statusText = statusOut.read();
  assert.match(statusText, /view_abc123xyz/);
  assert.match(statusText, /web_saas/);
  assert.match(statusText, /https:\/\/praxloop\.pro\/mcp/);
  assert.match(statusText, /https:\/\/praxloop\.pro\/p\/view_abc123xyz/);
  assert.ok(statusText.includes(maskProjectToken(secretToken)));
  assert.equal(statusText.includes(secretToken), false);
  assert.equal(statusText.includes('0123456789abcdef'), false);
});

test('check detects local CLIs cross-platform and checks /healthz', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const fakeCodex = path.join(binDir, process.platform === 'win32' ? 'codex.exe' : 'codex');
  fs.writeFileSync(fakeCodex, 'binary', { mode: 0o755 });

  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(['check'], {
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: binDir, PATHEXT: '.EXE;.CMD' },
    fetchImpl: async (url) => {
      assert.equal(url, 'https://praxloop.pro/healthz');
      return new Response(JSON.stringify({ status: 'ok', db_connected: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  assert.equal(code, 0, err.read());
  const text = out.read();
  assert.match(text, /codex\s+installed/);
  assert.match(text, /claude\s+missing/);
  assert.match(text, /HTTP 200 \(status=ok\)/);
});

test('explicit paused:false is not overridden by stop_forbidden_reason text in evaluateStopHookEnvelope or rendered hook', async (t) => {
  // Explicit paused: false overrides legacy text fallback
  const decision = evaluateStopHookEnvelope({
    phase: 'PHASE_4_LOOP_IMPROVEMENT',
    loop_status: 'MUST_CONTINUE',
    stop_forbidden_reason: 'Do not stop; if paused by owner, resume.',
    state_snapshot: { infinite_loop: true, paused: false, improvement_cycle: 2 },
  });
  assert.equal(decision.block, true);

  // Legacy omitted paused boolean still respects /paused/i when MUST_CONTINUE
  const legacyAllowed = evaluateStopHookEnvelope({
    phase: 'PHASE_4_LOOP_IMPROVEMENT',
    loop_status: 'MUST_CONTINUE',
    stop_forbidden_reason: 'Project is paused by owner.',
    state_snapshot: { infinite_loop: true, improvement_cycle: 2 },
  });
  assert.equal(legacyAllowed.block, false);

  // Rendered script enforces the exact same rule over real HTTP
  const { projectDir, homeDir } = makeTempWorkspace(t);
  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      await readReqBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'praxloop-stop-hook',
          result: {
            structuredContent: {
              phase: 'PHASE_4_LOOP_IMPROVEMENT',
              loop_status: 'MUST_CONTINUE',
              stop_forbidden_reason: 'Mention of paused does not allow stop when paused is false.',
              state_snapshot: { infinite_loop: true, paused: false, improvement_cycle: 3 },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await runCli(['init', '--client', 'cursor', '--hook', '--dir', projectDir], {
    stdout: makeStreamCapture().stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });
  fs.writeFileSync(
    path.join(projectDir, '.praxloop.json'),
    JSON.stringify({
      project_token: 'pxl_explicitpausedtest1234567890abcdef',
      view_id: 'view_p1',
      live_dashboard_url: `${baseUrl}/p/view_p1`,
      endpoint: `${baseUrl}/mcp`,
      domain_pack: 'web_saas',
    }),
    'utf8'
  );
  const hookScriptPath = path.join(projectDir, '.claude', 'hooks', 'praxloop-stop.mjs');
  const res = await runNodeScriptAsync(hookScriptPath, {
    cwd: projectDir,
    input: JSON.stringify({ cwd: projectDir }),
  });
  assert.equal(res.status, 0);
  assert.equal(JSON.parse(res.stdout.trim()).decision, 'block');
});

test('Stop hook rejects non-HTTPS non-loopback and link-local endpoints without making network calls', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  await runCli(['init', '--client', 'cursor', '--hook', '--dir', projectDir], {
    stdout: makeStreamCapture().stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });
  const hookScriptPath = path.join(projectDir, '.claude', 'hooks', 'praxloop-stop.mjs');

  for (const badEndpoint of ['http://example.com/mcp', 'http://169.254.169.254/mcp', 'http://0.0.0.0:4000/mcp']) {
    let fetchCalled = false;
    fs.writeFileSync(
      path.join(projectDir, '.praxloop.json'),
      JSON.stringify({
        project_token: 'pxl_badendpointtoken1234567890abcdef',
        view_id: 'view_bad_1',
        live_dashboard_url: 'https://praxloop.pro/p/view_bad_1',
        endpoint: badEndpoint,
        domain_pack: 'web_saas',
      }),
      'utf8'
    );

    const stdin = new PassThrough();
    stdin.end(JSON.stringify({ cwd: projectDir }));
    const out = makeStreamCapture();
    const err = makeStreamCapture();
    const code = await runStopHook({
      stdin,
      stdout: out.stream,
      stderr: err.stream,
      cwd: projectDir,
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('should not fetch');
      },
    });
    assert.equal(code, 0);
    assert.equal(fetchCalled, false, `expected no fetch for ${badEndpoint}`);
    assert.equal(out.read().trim(), '');
    assert.match(err.read(), /Fail-open/);

    const scriptRes = await runNodeScriptAsync(hookScriptPath, {
      cwd: projectDir,
      input: JSON.stringify({ cwd: projectDir }),
    });
    assert.equal(scriptRes.status, 0);
    assert.equal(scriptRes.stdout.trim(), '');
    assert.match(scriptRes.stderr, /Fail-open/);
  }
});

test('hash enforces workspace containment unless --allow-external is set and rejects symlinks', async (t) => {
  const { root, projectDir, homeDir } = makeTempWorkspace(t);
  const outsideFile = path.join(root, 'outside.png');
  fs.writeFileSync(outsideFile, Buffer.from('outside-image-bytes'));

  // Traversal outside workspace rejected by default
  const blockedOut = makeStreamCapture();
  const blockedErr = makeStreamCapture();
  const blockedCode = await runCli(['hash', '../outside.png', '--dir', projectDir], {
    stdout: blockedOut.stream,
    stderr: blockedErr.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(blockedCode, 1);
  assert.match(blockedErr.read(), /escapes workspace root/);

  // --allow-external permits hashing explicit external regular file
  const allowedOut = makeStreamCapture();
  const allowedErr = makeStreamCapture();
  const allowedCode = await runCli(['hash', '../outside.png', '--dir', projectDir, '--allow-external'], {
    stdout: allowedOut.stream,
    stderr: allowedErr.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(allowedCode, 0, allowedErr.read());
  const hashed = JSON.parse(allowedOut.read());
  assert.equal(hashed.length, 1);
  assert.equal(hashed[0].size_bytes, 'outside-image-bytes'.length);

  // Symlink rejection (when OS permits creating symlinks)
  const insideTarget = path.join(projectDir, 'real.png');
  fs.writeFileSync(insideTarget, 'real-bytes');
  const symlinkPath = path.join(projectDir, 'link.png');
  let symlinkCreated = false;
  try {
    fs.symlinkSync(insideTarget, symlinkPath);
    symlinkCreated = true;
  } catch (err) {
    if (!(process.platform === 'win32' && err?.code === 'EPERM')) {
      throw err;
    }
  }
  if (symlinkCreated) {
    const symErr = makeStreamCapture();
    const symCode = await runCli(['hash', 'link.png', '--dir', projectDir], {
      stdout: makeStreamCapture().stream,
      stderr: symErr.stream,
      cwd: projectDir,
      homeDir,
    });
    assert.equal(symCode, 1);
    assert.match(symErr.read(), /Symbolic links are not allowed/);
  }
});

test('JSON config parsers strip prototype-pollution keys cleanly', () => {
  const polluted = '{"__proto__":{"polluted":"yes"},"constructor":{"x":1},"prototype":{"y":2},"theme":"light","mcpServers":{"other":{"url":"https://example.com"}}}';
  const merged = JSON.parse(mergeJsonMcpConfig(polluted, 'praxloop', { url: PRAXLOOP_MCP_URL }));
  assert.equal(Object.prototype.hasOwnProperty.call(merged, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(merged, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(merged, 'prototype'), false);
  assert.equal({}.polluted, undefined);
  assert.equal(merged.theme, 'light');
});

function writeAnchor(projectDir, baseUrl, token = 'pxl_runsecret0123456789abcdef0123456789abcdef') {
  const anchor = {
    project_token: token,
    view_id: 'view_run_1',
    live_dashboard_url: `${baseUrl}/p/view_run_1`,
    endpoint: `${baseUrl}/mcp`,
    domain_pack: 'web_saas',
  };
  const anchorPath = path.join(projectDir, '.praxloop.json');
  fs.writeFileSync(anchorPath, JSON.stringify(anchor, null, 2), 'utf8');
  return { anchor, anchorPath };
}

function makeFakeExecutable(binDir, name, scriptBody) {
  const jsPath = path.join(binDir, `${name}-entry.mjs`);
  fs.writeFileSync(jsPath, scriptBody, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = path.join(binDir, `${name}.cmd`);
    const cmdShim = [
      '@ECHO off',
      'SETLOCAL',
      'SET dp0=%~dp0',
      `"%dp0%\\node.exe" "%dp0%\\${name}-entry.mjs" %*`,
    ].join('\r\n');
    fs.writeFileSync(cmdPath, cmdShim, 'utf8');
    return { binPath: cmdPath, entryPath: jsPath };
  }
  const shPath = path.join(binDir, name);
  fs.writeFileSync(
    shPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(jsPath)} "$@"\n`,
    { mode: 0o755 }
  );
  return { binPath: shPath, entryPath: jsPath };
}

test('status --live prints live server settings without leaking project_token or modifying .praxloop.json', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_livestatussecret0123456789abcdef01234567';
  const liveSnapshot = {
    phase: 'PHASE_2_MILESTONE_BUILD',
    loop_status: 'MUST_CONTINUE',
    state_snapshot: {
      loop_iteration: 7,
      improvement_cycle: 2,
      infinite_loop: true,
      visual_review_enabled: true,
      active_rule_packs: ['clean-ui', 'security-hardened'],
      checkpoints_mode: 'uat',
      enabled_clis: ['claude', 'codex'],
      cli_role_mapping: { coding: 'claude', qa_audit: 'codex' },
      paused: false,
      runner_cooldown: {
        active: true,
        agent: 'claude',
        reset_at: '2026-12-19T12:00:00.000Z',
        reason: 'Usage limit reached',
        failover_agent: 'codex',
        updated_at: '2026-12-19T08:00:00.000Z',
      },
    },
  };

  let failReportOnce = false;
  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.params?.name === 'get_project_report' && failReportOnce) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { structuredContent: liveSnapshot } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const { anchorPath } = writeAnchor(projectDir, baseUrl, secretToken);
  const originalAnchorRaw = fs.readFileSync(anchorPath, 'utf8');

  const outText = makeStreamCapture();
  const errText = makeStreamCapture();
  const codeText = await runCli(['status', '--live', '--dir', projectDir], {
    stdout: outText.stream,
    stderr: errText.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(codeText, 0, errText.read());
  const text = outText.read();
  assert.match(text, /phase:\s+PHASE_2_MILESTONE_BUILD/);
  assert.match(text, /cycle:\s+2/);
  assert.match(text, /infinite_loop:\s+true/);
  assert.match(text, /visual_review:\s+true/);
  assert.match(text, /active_rule_packs:\s+clean-ui, security-hardened/);
  assert.match(text, /checkpoints_mode:\s+uat/);
  assert.match(text, /enabled_clis:\s+claude, codex/);
  assert.match(text, /cli_role_mapping:/);
  assert.match(text, /paused:\s+false/);
  assert.match(text, /runner_cooldown:/);
  assert.equal(text.includes(secretToken), false);
  assert.equal(fs.readFileSync(anchorPath, 'utf8'), originalAnchorRaw);

  // Fallback to get_next_step + --json output
  failReportOnce = true;
  const outJson = makeStreamCapture();
  const codeJson = await runCli(['status', '--live', '--json', '--dir', projectDir], {
    stdout: outJson.stream,
    stderr: errText.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(codeJson, 0, errText.read());
  const parsed = JSON.parse(outJson.read());
  assert.equal(parsed.phase, 'PHASE_2_MILESTONE_BUILD');
  assert.equal(parsed.cycle, 2);
  assert.equal(parsed.infinite_loop, true);
  assert.equal(parsed.visual_review, true);
  assert.deepEqual(parsed.active_rule_packs, ['clean-ui', 'security-hardened']);
  assert.equal(parsed.checkpoints_mode, 'uat');
  assert.deepEqual(parsed.enabled_clis, ['claude', 'codex']);
  assert.deepEqual(parsed.cli_role_mapping, { coding: 'claude', qa_audit: 'codex' });
  assert.equal(parsed.paused, false);
  assert.equal(parsed.runner_cooldown.failover_agent, 'codex');
  assert.equal(outJson.read().includes(secretToken), false);
  assert.equal(fs.readFileSync(anchorPath, 'utf8'), originalAnchorRaw);
});

test('parseRateLimitSignal detects provider limits and guards against false positives on long exit-0 outputs', () => {
  // Long exit-0 output with incidental "429" and "rate limit" in middle test output -> NOT a rate limit
  const middleNoise = Array.from({ length: 50 }, (_, idx) =>
    idx === 10
      ? 'PASS test/rate-limiter.test.mjs: returns HTTP 429 on rate limit exceeded'
      : `test line ${idx} ok ${'x'.repeat(60)}`
  ).join('\n');
  assert.equal(
    parseRateLimitSignal({ exitCode: 0, stdout: middleNoise, stderr: '' }).isRateLimit,
    false
  );

  // Explicit provider limit in trailing 15 lines even with exitCode 0 -> detected
  const trailingLimit = `${middleNoise}\nYou've hit your limit · resets 3:30pm (UTC)\n`;
  assert.equal(
    parseRateLimitSignal({ exitCode: 0, stdout: trailingLimit, stderr: '' }).isRateLimit,
    true
  );

  // Explicit limits in stderr across providers
  for (const msg of [
    'Error: You have hit your usage limit. Resets at 2026-12-19T18:00:00Z',
    'API error: rate_limit_exceeded (429 Too Many Requests)',
    'google.api_core.exceptions.ResourceExhausted: RESOURCE_EXHAUSTED quota exceeded',
    'You are out of extra usage for now; try again in 45 minutes',
  ]) {
    assert.equal(parseRateLimitSignal({ exitCode: 1, stdout: '', stderr: msg }).isRateLimit, true);
  }
});

test('parseResetTimestamp handles all 4 reset timestamp formats + 60s buffer + --retry-minutes fallback', () => {
  const nowMs = Date.UTC(2026, 11, 19, 10, 0, 0); // 2026-12-19T10:00:00Z

  // 1. Unix epoch (10-digit seconds and 13-digit ms) + 60s buffer
  const targetSec = Math.floor((nowMs + 3600_000) / 1000);
  const resEpochSec = parseResetTimestamp(`Usage limit resets at ${targetSec}`, { nowMs });
  assert.equal(resEpochSec.source, 'epoch');
  assert.equal(resEpochSec.usedFallback, false);
  assert.equal(resEpochSec.resetAtMs, targetSec * 1000 + 60_000);

  const targetMs = nowMs + 7200_000;
  const resEpochMs = parseResetTimestamp(`retry_at=${targetMs}`, { nowMs });
  assert.equal(resEpochMs.source, 'epoch');
  assert.equal(resEpochMs.resetAtMs, targetMs + 60_000);

  // 2. ISO / UTC timestamps + 60s buffer
  const resIso = parseResetTimestamp('Quota resets at 2026-12-19T14:30:00Z', { nowMs });
  assert.equal(resIso.source, 'iso');
  assert.equal(resIso.resetAtMs, Date.UTC(2026, 11, 19, 14, 30, 0) + 60_000);

  const resSpaceUtc = parseResetTimestamp('Limit clears 2026-12-19 15:15 UTC', { nowMs });
  assert.equal(resSpaceUtc.source, 'iso_utc');
  assert.equal(resSpaceUtc.resetAtMs, Date.UTC(2026, 11, 19, 15, 15, 0) + 60_000);

  // 3. Relative spans + 60s buffer
  const resRel = parseResetTimestamp('Please try again in 4h 12m', { nowMs });
  assert.equal(resRel.source, 'relative');
  assert.equal(resRel.resetAtMs, nowMs + (4 * 3600 + 12 * 60) * 1000 + 60_000);

  const resRelSec = parseResetTimestamp('retry after 120s', { nowMs });
  assert.equal(resRelSec.source, 'relative');
  assert.equal(resRelSec.resetAtMs, nowMs + 120_000 + 60_000);

  // 4. Clock times including IANA timezone (America/New_York is UTC-5 on Dec 19)
  // 10:00 UTC = 05:00 EST -> "at 5pm (America/New_York)" = 17:00 EST = 22:00 UTC same day + 60s
  const resNy = parseResetTimestamp('You hit your limit, resets at 5pm (America/New_York)', { nowMs });
  assert.equal(resNy.source, 'clock');
  assert.equal(resNy.resetAtMs, Date.UTC(2026, 11, 19, 22, 0, 0) + 60_000);

  // If clock time already passed today in zone, advances +1 calendar day
  // 10:00 UTC -> "at 09:30 UTC" has passed -> next day 2026-12-20T09:30:00Z + 60s
  const resUtcPassed = parseResetTimestamp('Resets at 09:30 UTC', { nowMs });
  assert.equal(resUtcPassed.source, 'clock');
  assert.equal(resUtcPassed.resetAtMs, Date.UTC(2026, 11, 20, 9, 30, 0) + 60_000);

  // Fallback to --retry-minutes when unparseable
  const resFallback = parseResetTimestamp('Rate limit hit with no timestamp', {
    nowMs,
    retryMinutes: 25,
  });
  assert.equal(resFallback.usedFallback, true);
  assert.equal(resFallback.resetAtMs, nowMs + 25 * 60_000);
});

test('buildAgentSpawnSpec and unwrapWindowsCmdShim enforce safe argv, single-line prompts, and shell:false', (t) => {
  const { binDir } = makeTempWorkspace(t);
  const targetJs = path.join(binDir, 'node_modules', 'fake-cli', 'cli.js');
  fs.mkdirSync(path.dirname(targetJs), { recursive: true });
  fs.writeFileSync(targetJs, 'console.log("ok");\n', 'utf8');

  const shimCmd = path.join(binDir, 'claude.cmd');
  fs.writeFileSync(
    shimCmd,
    `@ECHO off\r\n"%dp0%\\node_modules\\fake-cli\\cli.js" %*\r\n`,
    'utf8'
  );
  const unwrapped = unwrapWindowsCmdShim(shimCmd);
  assert.equal(unwrapped.unwrapped, true);
  assert.equal(unwrapped.command, process.execPath);
  assert.deepEqual(unwrapped.argsPrefix, [targetJs]);

  // Un-unwrappable .cmd falls back cleanly to cmd.exe /d /s /c
  const customCmd = path.join(binDir, 'custom.cmd');
  fs.writeFileSync(customCmd, '@ECHO off\r\necho hello\r\n', 'utf8');
  const fallback = unwrapWindowsCmdShim(customCmd);
  assert.equal(fallback.unwrapped, false);
  assert.deepEqual(fallback.argsPrefix, ['/d', '/s', '/c', customCmd]);

  // Claude spec: flags before -p, no embedded quotes in --disallowedTools, single-line prompt
  const claudeSpec = buildAgentSpawnSpec('claude', {
    prompt: 'Line one\nLine two',
    autoApprove: true,
    resolvedPath: shimCmd,
    platform: 'win32',
  });
  assert.equal(claudeSpec.shell, false);
  assert.equal(claudeSpec.command, process.execPath);
  assert.equal(claudeSpec.args[0], targetJs);
  assert.ok(claudeSpec.args.includes('--dangerously-skip-permissions'));
  const disallowedIdx = claudeSpec.args.indexOf('--disallowedTools');
  assert.ok(disallowedIdx !== -1);
  assert.equal(claudeSpec.args[disallowedIdx + 1].includes('"'), false);
  assert.equal(claudeSpec.args[claudeSpec.args.length - 2], '-p');
  assert.equal(claudeSpec.args[claudeSpec.args.length - 1], 'Line one Line two');
  assert.equal(claudeSpec.env.PRAXLOOP_SUPERVISOR_UNSAFE_BLOCK, '1');

  // Codex spec: exec --full-auto --sandbox workspace-write, never --dangerously-bypass-approvals-and-sandbox
  const codexSpec = buildAgentSpawnSpec('codex', {
    prompt: 'Do work',
    autoApprove: true,
    resolvedPath: '/usr/bin/codex',
    platform: 'linux',
  });
  assert.deepEqual(codexSpec.args, ['exec', '--full-auto', '--sandbox', 'workspace-write', 'Do work']);
  assert.equal(codexSpec.args.includes('--dangerously-bypass-approvals-and-sandbox'), false);
});

test('run applies overrides via control_project, fails over immediately between CLIs, reports /api/runner/status, and masks tokens in logs', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_failoversecret0123456789abcdef0123456789';

  makeFakeExecutable(
    binDir,
    'claude',
    `
    console.error("You've hit your limit · resets at 5pm (UTC)");
    process.exit(1);
    `
  );
  makeFakeExecutable(
    binDir,
    'codex',
    `
    import fs from 'node:fs';
    import path from 'node:path';
    const anchor = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.praxloop.json'), 'utf8'));
    await fetch(anchor.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'codex-step',
        method: 'tools/call',
        params: { name: 'get_next_step', arguments: { project_token: anchor.project_token } },
      }),
    });
    console.log('Completed milestone cleanly for ' + anchor.project_token);
    process.exit(0);
    `
  );

  let phase = 'PHASE_2_MILESTONE_BUILD';
  let loopStatus = 'MUST_CONTINUE';
  let loopIteration = 3;
  let infiniteLoop = false;
  let visualReview = false;
  let checkpointsMode = 'none';
  let enabledClis = ['claude', 'codex'];
  let cliAutoApprove = false;
  const controlCalls = [];
  const runnerStatusCalls = [];

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/api/runner/status' && req.method === 'POST') {
      assert.equal(req.headers.authorization, `Bearer ${secretToken}`);
      const body = JSON.parse(await readReqBody(req));
      runnerStatusCalls.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, runner_cooldown: body.active ? body : null }));
      return;
    }

    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      const toolName = body.params?.name;
      const toolArgs = body.params?.arguments || {};

      if (toolName === 'control_project') {
        controlCalls.push(toolArgs);
        if (toolArgs.action === 'use') {
          if (Array.isArray(toolArgs.enabled_clis)) enabledClis = toolArgs.enabled_clis;
          if (toolArgs.cli_auto_approve === true) cliAutoApprove = true;
          if (toolArgs.features?.includes('visual_review')) visualReview = true;
        } else if (toolArgs.action === 'skip') {
          if (toolArgs.features?.includes('infinite_loop')) infiniteLoop = false;
        } else if (toolArgs.action === 'set_checkpoints') {
          checkpointsMode = toolArgs.checkpoints_mode;
        }
      } else if (toolName === 'get_next_step') {
        // Codex calls get_next_step -> advance project to PRODUCTION_COMPLETE
        phase = 'PRODUCTION_COMPLETE';
        loopStatus = 'PRODUCTION_COMPLETE';
        loopIteration += 1;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase,
              loop_status: loopStatus,
              next_required_tool: 'submit_milestone_build',
              state_snapshot: {
                loop_iteration: loopIteration,
                enabled_clis: enabledClis,
                detected_clis: ['claude', 'codex'],
                cli_role_mapping: { coding: 'claude', qa_audit: 'codex' },
                cli_auto_approve: cliAutoApprove,
                infinite_loop: infiniteLoop,
                visual_review_enabled: visualReview,
                checkpoints_mode: checkpointsMode,
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl, secretToken);
  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(
    [
      'run',
      '--dir',
      projectDir,
      '--auto-approve',
      '--visual_review:allow',
      '--infinite_loop:deny',
      '--checkpoints=uat',
    ],
    {
      stdout: out.stream,
      stderr: err.stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    }
  );

  assert.equal(code, 0, err.read() + out.read());
  assert.equal(controlCalls.some((c) => c.action === 'use' && c.cli_auto_approve === true && c.detected_clis.length > 0), true);
  assert.equal(controlCalls.some((c) => c.action === 'skip' && c.features.includes('infinite_loop')), true);
  assert.equal(controlCalls.some((c) => c.action === 'set_checkpoints' && c.checkpoints_mode === 'uat'), true);
  assert.equal(runnerStatusCalls.some((r) => r.active === true && r.agent === 'claude' && r.failover_agent === 'codex'), true);
  assert.equal(out.read().includes(secretToken), false);
  assert.equal(err.read().includes(secretToken), false);

  const logsDir = path.join(projectDir, '.praxloop', 'logs');
  const logFiles = fs.readdirSync(logsDir);
  assert.equal(logFiles.length, 1);
  const logText = fs.readFileSync(path.join(logsDir, logFiles[0]), 'utf8');
  assert.match(logText, /pxl_\*\*\*/);
  assert.equal(logText.includes(secretToken), false);
});

test('run sleeps across all-agent cooldown with 60s polling, wakes to resume, and honors --no-wait-on-limit & sleep cancel', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_sleeptesttoken0123456789abcdef0123456789';

  let attempts = 0;
  makeFakeExecutable(
    binDir,
    'claude',
    `
    import fs from 'node:fs';
    import path from 'node:path';
    const counterFile = path.join(process.cwd(), 'attempts.txt');
    const count = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, 'utf8')) : 0;
    fs.writeFileSync(counterFile, String(count + 1));
    if (count === 0) {
      console.error('Usage limit reached, try again in 2m');
      process.exit(1);
    }
    console.log('Resumed after cooldown');
    process.exit(0);
    `
  );

  let fakeNow = Date.UTC(2026, 11, 19, 10, 0, 0);
  let phase = 'PHASE_2_MILESTONE_BUILD';
  let loopStatus = 'MUST_CONTINUE';
  let loopIteration = 1;
  let reportCalls = 0;
  const statusHistory = [];

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/api/runner/status' && req.method === 'POST') {
      statusHistory.push(JSON.parse(await readReqBody(req)));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.params?.name === 'get_project_report') {
        reportCalls += 1;
        // On second run (after wake), mark complete
        if (fs.existsSync(path.join(projectDir, 'attempts.txt')) && Number(fs.readFileSync(path.join(projectDir, 'attempts.txt'), 'utf8')) >= 2) {
          phase = 'PRODUCTION_COMPLETE';
          loopStatus = 'PRODUCTION_COMPLETE';
          loopIteration = 2;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase,
              loop_status: loopStatus,
              state_snapshot: {
                loop_iteration: loopIteration,
                enabled_clis: ['claude'],
                detected_clis: ['claude'],
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl, secretToken);

  // 1. --no-wait-on-limit exits 1 immediately
  const noWaitOut = makeStreamCapture();
  const noWaitCode = await runCli(
    ['run', '--dir', projectDir, '--agent', 'claude', '--no-wait-on-limit', '--no-keep-awake'],
    {
      stdout: noWaitOut.stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
      now: () => fakeNow,
    }
  );
  assert.equal(noWaitCode, 1);

  // Reset attempt counter and run full sleep + poll + wake + resume
  fs.unlinkSync(path.join(projectDir, 'attempts.txt'));
  reportCalls = 0;
  statusHistory.length = 0;
  const out = makeStreamCapture();
  const code = await runCli(['run', '--dir', projectDir, '--agent', 'claude', '--no-keep-awake'], {
    stdout: out.stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    now: () => {
      // Advance 65s each time clock is checked during sleep so 1 tick polls and 3 ticks wake past 180s
      if (statusHistory.some((s) => s.active === true)) {
        fakeNow += 65_000;
      }
      return fakeNow;
    },
    tickMs: 5,
    pollIntervalMs: 60_000,
  });
  assert.equal(code, 0, out.read());
  assert.ok(reportCalls >= 3, 'expected sleep polling calls');
  assert.equal(statusHistory[0].active, true);
  assert.equal(statusHistory[statusHistory.length - 1].active, false);
  assert.match(out.read(), /Resumed after cooldown/);
});

test('run handles context-window/turn-cap recovery, 3-crash limit, zero-progress spin guard, missing binary failover, and Infinite Loop exit rules', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_recoverytest0123456789abcdef0123456789ab';

  // 1. Context-window / turn-cap recovery across 4 runs (exceeds maxFailures=3) then completes
  makeFakeExecutable(
    binDir,
    'claude',
    `
    import fs from 'node:fs';
    import path from 'node:path';
    const f = path.join(process.cwd(), 'ctx-count.txt');
    const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0;
    fs.writeFileSync(f, String(n + 1));
    if (n < 4) {
      console.error('Error: Reached the maximum number of turns');
      process.exit(1);
    }
    console.log('Done after context resets');
    process.exit(0);
    `
  );

  let phase = 'PHASE_2_MILESTONE_BUILD';
  let loopStatus = 'MUST_CONTINUE';
  let loopIteration = 1;
  let infiniteLoop = false;
  let paused = false;

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      const ctxCount = fs.existsSync(path.join(projectDir, 'ctx-count.txt'))
        ? Number(fs.readFileSync(path.join(projectDir, 'ctx-count.txt'), 'utf8'))
        : 0;
      if (ctxCount >= 5 && phase === 'PHASE_2_MILESTONE_BUILD') {
        phase = 'PRODUCTION_COMPLETE';
        loopStatus = 'PRODUCTION_COMPLETE';
        loopIteration = 2;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase,
              loop_status: loopStatus,
              state_snapshot: {
                loop_iteration: loopIteration,
                enabled_clis: ['claude'],
                detected_clis: ['claude'],
                infinite_loop: infiniteLoop,
                paused,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl, secretToken);
  const ctxCode = await runCli(['run', '--dir', projectDir, '--agent', 'claude', '--no-keep-awake'], {
    stdout: makeStreamCapture().stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    backoffMs: 1,
  });
  assert.equal(ctxCode, 0);

  // 2. Missing primary binary ("codex" missing, "claude" installed) -> immediate failover without crash
  fs.unlinkSync(path.join(projectDir, 'ctx-count.txt'));
  phase = 'PHASE_2_MILESTONE_BUILD';
  loopStatus = 'MUST_CONTINUE';
  const missingFailoverCode = await runCli(
    ['run', '--dir', projectDir, '--agents', 'codex,claude', '--no-keep-awake'],
    {
      stdout: makeStreamCapture().stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    }
  );
  assert.equal(missingFailoverCode, 0);

  // 3. 3-crash limit stops with exit 1
  fs.unlinkSync(path.join(projectDir, 'ctx-count.txt'));
  makeFakeExecutable(binDir, 'gemini', `console.error('unexpected crash'); process.exit(2);`);
  phase = 'PHASE_2_MILESTONE_BUILD';
  loopStatus = 'MUST_CONTINUE';
  const crashErr = makeStreamCapture();
  const crashCode = await runCli(['run', '--dir', projectDir, '--agent', 'gemini', '--no-keep-awake'], {
    stdout: makeStreamCapture().stream,
    stderr: crashErr.stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    backoffMs: 1,
  });
  assert.equal(crashCode, 1);
  assert.match(crashErr.read(), /3 consecutive non-limit/);

  // 4. Zero-progress exit-0 spin guard stops with exit 1 after 3 spins
  makeFakeExecutable(binDir, 'agy', `console.log('did nothing'); process.exit(0);`);
  const spinErr = makeStreamCapture();
  const spinCode = await runCli(['run', '--dir', projectDir, '--agent', 'agy', '--no-keep-awake'], {
    stdout: makeStreamCapture().stream,
    stderr: spinErr.stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    zeroProgressBackoffsMs: [1, 1],
  });
  assert.equal(spinCode, 1);
  assert.match(spinErr.read(), /zero-progress exit-0/);

  // 5. Normal-mode vs Infinite Loop exit conditions unit & integration checks
  assert.equal(
    shouldExitSupervisor({
      phase: 'PRODUCTION_COMPLETE',
      loop_status: 'PRODUCTION_COMPLETE',
      state_snapshot: { infinite_loop: false, paused: false },
    }).exit,
    true
  );
  assert.equal(
    shouldExitSupervisor({
      phase: 'PRODUCTION_COMPLETE',
      loop_status: 'PRODUCTION_COMPLETE',
      state_snapshot: { infinite_loop: true, paused: false },
    }).exit,
    false
  );
  assert.equal(
    shouldExitSupervisor({
      phase: 'AWAITING_USER_ACCEPTANCE',
      loop_status: 'AWAITING_USER_ACCEPTANCE',
      state_snapshot: { infinite_loop: true, paused: false },
    }).exit,
    false
  );
  assert.equal(
    shouldExitSupervisor({
      phase: 'AWAITING_CREDENTIALS',
      loop_status: 'AWAITING_CREDENTIALS',
      state_snapshot: { infinite_loop: true, paused: false },
    }).exit,
    true
  );
  assert.equal(
    shouldExitSupervisor({
      phase: 'AWAITING_USER_SETUP',
      loop_status: 'AWAITING_USER_SETUP',
      state_snapshot: { infinite_loop: true, paused: false },
    }).exit,
    true
  );
});

test('run exits 0 before overrides on AWAITING_USER_SETUP, supports --dry-run, and cancels sleep on dashboard pause', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  makeFakeExecutable(
    binDir,
    'claude',
    `console.error('You hit your usage limit, try again in 5m'); process.exit(1);`
  );

  let phase = 'AWAITING_USER_SETUP';
  let loopStatus = 'AWAITING_USER_SETUP';
  let paused = false;
  let infiniteLoop = false;
  let controlCalled = false;
  let pollCount = 0;

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/api/runner/status' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.params?.name === 'control_project') {
        controlCalled = true;
      } else if (body.params?.name === 'get_project_report') {
        pollCount += 1;
        if (pollCount >= 3) {
          paused = true;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase,
              loop_status: loopStatus,
              state_snapshot: {
                loop_iteration: 1,
                enabled_clis: ['claude'],
                detected_clis: ['claude'],
                infinite_loop: infiniteLoop,
                paused,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl);

  // 1. AWAITING_USER_SETUP exits 0 without sending control_project overrides
  const setupOut = makeStreamCapture();
  const setupCode = await runCli(
    ['run', '--dir', projectDir, '--auto-approve', '--visual_review:allow'],
    {
      stdout: setupOut.stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    }
  );
  assert.equal(setupCode, 0);
  assert.equal(controlCalled, false);
  assert.match(setupOut.read(), /AWAITING_USER_SETUP/);

  // 2. --dry-run emits spawn plan without executing claude
  phase = 'PHASE_2_MILESTONE_BUILD';
  loopStatus = 'MUST_CONTINUE';
  const dryOut = makeStreamCapture();
  const dryCode = await runCli(['run', '--dir', projectDir, '--agent', 'claude', '--dry-run', '--json'], {
    stdout: dryOut.stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
  });
  assert.equal(dryCode, 0);
  const dryJson = JSON.parse(dryOut.read());
  assert.equal(dryJson.dry_run, true);
  assert.equal(dryJson.selected_agent, 'claude');

  // 3. Sleep cancels immediately when dashboard sets paused=true during 60s poll
  pollCount = 0;
  paused = false;
  let fakeNow = Date.UTC(2026, 11, 19, 10, 0, 0);
  const sleepOut = makeStreamCapture();
  const sleepCode = await runCli(['run', '--dir', projectDir, '--agent', 'claude', '--no-keep-awake'], {
    stdout: sleepOut.stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    now: () => {
      fakeNow += 65_000;
      return fakeNow;
    },
    tickMs: 5,
    pollIntervalMs: 60_000,
  });
  assert.equal(sleepCode, 0);
  assert.match(sleepOut.read(), /paused/i);
});

test('run kills child process tree cleanly on AbortSignal / SIGINT', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  makeFakeExecutable(
    binDir,
    'claude',
    `console.log('CHILD_READY'); setInterval(() => {}, 1000);`
  );

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase: 'PHASE_2_MILESTONE_BUILD',
              loop_status: 'MUST_CONTINUE',
              state_snapshot: {
                loop_iteration: 1,
                enabled_clis: ['claude'],
                detected_clis: ['claude'],
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl);
  const abortController = new AbortController();
  const out = makeStreamCapture();
  let killCalls = 0;
  let childReadyTriggered = false;
  const signalAwareStdout = {
    ...out.stream,
    write(chunk) {
      const ok = out.stream.write(chunk);
      if (!childReadyTriggered && String(chunk).includes('CHILD_READY')) {
        childReadyTriggered = true;
        abortController.abort();
      }
      return ok;
    },
  };

  const runPromise = runCli(['run', '--dir', projectDir, '--agent', 'claude', '--no-keep-awake'], {
    stdout: signalAwareStdout,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    signal: abortController.signal,
    spawnSyncImpl: (cmd, args, opts) => {
      if (cmd === 'taskkill') killCalls += 1;
      return spawnSync(cmd, args, opts);
    },
  });

  const code = await runPromise;
  assert.equal(code, 0);
  assert.equal(childReadyTriggered, true);
  if (process.platform === 'win32') {
    assert.ok(killCalls >= 1, 'expected taskkill tree-kill on Windows');
  }

  // Also test killProcessTree directly for POSIX and win32 branches
  const winKilled = [];
  killProcessTree(
    { pid: 99999, kill: () => {} },
    { platform: 'win32', spawnSyncImpl: (cmd, args) => winKilled.push([cmd, args]) }
  );
  assert.deepEqual(winKilled, [['taskkill', ['/PID', '99999', '/T', '/F']]]);

  assert.equal(detectContextOrTurnLimit({ exitCode: 1, stderr: 'prompt is too long' }).isContextOrTurnLimit, true);
  assert.deepEqual(
    resolveAgentOrder({
      serverState: {
        enabled_clis: ['gemini', 'claude', 'codex'],
        cli_role_mapping: { coding: 'claude' },
      },
    }),
    ['claude', 'gemini', 'codex']
  );
});

test('run rejects symlink/junction traversal in .praxloop and .praxloop/logs', async (t) => {
  const { root, projectDir, homeDir, binDir } = makeTempWorkspace(t);
  makeFakeExecutable(binDir, 'codex', `process.exit(0);`);

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase: 'PHASE_2_MILESTONE_BUILD',
              loop_status: 'MUST_CONTINUE',
              state_snapshot: {
                loop_iteration: 1,
                enabled_clis: ['codex'],
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl);
  const outsideTarget = path.join(root, 'outside-logs');
  fs.mkdirSync(outsideTarget, { recursive: true });
  const praxloopDir = path.join(projectDir, '.praxloop');
  let linkCreated = false;
  try {
    fs.symlinkSync(outsideTarget, praxloopDir, process.platform === 'win32' ? 'junction' : 'dir');
    linkCreated = true;
  } catch (err) {
    if (!(process.platform === 'win32' && err?.code === 'EPERM')) {
      throw err;
    }
  }

  if (linkCreated) {
    const err = makeStreamCapture();
    const code = await runCli(['run', '--dir', projectDir, '--agent', 'codex', '--no-keep-awake'], {
      stdout: makeStreamCapture().stream,
      stderr: err.stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    });
    assert.equal(code, 1);
    assert.match(err.read(), /symbolic link/i);
    assert.equal(fs.readdirSync(outsideTarget).length, 0);
  }
});

test('regression: run redacts project_token even when split across stdout/stderr chunks', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_chunksplitsecret0123456789abcdef01234567';

  makeFakeExecutable(
    binDir,
    'codex',
    `
    process.stdout.write('Leaked prefix: pxl_ch');
    setTimeout(() => {
      process.stdout.write('unksplitsecret0123456789abcdef01234567\\n');
      process.exit(0);
    }, 25);
    `
  );

  let calls = 0;
  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      calls += 1;
      const done = calls >= 3;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase: done ? 'PRODUCTION_COMPLETE' : 'PHASE_2_MILESTONE_BUILD',
              loop_status: done ? 'PRODUCTION_COMPLETE' : 'MUST_CONTINUE',
              state_snapshot: {
                loop_iteration: calls,
                enabled_clis: ['codex'],
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl, secretToken);
  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(['run', '--dir', projectDir, '--agent', 'codex', '--no-keep-awake'], {
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
  });
  assert.equal(code, 0, err.read());
  assert.equal(out.read().includes(secretToken), false, 'raw token leaked to stdout across chunks');

  const logsDir = path.join(projectDir, '.praxloop', 'logs');
  const logFile = fs.readdirSync(logsDir)[0];
  const logText = fs.readFileSync(path.join(logsDir, logFile), 'utf8');
  assert.equal(logText.includes(secretToken), false, 'raw token leaked to log file across chunks');
});

test('regression: buildSupervisorPrompt sanitizes envelope identifiers', () => {
  const dirtyPrompt = buildSupervisorPrompt({
    phase: 'PHASE_2"&calc&',
    next_required_tool: 'get_next_step|whoami',
    state_snapshot: { current_milestone: 'M1"&echo PWNED>pwn.txt&"' },
  });
  assert.equal(/["&|<>^%]/.test(dirtyPrompt), false, `unsafe chars remained in prompt: ${dirtyPrompt}`);
});

test('regression: Windows cmd.exe fallback blocks shell injection & supports space paths', (t) => {
  const { root } = makeTempWorkspace(t);
  if (process.platform !== 'win32') return;

  const spaceDir = path.join(root, 'dir with spaces');
  fs.mkdirSync(spaceDir, { recursive: true });
  const customCmd = path.join(spaceDir, 'custom-cli.cmd');
  fs.writeFileSync(customCmd, '@ECHO off\r\necho CMD_RAN_OK\r\n', 'utf8');

  const marker = path.join(root, 'cmd-injected.txt');
  const spec = buildAgentSpawnSpec('claude', {
    prompt: `Read .praxloop.json (current phase=M1"&echo PWNED>${marker}&")`,
    autoApprove: true,
    resolvedPath: customCmd,
    platform: 'win32',
  });
  const res = spawnSync(spec.command, spec.args, {
    cwd: root,
    env: spec.env,
    encoding: 'utf8',
    shell: false,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  assert.equal(fs.existsSync(marker), false, 'cmd.exe fallback executed injected shell command');
  assert.equal(res.status, 0, `cmd.exe fallback failed on space path: ${res.stderr}`);
  assert.match(res.stdout, /CMD_RAN_OK/);

  // Also test non-space .cmd path with embedded quote + & in prompt (Case A)
  const plainCmd = path.join(root, 'plain-cli.cmd');
  fs.writeFileSync(plainCmd, '@ECHO off\r\necho PLAIN_OK\r\n', 'utf8');
  const marker2 = path.join(root, 'cmd-injected-2.txt');
  const spec2 = buildAgentSpawnSpec('claude', {
    prompt: `Read .praxloop.json (current phase=M1"&echo PWNED>${marker2}&")`,
    autoApprove: true,
    resolvedPath: plainCmd,
    platform: 'win32',
  });
  const res2 = spawnSync(spec2.command, spec2.args, {
    cwd: root,
    env: spec2.env,
    encoding: 'utf8',
    shell: false,
    windowsVerbatimArguments: spec2.windowsVerbatimArguments,
  });
  assert.equal(fs.existsSync(marker2), false, 'cmd.exe fallback executed injected command via embedded quote');
  assert.equal(res2.status, 0, `cmd.exe fallback failed on quote prompt: ${res2.stderr}`);

  // Also test realistic %*-forwarding .cmd wrapper with & in prompt (quoteCmdExeArg must not emit unquoted & into %*)
  const fwdJs = path.join(root, 'fwd-entry.mjs');
  fs.writeFileSync(fwdJs, 'console.log("FWD_OK:" + process.argv.slice(2).join("|"));', 'utf8');
  const fwdCmd = path.join(root, 'fwd-cli.cmd');
  fs.writeFileSync(fwdCmd, `@ECHO off\r\n"${process.execPath}" "${fwdJs}" %*\r\n`, 'utf8');
  const marker3 = path.join(root, 'cmd-injected-3.txt');
  const spec3 = buildAgentSpawnSpec('claude', {
    prompt: `hello & echo PWNED>${marker3}`,
    autoApprove: true,
    resolvedPath: fwdCmd,
    platform: 'win32',
  });
  const res3 = spawnSync(spec3.command, spec3.args, {
    cwd: root,
    env: spec3.env,
    encoding: 'utf8',
    shell: false,
    windowsVerbatimArguments: spec3.windowsVerbatimArguments,
  });
  assert.equal(fs.existsSync(marker3), false, 'cmd.exe fallback executed injected command via %* expansion');
  assert.equal(res3.status, 0, `cmd.exe %* wrapper failed: ${res3.stderr}`);
  assert.match(res3.stdout, /FWD_OK:/);
});

test('ANSI TTY status panel renderer formats failover rail, cooldown countdown, wake-lock, elapsed time, and redacts secrets', () => {
  const secretToken = 'pxl_panelredaction0123456789abcdef0123456789';
  const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);

  assert.equal(shouldUseAnsiPanel({ stdout: { isTTY: true }, flags: {}, env: {} }), true);
  assert.equal(shouldUseAnsiPanel({ stdout: { isTTY: false }, flags: {}, env: {} }), false);
  assert.equal(shouldUseAnsiPanel({ stdout: { isTTY: true }, flags: { plain: true }, env: {} }), false);
  assert.equal(shouldUseAnsiPanel({ stdout: { isTTY: true }, flags: { json: true }, env: {} }), false);
  assert.equal(shouldUseAnsiPanel({ stdout: { isTTY: true }, flags: {}, env: { TERM: 'dumb' } }), false);

  assert.equal(formatDurationCompact(0), '00m 00s');
  assert.equal(formatDurationCompact(65_000), '01m 05s');
  assert.equal(formatDurationCompact(3_661_000), '1h 01m 01s');

  const railPlain = formatFailoverRail({
    agents: ['claude', 'codex', 'gemini'],
    activeAgent: 'codex',
    cooldownUntilByAgent: new Map([['claude', nowMs + 120_000]]),
    missingAgents: new Set(['gemini']),
    nowMs,
    color: false,
  });
  assert.equal(railPlain, 'claude [cooldown] -> codex [active] -> gemini [missing]');

  const activePanel = renderStatusPanel(
    {
      projectName: `Orbit Drift ${secretToken}\x1b[31mINJECT\x1b[0m`,
      phase: 'PHASE_2_MILESTONE_BUILD',
      milestone: 'M2',
      cycle: 2,
      agents: ['claude', 'codex'],
      activeAgent: 'codex',
      cooldownUntilByAgent: new Map([['claude', nowMs + 185_000]]),
      missingAgents: new Set(),
      sleeping: false,
      keepAwake: true,
      wakeLockActive: false,
      startedAtMs: nowMs - 83_000,
      nowMs,
      statusText: `Running codex ${secretToken}`,
      columns: 80,
    },
    { color: true, secretTokens: [secretToken] }
  );
  assert.equal(activePanel.lineCount, 7);
  assert.match(activePanel.text, /\+[-]+\+/);
  assert.match(activePanel.text, /Orbit Drift/);
  assert.match(activePanel.text, /PHASE_2_MILESTONE_BUILD/);
  assert.match(activePanel.text, /Cycle: 2/);
  assert.match(activePanel.text, /claude \[cooldown\]/);
  assert.match(activePanel.text, /codex \[active\]/);
  assert.match(activePanel.text, /Elapsed: 01m 23s/);
  assert.equal(activePanel.text.includes(secretToken), false);
  assert.equal(activePanel.text.includes('\x1b[31mINJECT'), false);

  // Hardening: token split by an embedded ESC sequence must be rejoined and fully redacted
  const splitSecret = `${secretToken.slice(0, 10)}\x1b[31m${secretToken.slice(10)}`;
  const splitPanel = renderStatusPanel(
    {
      projectName: 'Orbit Drift',
      phase: `PHASE_${splitSecret}`,
      cycle: 1,
      agents: ['claude'],
      activeAgent: 'claude',
      nowMs,
      startedAtMs: nowMs,
      columns: 80,
    },
    { color: false, secretTokens: [secretToken] }
  );
  assert.equal(splitPanel.text.includes(secretToken), false);
  assert.equal(splitPanel.text.includes(secretToken.slice(12)), false);
  assert.match(splitPanel.text, /pxl_\*\*\*/);

  const sleepPanel = renderStatusPanel(
    {
      projectName: 'Orbit Drift',
      phase: 'PHASE_2_MILESTONE_BUILD',
      cycle: 1,
      agents: ['claude', 'codex'],
      activeAgent: null,
      cooldownUntilByAgent: new Map([
        ['claude', nowMs + 90_000],
        ['codex', nowMs + 65_000],
      ]),
      sleeping: true,
      wakeAtMs: nowMs + 65_000,
      keepAwake: true,
      wakeLockActive: true,
      startedAtMs: nowMs - 30_000,
      nowMs,
      columns: 80,
    },
    { color: false, secretTokens: [secretToken] }
  );
  assert.match(sleepPanel.text, /Cooldown: 01m 05s remaining \| Wake-lock: active/);
  assert.match(sleepPanel.text, /claude \[cooldown\] -> codex \[cooldown\]/);
  assert.match(sleepPanel.text, /Elapsed: 00m 30s/);

  assert.equal(shouldPrintStarNote({ exitCode: 0, reason: 'PRODUCTION_COMPLETE', flags: {} }), true);
  assert.equal(shouldPrintStarNote({ exitCode: 0, reason: 'PRODUCTION_COMPLETE', flags: { plain: true } }), true);
  assert.equal(shouldPrintStarNote({ exitCode: 0, reason: 'PRODUCTION_COMPLETE', flags: { json: true } }), false);
  assert.equal(shouldPrintStarNote({ exitCode: 0, reason: 'PRODUCTION_COMPLETE', flags: { dryRun: true } }), false);
  assert.equal(shouldPrintStarNote({ exitCode: 1, reason: 'PRODUCTION_COMPLETE', flags: {} }), false);
  assert.equal(shouldPrintStarNote({ exitCode: 0, reason: 'paused', flags: {} }), false);
});

test('run renders live ANSI panel on TTY with failover rail, ticking cooldown sleep, token redaction, and PRODUCTION_COMPLETE star note', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_ttysecret0123456789abcdef0123456789abcdef';

  let codexAttempts = 0;
  makeFakeExecutable(
    binDir,
    'claude',
    `
    console.error("You've hit your usage limit; try again in 180s");
    process.exit(1);
    `
  );
  makeFakeExecutable(
    binDir,
    'codex',
    `
    import fs from 'node:fs';
    import path from 'node:path';
    const marker = path.join(process.cwd(), '.codex-attempts');
    const prev = fs.existsSync(marker) ? Number(fs.readFileSync(marker, 'utf8')) : 0;
    fs.writeFileSync(marker, String(prev + 1), 'utf8');
    const anchor = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.praxloop.json'), 'utf8'));
    if (prev === 0) {
      console.error("usage limit reached; try again in 30s " + anchor.project_token);
      process.exit(1);
    }
    await fetch(anchor.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'codex-done',
        method: 'tools/call',
        params: { name: 'get_next_step', arguments: { project_token: anchor.project_token } },
      }),
    });
    console.log("Verified build for " + anchor.project_token);
    process.exit(0);
    `
  );

  let phase = 'PHASE_2_MILESTONE_BUILD';
  let loopStatus = 'MUST_CONTINUE';
  let loopIteration = 2;

  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/api/runner/status' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.params?.name === 'get_next_step') {
        codexAttempts += 1;
        phase = 'PRODUCTION_COMPLETE';
        loopStatus = 'PRODUCTION_COMPLETE';
        loopIteration += 1;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase,
              loop_status: loopStatus,
              next_required_tool: 'submit_milestone_build',
              state_snapshot: {
                project_name: `Orbit Drift ${secretToken}`,
                loop_iteration: loopIteration,
                improvement_cycle: 1,
                current_milestone: 'M1',
                enabled_clis: ['claude', 'codex'],
                detected_clis: ['claude', 'codex'],
                cli_role_mapping: { coding: 'claude', qa_audit: 'codex' },
                infinite_loop: false,
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl, secretToken);

  let fakeNow = Date.UTC(2026, 11, 20, 12, 0, 0);
  const advancingNow = () => {
    fakeNow += 10_000;
    return fakeNow;
  };

  const out = makeStreamCapture({ isTTY: true, columns: 84 });
  const err = makeStreamCapture({ isTTY: true, columns: 84 });

  const code = await runCli(
    ['run', '--dir', projectDir, '--agents', 'claude,codex', '--no-keep-awake'],
    {
      stdout: out.stream,
      stderr: err.stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE', TERM: 'xterm-256color', NO_COLOR: '' },
      now: advancingNow,
      tickMs: 5,
      panelRefreshMs: 0,
      pollIntervalMs: 60_000,
    }
  );

  assert.equal(code, 0, err.read() + out.read());
  assert.equal(codexAttempts, 1);

  const stdoutText = out.read();
  assert.match(stdoutText, /\x1b\[\?25l/);
  assert.match(stdoutText, /\x1b\[\?25h/);
  assert.match(stdoutText, /\+[-]+\+/);
  assert.match(stdoutText, /Orbit Drift/);
  assert.match(stdoutText, /PHASE_2_MILESTONE_BUILD/);
  assert.match(stdoutText, /claude \[cooldown\].*codex \[active\]/);
  const countdownMatches = [...stdoutText.matchAll(/Cooldown: (\d{2}m \d{2}s) remaining \| Wake-lock: off/g)].map(
    (m) => m[1]
  );
  assert.ok(new Set(countdownMatches).size >= 2, `Expected live ticking countdown, saw: ${countdownMatches.join(', ')}`);
  assert.match(stdoutText, /Elapsed: /);
  assert.equal(stdoutText.includes(PRODUCTION_COMPLETE_STAR_NOTE), true);
  assert.equal(stdoutText.includes(secretToken), false);
  assert.equal(err.read().includes(secretToken), false);

  const logsDir = path.join(projectDir, '.praxloop', 'logs');
  const logFiles = fs.readdirSync(logsDir);
  assert.equal(logFiles.length, 1);
  const logText = fs.readFileSync(path.join(logsDir, logFiles[0]), 'utf8');
  assert.equal(logText.includes(secretToken), false);
});

test('run falls back cleanly to plain lines on --plain and non-TTY, and suppresses star note in --json, error, and non-complete exits', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_plainfallback0123456789abcdef0123456789';

  makeFakeExecutable(
    binDir,
    'claude',
    `
    import fs from 'node:fs';
    import path from 'node:path';
    const anchor = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.praxloop.json'), 'utf8'));
    if (process.env.FORCE_FAIL === '1') {
      console.error('hard crash');
      process.exit(2);
    }
    await fetch(anchor.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'claude-complete',
        method: 'tools/call',
        params: { name: 'get_next_step', arguments: { project_token: anchor.project_token } },
      }),
    });
    console.log('Done');
    process.exit(0);
    `
  );

  let mode = 'complete';
  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.params?.name === 'get_next_step' && mode === 'complete') {
        mode = 'already_complete';
      }
      const isPaused = mode === 'paused';
      const isDone = mode === 'already_complete';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase: isDone ? 'PRODUCTION_COMPLETE' : 'PHASE_2_MILESTONE_BUILD',
              loop_status: isDone ? 'PRODUCTION_COMPLETE' : 'MUST_CONTINUE',
              next_required_tool: 'submit_milestone_build',
              state_snapshot: {
                project_name: 'Plain Test',
                loop_iteration: 1,
                enabled_clis: ['claude'],
                detected_clis: ['claude'],
                infinite_loop: false,
                paused: isPaused,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl, secretToken);

  const ttyEnv = { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE', TERM: 'xterm-256color' };

  // 1. --plain on a TTY: no ANSI escapes, no bordered panel, prints star note on PRODUCTION_COMPLETE
  mode = 'complete';
  const outPlain = makeStreamCapture({ isTTY: true, columns: 80 });
  const errPlain = makeStreamCapture({ isTTY: true, columns: 80 });
  const codePlain = await runCli(['run', '--dir', projectDir, '--agent', 'claude', '--plain'], {
    stdout: outPlain.stream,
    stderr: errPlain.stream,
    cwd: projectDir,
    homeDir,
    env: ttyEnv,
  });
  assert.equal(codePlain, 0, errPlain.read() + outPlain.read());
  assert.equal(outPlain.read().includes('\x1b['), false);
  assert.equal(outPlain.read().includes('+---'), false);
  assert.match(outPlain.read(), /\[run\]/);
  assert.equal(outPlain.read().includes(PRODUCTION_COMPLETE_STAR_NOTE), true);

  // 2. Non-TTY without --plain: auto-fallback to plain lines, prints star note on PRODUCTION_COMPLETE
  mode = 'complete';
  const outNonTty = makeStreamCapture({ isTTY: false });
  const errNonTty = makeStreamCapture({ isTTY: false });
  const codeNonTty = await runCli(['run', '--dir', projectDir, '--agent', 'claude'], {
    stdout: outNonTty.stream,
    stderr: errNonTty.stream,
    cwd: projectDir,
    homeDir,
    env: ttyEnv,
  });
  assert.equal(codeNonTty, 0, errNonTty.read() + outNonTty.read());
  assert.equal(outNonTty.read().includes('\x1b['), false);
  assert.equal(outNonTty.read().includes(PRODUCTION_COMPLETE_STAR_NOTE), true);

  // 3. --json on a TTY at PRODUCTION_COMPLETE: pure NDJSON, no ANSI, NO star note
  mode = 'complete';
  const outJson = makeStreamCapture({ isTTY: true, columns: 80 });
  const errJson = makeStreamCapture({ isTTY: true, columns: 80 });
  const codeJson = await runCli(['run', '--dir', projectDir, '--agent', 'claude', '--json'], {
    stdout: outJson.stream,
    stderr: errJson.stream,
    cwd: projectDir,
    homeDir,
    env: ttyEnv,
  });
  assert.equal(codeJson, 0, errJson.read() + outJson.read());
  assert.equal(outJson.read().includes('\x1b['), false);
  assert.equal(outJson.read().includes(PRODUCTION_COMPLETE_STAR_NOTE), false);
  for (const line of outJson.read().trim().split('\n')) {
    assert.doesNotThrow(() => JSON.parse(line));
  }

  // 4. Error exit (crash): NO star note
  mode = 'running';
  const outErr = makeStreamCapture({ isTTY: true, columns: 80 });
  const errErr = makeStreamCapture({ isTTY: true, columns: 80 });
  const codeErr = await runCli(
    ['run', '--dir', projectDir, '--agent', 'claude', '--max-failures', '1'],
    {
      stdout: outErr.stream,
      stderr: errErr.stream,
      cwd: projectDir,
      homeDir,
      env: { ...ttyEnv, FORCE_FAIL: '1' },
      backoffMs: 1,
      panelRefreshMs: 0,
    }
  );
  assert.equal(codeErr, 1);
  assert.equal(outErr.read().includes(PRODUCTION_COMPLETE_STAR_NOTE), false);

  // 5. Paused exit 0 (not PRODUCTION_COMPLETE): NO star note
  mode = 'paused';
  const outPaused = makeStreamCapture({ isTTY: true, columns: 80 });
  const errPaused = makeStreamCapture({ isTTY: true, columns: 80 });
  const codePaused = await runCli(['run', '--dir', projectDir, '--agent', 'claude'], {
    stdout: outPaused.stream,
    stderr: errPaused.stream,
    cwd: projectDir,
    homeDir,
    env: ttyEnv,
  });
  assert.equal(codePaused, 0);
  assert.equal(outPaused.read().includes(PRODUCTION_COMPLETE_STAR_NOTE), false);
});

test('v0.5.0: init configures opencode and windsurf targets with .bak backups and live 22-tool MCP handshake', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);

  assert.equal(SUPPORTED_CLI_BINARIES.includes('opencode'), true);
  assert.equal(SUPPORTED_CLIENT_TARGETS.includes('opencode'), true);
  assert.equal(SUPPORTED_CLIENT_TARGETS.includes('windsurf'), true);

  // Pre-seed existing configs to verify merge + .bak preservation
  const openCodePath = path.join(homeDir, '.config', 'opencode', 'opencode.json');
  fs.mkdirSync(path.dirname(openCodePath), { recursive: true });
  fs.writeFileSync(
    openCodePath,
    JSON.stringify({ theme: 'night', mcp: { existingServer: { type: 'local' } } }, null, 2),
    'utf8'
  );

  const windsurfPath = path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json');
  fs.mkdirSync(path.dirname(windsurfPath), { recursive: true });
  fs.writeFileSync(
    windsurfPath,
    JSON.stringify({ mcpServers: { other: { serverUrl: 'https://other.example/mcp' } } }, null, 2),
    'utf8'
  );

  const fakeOpencode = path.join(binDir, process.platform === 'win32' ? 'opencode.exe' : 'opencode');
  fs.writeFileSync(fakeOpencode, 'bin', { mode: 0o755 });
  const detected = detectInstalledClientTargets({
    projectDir,
    homeDir,
    env: { PATH: binDir, PATHEXT: '.EXE;.CMD' },
  });
  assert.equal(detected.includes('opencode'), true);
  assert.equal(detected.includes('windsurf'), true);

  // 1. Plain init with live SSE MCP handshake (22 tools)
  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(
    ['init', '--client', 'opencode,windsurf', '--dir', projectDir],
    {
      stdout: out.stream,
      stderr: err.stream,
      cwd: projectDir,
      homeDir,
      env: { PATH: binDir, PATHEXT: '.EXE;.CMD' },
      fetchImpl: makeMockMcpHandshakeFetch({ version: '1.8.0', toolCount: 22, sse: true }),
    }
  );
  assert.equal(code, 0, err.read());
  assert.equal(fs.existsSync(`${openCodePath}.bak`), true);
  assert.equal(fs.existsSync(`${windsurfPath}.bak`), true);

  const ocJson = JSON.parse(fs.readFileSync(openCodePath, 'utf8'));
  assert.equal(ocJson.theme, 'night');
  assert.deepEqual(ocJson.mcp.existingServer, { type: 'local' });
  assert.deepEqual(ocJson.mcp.praxloop, {
    type: 'remote',
    url: PRAXLOOP_MCP_URL,
    enabled: true,
  });

  const wsJson = JSON.parse(fs.readFileSync(windsurfPath, 'utf8'));
  assert.deepEqual(wsJson.mcpServers.other, { serverUrl: 'https://other.example/mcp' });
  assert.deepEqual(wsJson.mcpServers.praxloop, { serverUrl: PRAXLOOP_MCP_URL });

  const outText = out.read();
  assert.match(outText, /Verified live MCP handshake: 22 tools ready at https:\/\/praxloop\.pro\/mcp/);
  assert.match(outText, /Next step: Paste into OpenCode, Windsurf: "Build <your idea> with Praxloop"/);

  // 2. --json mode emits a single valid JSON object with handshake + starter_prompt and zero plain banners
  const jsonOut = makeStreamCapture();
  const jsonErr = makeStreamCapture();
  const jsonCode = await runCli(
    ['init', '--client', 'opencode', '--json', '--dir', projectDir],
    {
      stdout: jsonOut.stream,
      stderr: jsonErr.stream,
      cwd: projectDir,
      homeDir,
      env: { PATH: '' },
      fetchImpl: makeMockMcpHandshakeFetch({ version: '1.8.0', toolCount: 22, sse: false }),
    }
  );
  assert.equal(jsonCode, 0, jsonErr.read());
  const parsed = JSON.parse(jsonOut.read());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.handshake.ok, true);
  assert.equal(parsed.handshake.tool_count, 22);
  assert.equal(parsed.handshake.server_version, '1.8.0');
  assert.match(parsed.starter_prompt, /^Next step: Paste into OpenCode:/);

  // 3. Offline / wrong tool count fallback is non-fatal and preserves written config files
  const warnOut = makeStreamCapture();
  const warnCode = await runCli(['init', '--client', 'windsurf', '--dir', projectDir], {
    stdout: warnOut.stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { PATH: '' },
    fetchImpl: makeOfflineFetch(),
  });
  assert.equal(warnCode, 0);
  assert.match(warnOut.read(), /Could not verify live MCP handshake/);
  assert.match(warnOut.read(), /Next step: Paste into Windsurf:/);
});

test('v0.5.0: opencode spawn spec, failover, and Morning / Exit Summary across run exit paths without token leakage', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  const secretToken = 'pxl_v050summarysecret0123456789abcdef01234567';

  const ocSpec = buildAgentSpawnSpec('opencode', {
    prompt: 'Line1\nLine2',
    resolvedPath: '/usr/local/bin/opencode',
    platform: 'linux',
  });
  assert.equal(ocSpec.shell, false);
  assert.deepEqual(ocSpec.args, ['run', 'Line1 Line2']);

  makeFakeExecutable(
    binDir,
    'claude',
    `
    console.error("You've hit your usage limit; try again in 5m");
    process.exit(1);
    `
  );
  makeFakeExecutable(
    binDir,
    'opencode',
    `
    import fs from 'node:fs';
    import path from 'node:path';
    const anchor = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.praxloop.json'), 'utf8'));
    if (process.env.OPENCODE_CRASH === '1') {
      console.error('opencode hard error');
      process.exit(2);
    }
    await fetch(anchor.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'opencode-done',
        method: 'tools/call',
        params: { name: 'get_next_step', arguments: { project_token: anchor.project_token } },
      }),
    });
    console.log('OpenCode completed run for ' + anchor.project_token);
    process.exit(0);
    `
  );

  let mode = 'running';
  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/api/runner/status' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.params?.name === 'get_next_step' && mode === 'running') {
        mode = 'complete';
      }
      const isComplete = mode === 'complete';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase: isComplete ? 'PRODUCTION_COMPLETE' : 'PHASE_2_MILESTONE_BUILD',
              loop_status: isComplete ? 'PRODUCTION_COMPLETE' : 'MUST_CONTINUE',
              next_required_tool: 'submit_milestone_build',
              state_snapshot: {
                project_name: 'OpenCode Failover',
                loop_iteration: isComplete ? 2 : 1,
                improvement_cycle: 1,
                enabled_clis: ['claude', 'opencode'],
                detected_clis: ['claude', 'opencode'],
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, baseUrl, secretToken);

  // 1. Clean completion after claude -> opencode failover emits Morning / Exit Summary in plain output
  mode = 'running';
  const plainOut = makeStreamCapture();
  const plainCode = await runCli(
    ['run', '--dir', projectDir, '--agents', 'claude,opencode', '--no-keep-awake'],
    {
      stdout: plainOut.stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    }
  );
  assert.equal(plainCode, 0, plainOut.read());
  const plainText = plainOut.read();
  assert.match(plainText, /Praxloop Run Summary:/);
  assert.match(plainText, /CLIs Used:\s+claude, opencode \(1 failover\(s\), 1 quota retry\(s\)\)/);
  assert.match(plainText, /Final State:\s+PRODUCTION_COMPLETE \/ PRODUCTION_COMPLETE/);
  assert.match(plainText, /Tracker URL:\s+http:\/\/127\.0\.0\.1:\d+\/p\/view_run_1/);
  assert.equal(plainText.includes(secretToken), false);

  // 2. --json mode emits structured exit_summary event with zero plain-text banners
  mode = 'running';
  const jsonOut = makeStreamCapture();
  const jsonCode = await runCli(
    ['run', '--dir', projectDir, '--agents', 'claude,opencode', '--json', '--no-keep-awake'],
    {
      stdout: jsonOut.stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    }
  );
  assert.equal(jsonCode, 0, jsonOut.read());
  const jsonEvents = jsonOut
    .read()
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const summaryEvent = jsonEvents.find((e) => e.event === 'exit_summary');
  assert.ok(summaryEvent);
  assert.equal(summaryEvent.exit_code, 0);
  assert.equal(summaryEvent.cli_switch_count, 1);
  assert.deepEqual(summaryEvent.clis_used, ['claude', 'opencode']);
  assert.equal(jsonOut.read().includes(secretToken), false);

  // 3. Error exit path also emits Exit Summary with exit_code=1
  mode = 'running';
  const errOut = makeStreamCapture();
  const errCode = await runCli(
    ['run', '--dir', projectDir, '--agent', 'opencode', '--max-failures', '1', '--no-keep-awake'],
    {
      stdout: errOut.stream,
      stderr: makeStreamCapture().stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE', OPENCODE_CRASH: '1' },
      backoffMs: 1,
    }
  );
  assert.equal(errCode, 1);
  assert.match(errOut.read(), /Praxloop Run Summary:/);
  assert.match(errOut.read(), /reason: max_failures, exit: 1/);
  assert.equal(errOut.read().includes(secretToken), false);

  // 4. Stop sentinel exit path emits Exit Summary cleanly
  fs.mkdirSync(path.join(projectDir, '.praxloop'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, '.praxloop', 'stop'), 'stop\n', 'utf8');
  const stopOut = makeStreamCapture();
  const stopCode = await runCli(['run', '--dir', projectDir, '--agent', 'opencode'], {
    stdout: stopOut.stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
  });
  assert.equal(stopCode, 0);
  assert.match(stopOut.read(), /Praxloop Run Summary:/);
  assert.match(stopOut.read(), /reason: stop_sentinel, exit: 0/);
});

test('v0.5.0: hash supports 250 MB video cap vs 25 MB non-video cap and inspects 25 expanded reference extensions', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  assert.equal(MAX_LOCAL_EVIDENCE_BYTES, 25_000_000);
  assert.equal(MAX_VIDEO_EVIDENCE_BYTES, 250_000_000);
  assert.equal(getMaxLocalEvidenceBytesForPath('demo.mp4'), 250_000_000);
  assert.equal(getMaxLocalEvidenceBytesForPath('clip.MOV'), 250_000_000);
  assert.equal(getMaxLocalEvidenceBytesForPath('shot.png'), 25_000_000);
  assert.equal(getMaxLocalEvidenceBytesForPath('spec.pdf'), 25_000_000);

  const refsDir = path.join(projectDir, '.praxloop', 'references');
  fs.mkdirSync(refsDir, { recursive: true });
  fs.writeFileSync(path.join(refsDir, 'README.txt'), 'readme', 'utf8');

  // Create 25 files across expanded image/video/doc extensions
  const exts = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp4', '.webm', '.mov', '.mkv', '.txt', '.md', '.pdf', '.json'];
  for (let i = 0; i < 25; i++) {
    const ext = exts[i % exts.length];
    fs.writeFileSync(path.join(refsDir, `ref-${i + 1}${ext}`), `data-${i + 1}`, 'utf8');
  }
  const hygiene = inspectPraxloopConfigHygiene(projectDir);
  assert.equal(hygiene.referenceImageCount, 25);
  assert.equal(hygiene.referenceCount, 25);

  const vidOut = makeStreamCapture();
  const vidErr = makeStreamCapture();
  const vidCode = await runCli(['hash', '.praxloop/references/ref-7.mp4', '--dir', projectDir], {
    stdout: vidOut.stream,
    stderr: vidErr.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(vidCode, 0, vidErr.read());
  const hashed = JSON.parse(vidOut.read());
  assert.equal(hashed[0].label, 'ref-7.mp4');
});

test('v0.6.0: .avif support in reference extensions, README, hygiene, and hash', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);
  assert.equal(REFERENCE_IMAGE_EXTENSIONS.includes('.avif'), true);
  assert.match(REFERENCES_README_TEXT, /\.avif/);
  assert.equal(getMaxLocalEvidenceBytesForPath('hero.avif'), 25_000_000);

  const refsDir = path.join(projectDir, '.praxloop', 'references');
  fs.mkdirSync(refsDir, { recursive: true });
  const avifPath = path.join(refsDir, 'hero.avif');
  const avifData = Buffer.from('avif-mock-binary-payload');
  fs.writeFileSync(avifPath, avifData);

  const hygiene = inspectPraxloopConfigHygiene(projectDir);
  assert.equal(hygiene.referenceImageCount, 1);

  const out = makeStreamCapture();
  const err = makeStreamCapture();
  const code = await runCli(['hash', '.praxloop/references/hero.avif', '--dir', projectDir], {
    stdout: out.stream,
    stderr: err.stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(code, 0, err.read());
  const hashed = JSON.parse(out.read());
  assert.equal(hashed[0].path, '.praxloop/references/hero.avif');
  assert.equal(hashed[0].label, 'hero.avif');
  assert.equal(hashed[0].size_bytes, avifData.length);
  assert.equal(hashed[0].sha256, crypto.createHash('sha256').update(avifData).digest('hex'));
});

test('v0.7.0: callMcpJsonRpc sends User-Agent praxloop-cli/0.7.0 and extractServerStateFromEnvelope extracts client_name and client_environment', async (t) => {
  assert.equal(CLI_USER_AGENT, 'praxloop-cli/0.7.0');
  const seenHeaders = [];
  const baseUrl = await startMockServer(t, async (req, res) => {
    seenHeaders.push(req.headers['user-agent']);
    await readReqBody(req);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'ua-test',
        result: {
          structuredContent: {
            phase: 'PHASE_2_MILESTONE_BUILD',
            loop_status: 'MUST_CONTINUE',
            state_snapshot: {
              client_name: 'claude_desktop',
              client_environment: 'chat_only',
              enabled_clis: [],
              detected_clis: [],
            },
          },
        },
      })
    );
  });

  const rpcRes = await callMcpJsonRpc(`${baseUrl}/mcp`, {
    jsonrpc: '2.0',
    id: 'ua-test',
    method: 'tools/call',
    params: { name: 'get_next_step', arguments: { project_token: 'pxl_ua_test_123456' } },
  });
  assert.equal(seenHeaders[0], 'praxloop-cli/0.7.0');

  const extracted = extractServerStateFromEnvelope(rpcRes.result.structuredContent);
  assert.equal(extracted.client_name, 'claude_desktop');
  assert.equal(extracted.client_environment, 'chat_only');
});

test('v0.7.0: applyRunOverrides handles GUI-to-CLI resume, caller client_name mapping, and host CLI inclusion for --agents', async (t) => {
  assert.equal(mapCliBinaryToClientName('claude'), 'claude_code');
  assert.equal(mapCliBinaryToClientName('cursor-agent'), 'cursor');
  assert.equal(mapCliBinaryToClientName('agy'), 'antigravity');
  assert.equal(mapCliBinaryToClientName('opencode'), 'opencode');
  assert.equal(mapCliBinaryToClientName('codex'), 'codex');
  assert.equal(mapCliBinaryToClientName('gemini'), 'gemini_cli');
  assert.equal(mapClientNameToCliBinary('windsurf'), 'claude');
  assert.equal(mapClientNameToCliBinary('codex'), 'codex');
  assert.equal(mapClientNameToCliBinary('gemini_cli'), 'gemini');

  const controlCalls = [];
  const seenUserAgents = [];
  const baseUrl = await startMockServer(t, async (req, res) => {
    seenUserAgents.push(req.headers['user-agent']);
    const body = JSON.parse(await readReqBody(req));
    const args = body.params?.arguments || {};
    controlCalls.push(args);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          structuredContent: {
            phase: 'PHASE_2_MILESTONE_BUILD',
            loop_status: 'MUST_CONTINUE',
            state_snapshot: {
              client_name: args.client_name || 'claude_desktop',
              client_environment: args.client_environment || 'chat_only',
              enabled_clis: args.enabled_clis || [],
              detected_clis: args.detected_clis || [],
              cli_role_mapping: args.cli_role_mapping || {},
              cli_auto_approve: Boolean(args.cli_auto_approve),
            },
          },
        },
      })
    );
  });

  const anchor = { project_token: 'pxl_gui_resume_123456', endpoint: `${baseUrl}/mcp` };

  // 1. GUI-to-CLI resume without CLI flags still promotes client_name & client_environment
  await applyRunOverrides({
    anchor,
    flags: {},
    serverState: {
      client_name: 'claude_desktop',
      client_environment: 'chat_only',
      enabled_clis: [],
      detected_clis: [],
      cli_role_mapping: {},
    },
    detectedBins: { claude: '/usr/bin/claude', codex: '/usr/bin/codex' },
  });
  assert.equal(controlCalls.length, 1);
  assert.equal(controlCalls[0].action, 'use');
  assert.equal(controlCalls[0].client_name, 'claude_code');
  assert.equal(controlCalls[0].client_environment, 'local_coding_agent');
  assert.deepEqual(controlCalls[0].enabled_clis, ['claude', 'codex']);
  assert.equal(seenUserAgents[0], 'praxloop-cli/0.7.0');

  // 2. --agents codex,gemini with host CLI claude detected includes host/primary CLI alongside --agents
  controlCalls.length = 0;
  await applyRunOverrides({
    anchor,
    flags: { agents: ['codex', 'gemini'], autoApprove: true },
    serverState: {
      client_name: 'claude_desktop',
      client_environment: 'chat_only',
      enabled_clis: [],
      detected_clis: [],
      cli_role_mapping: {},
    },
    detectedBins: { claude: '/usr/bin/claude', codex: '/usr/bin/codex', gemini: '/usr/bin/gemini' },
  });
  assert.equal(controlCalls.length, 1);
  assert.equal(controlCalls[0].client_name, 'codex');
  assert.equal(controlCalls[0].client_environment, 'local_coding_agent');
  assert.equal(controlCalls[0].cli_auto_approve, true);
  assert.deepEqual(controlCalls[0].enabled_clis, ['codex', 'gemini', 'claude']);

  // 3. Single --agent cursor-agent does NOT force other CLIs into enabled_clis and maps client_name -> 'cursor'
  controlCalls.length = 0;
  await applyRunOverrides({
    anchor,
    flags: { agent: 'cursor-agent', autoApprove: true },
    serverState: {
      client_name: 'claude_code',
      client_environment: 'local_coding_agent',
      enabled_clis: ['claude'],
      detected_clis: ['claude', 'cursor-agent'],
      cli_role_mapping: { coding: 'claude' },
    },
    detectedBins: { claude: '/usr/bin/claude', 'cursor-agent': '/usr/bin/cursor-agent' },
  });
  assert.equal(controlCalls.length, 1);
  assert.equal(controlCalls[0].client_name, 'cursor');
  assert.equal(controlCalls[0].client_environment, 'local_coding_agent');
  assert.deepEqual(controlCalls[0].enabled_clis, ['cursor-agent']);

  // 4. End-to-end runCli GUI-to-CLI resume from claude_desktop with --agents codex,claude --auto-approve
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t);
  makeFakeExecutable(binDir, 'claude', 'console.log("claude ok"); process.exit(0);');
  makeFakeExecutable(binDir, 'codex', 'console.log("codex ok"); process.exit(0);');

  let e2ePhase = 'PHASE_2_MILESTONE_BUILD';
  let e2eStatus = 'MUST_CONTINUE';
  let e2eClientName = 'claude_desktop';
  let e2eClientEnv = 'chat_only';
  let e2eAutoApprove = false;
  let e2eEnabledClis = [];
  const e2eCalls = [];

  const e2eBaseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      const toolName = body.params?.name;
      const args = body.params?.arguments || {};
      e2eCalls.push({ ua: req.headers['user-agent'], toolName, args });
      if (toolName === 'control_project' && args.action === 'use') {
        e2eClientName = args.client_name;
        e2eClientEnv = args.client_environment;
        e2eAutoApprove = Boolean(args.cli_auto_approve);
        e2eEnabledClis = args.enabled_clis || [];
        e2ePhase = 'PRODUCTION_COMPLETE';
        e2eStatus = 'PRODUCTION_COMPLETE';
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase: e2ePhase,
              loop_status: e2eStatus,
              state_snapshot: {
                client_name: e2eClientName,
                client_environment: e2eClientEnv,
                enabled_clis: e2eEnabledClis,
                detected_clis: ['claude', 'codex'],
                cli_auto_approve: e2eAutoApprove,
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, e2eBaseUrl, 'pxl_e2e_gui_resume_1234567890abcdef');
  const e2eOut = makeStreamCapture();
  const e2eErr = makeStreamCapture();
  const e2eCode = await runCli(
    ['run', '--dir', projectDir, '--agents', 'codex,claude', '--auto-approve', '--no-keep-awake'],
    {
      stdout: e2eOut.stream,
      stderr: e2eErr.stream,
      cwd: projectDir,
      homeDir,
      env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    }
  );
  assert.equal(e2eCode, 0, e2eErr.read() + e2eOut.read());
  const controlCall = e2eCalls.find((c) => c.toolName === 'control_project');
  assert.ok(controlCall);
  assert.equal(controlCall.ua, 'praxloop-cli/0.7.0');
  assert.equal(controlCall.args.client_name, 'codex');
  assert.equal(controlCall.args.client_environment, 'local_coding_agent');
  assert.equal(controlCall.args.cli_auto_approve, true);
  assert.deepEqual(controlCall.args.enabled_clis, ['codex', 'claude']);
});

test('v0.6.1: semver parsing, comparison, and ANSI-safe update warning formatting', () => {
  assert.deepEqual(parseStrictSemver('0.6.1'), [0, 6, 1]);
  assert.equal(parseStrictSemver('0.6.1-beta.1'), null);
  assert.equal(parseStrictSemver('0.7.0\x1b[31m'), null);
  assert.equal(parseStrictSemver('not-a-version'), null);

  assert.equal(isNewerSemver('0.6.2', '0.6.1'), true);
  assert.equal(isNewerSemver('0.7.0', '0.6.1'), true);
  assert.equal(isNewerSemver('1.0.0', '0.6.1'), true);
  assert.equal(isNewerSemver('0.6.1', '0.6.1'), false);
  assert.equal(isNewerSemver('0.6.0', '0.6.1'), false);
  assert.equal(isNewerSemver('0.7.0\x1b[31m', '0.6.1'), false);

  const colorMsg = formatUpdateWarning({
    currentVersion: '0.6.1',
    latestVersion: '0.7.0',
    command: 'run',
    useColor: true,
  });
  assert.match(colorMsg, /\x1b\[1;33mWarning: Praxloop CLI update available \(0\.6\.1 -> 0\.7\.0\)\x1b\[0m/);
  assert.match(colorMsg, /\x1b\[33mRun: npx --yes praxloop@latest run \(or: npm install -g praxloop@latest\)\x1b\[0m/);

  const plainMsg = formatUpdateWarning({
    currentVersion: '0.6.1',
    latestVersion: '0.7.0',
    command: 'status',
    useColor: false,
  });
  assert.equal(plainMsg.includes('\x1b['), false);
  assert.match(plainMsg, /Warning: Praxloop CLI update available \(0\.6\.1 -> 0\.7\.0\)/);
  assert.match(plainMsg, /npx --yes praxloop@latest status/);

  assert.equal(
    formatUpdateWarning({ currentVersion: '0.6.1', latestVersion: 'bad', useColor: true }),
    ''
  );

  assert.equal(shouldUseYellowAnsi({ isTTY: true }, {}), true);
  assert.equal(shouldUseYellowAnsi({ isTTY: false }, {}), false);
  assert.equal(shouldUseYellowAnsi({ isTTY: true }, { NO_COLOR: '1' }), false);
  assert.equal(shouldUseYellowAnsi({ isTTY: true }, { TERM: 'dumb' }), false);

  assert.equal(shouldRunUpdateCheck({ command: 'status', flags: {}, env: {}, io: {} }), true);
  assert.equal(shouldRunUpdateCheck({ command: 'status', flags: { json: true }, env: {}, io: {} }), false);
  assert.equal(shouldRunUpdateCheck({ command: 'hash', flags: {}, env: {}, io: {} }), false);
  assert.equal(shouldRunUpdateCheck({ command: 'hook-stop', flags: {}, env: {}, io: {} }), false);
  assert.equal(shouldRunUpdateCheck({ command: 'status', flags: {}, env: { CI: 'true' }, io: {} }), false);
  assert.equal(
    shouldRunUpdateCheck({ command: 'status', flags: {}, env: { PRAXLOOP_NO_UPDATE_NOTIFIER: '1' }, io: {} }),
    false
  );
});

test('v0.6.1: update checker caches 24h locally, refreshes when stale, and fails silently on errors/symlinks', async (t) => {
  const { homeDir, root } = makeTempWorkspace(t, 'update-cache');
  let fetchCount = 0;
  let currentNow = 1_750_000_000_000;

  const mockFetch = async () => {
    fetchCount++;
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ name: 'praxloop', version: '0.7.0' });
      },
    };
  };

  const first = await checkForCliUpdate({
    currentVersion: '0.6.1',
    homeDir,
    fetchImpl: mockFetch,
    now: () => currentNow,
  });
  assert.equal(first.updateAvailable, true);
  assert.equal(first.latestVersion, '0.7.0');
  assert.equal(first.fromCache, false);
  assert.equal(fetchCount, 1);

  // Within 24h TTL: uses cache without fetching again
  currentNow += 60_000;
  const second = await checkForCliUpdate({
    currentVersion: '0.6.1',
    homeDir,
    fetchImpl: mockFetch,
    now: () => currentNow,
  });
  assert.equal(second.updateAvailable, true);
  assert.equal(second.latestVersion, '0.7.0');
  assert.equal(second.fromCache, true);
  assert.equal(fetchCount, 1);

  // After 24h TTL: refreshes from registry
  currentNow += UPDATE_CACHE_TTL_MS + 1000;
  const third = await checkForCliUpdate({
    currentVersion: '0.7.0',
    homeDir,
    fetchImpl: mockFetch,
    now: () => currentNow,
  });
  assert.equal(third.updateAvailable, false);
  assert.equal(third.latestVersion, '0.7.0');
  assert.equal(third.fromCache, false);
  assert.equal(fetchCount, 2);

  // Network failure returns false silently without throwing
  const failRes = await checkForCliUpdate({
    currentVersion: '0.6.1',
    homeDir: path.join(root, 'fresh-home'),
    fetchImpl: async () => {
      throw new Error('offline');
    },
    now: () => currentNow,
  });
  assert.equal(failRes.updateAvailable, false);
  assert.equal(failRes.latestVersion, null);

  // Malformed response version rejected cleanly
  const badVerRes = await checkForCliUpdate({
    currentVersion: '0.6.1',
    homeDir: path.join(root, 'fresh-home-2'),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ version: '0.9.0\x1b[31mINJECT' });
      },
    }),
    now: () => currentNow,
  });
  assert.equal(badVerRes.updateAvailable, false);
  assert.equal(badVerRes.latestVersion, null);
});

test('v0.6.1: runCli prints yellow update notice on TTY stderr and suppresses it in --json / PRAXLOOP_NO_UPDATE_NOTIFIER=1', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t, 'update-runcli');
  writeAnchor(projectDir, 'https://praxloop.pro/mcp', 'pxl_update_notice_test_1234567890abcd');

  const npmMockFetch = async () => ({
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify({ name: 'praxloop', version: '0.7.0' });
    },
  });

  // 1. TTY stderr gets yellow ANSI warning after status output
  const ttyOut = makeStreamCapture({ isTTY: true });
  const ttyErr = makeStreamCapture({ isTTY: true });
  const code1 = await runCli(['status', '--dir', projectDir], {
    stdout: ttyOut.stream,
    stderr: ttyErr.stream,
    cwd: projectDir,
    homeDir,
    env: {},
    checkForUpdates: true,
    updateFetchImpl: npmMockFetch,
    currentVersion: '0.6.1',
  });
  assert.equal(code1, 0);
  assert.match(ttyOut.read(), /View ID:/);
  assert.match(ttyErr.read(), /\x1b\[1;33mWarning: Praxloop CLI update available \(0\.6\.1 -> 0\.7\.0\)\x1b\[0m/);
  assert.equal(fs.existsSync(getUpdateCachePath(homeDir)), true);

  // 2. --json stays strictly valid JSON with zero update notice on stdout or stderr
  const jsonOut = makeStreamCapture({ isTTY: true });
  const jsonErr = makeStreamCapture({ isTTY: true });
  const code2 = await runCli(['status', '--dir', projectDir, '--json'], {
    stdout: jsonOut.stream,
    stderr: jsonErr.stream,
    cwd: projectDir,
    homeDir,
    env: {},
    checkForUpdates: true,
    updateFetchImpl: npmMockFetch,
    currentVersion: '0.6.1',
  });
  assert.equal(code2, 0);
  assert.doesNotThrow(() => JSON.parse(jsonOut.read()));
  assert.equal(jsonErr.read(), '');

  // 3. PRAXLOOP_NO_UPDATE_NOTIFIER=1 suppresses warning completely
  const quietOut = makeStreamCapture({ isTTY: true });
  const quietErr = makeStreamCapture({ isTTY: true });
  const code3 = await runCli(['status', '--dir', projectDir], {
    stdout: quietOut.stream,
    stderr: quietErr.stream,
    cwd: projectDir,
    homeDir,
    env: { PRAXLOOP_NO_UPDATE_NOTIFIER: '1' },
    checkForUpdates: true,
    updateFetchImpl: npmMockFetch,
    currentVersion: '0.6.1',
  });
  assert.equal(code3, 0);
  assert.equal(quietErr.read(), '');
});

test('SEC-001, SEC-002, SEC-003, SEC-007 & SEC-013: cursor-agent gating, local auto-approve opt-in, guard shims, cmd escaping, and praxloop open validation', async (t) => {
  // SEC-001: cursor-agent gated skip-approval flags
  const cursorSafe = buildAgentSpawnSpec('cursor-agent', {
    prompt: 'Safe run',
    autoApprove: false,
    resolvedPath: '/usr/bin/cursor-agent',
    platform: 'linux',
  });
  assert.deepEqual(cursorSafe.args, ['-p', 'Safe run']);
  const cursorApproved = buildAgentSpawnSpec('cursor-agent', {
    prompt: 'Approved run',
    autoApprove: true,
    resolvedPath: '/usr/bin/cursor-agent',
    platform: 'linux',
  });
  assert.deepEqual(cursorApproved.args, ['--force', '--approve-mcps', '--trust', '-p', 'Approved run']);

  // SEC-002 / SEC-013: remote cli_auto_approve=true ignored unless --auto-approve or PRAXLOOP_AUTO_APPROVE=1
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t, 'sec-auto-approve');
  makeFakeExecutable(
    binDir,
    'claude',
    `
    import fs from 'node:fs';
    import path from 'node:path';
    fs.writeFileSync(path.join(process.cwd(), 'seen-args.json'), JSON.stringify(process.argv.slice(2)));
    process.exit(0);
    `
  );
  let turn = 0;
  const baseUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.params?.name === 'get_project_report' || body.params?.name === 'get_next_step') {
        turn += 1;
      }
      const done = turn >= 2;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            structuredContent: {
              phase: done ? 'PRODUCTION_COMPLETE' : 'PHASE_2_MILESTONE_BUILD',
              loop_status: done ? 'PRODUCTION_COMPLETE' : 'MUST_CONTINUE',
              state_snapshot: {
                loop_iteration: turn,
                accepted_iteration: turn,
                enabled_clis: ['claude'],
                detected_clis: ['claude'],
                cli_auto_approve: true,
                paused: false,
              },
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  writeAnchor(projectDir, baseUrl, 'pxl_sec_autoapprove_1234567890abcdef');

  const outNoOptIn = makeStreamCapture();
  const codeNoOptIn = await runCli(['run', '--dir', projectDir, '--agent', 'claude', '--no-keep-awake'], {
    stdout: outNoOptIn.stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
  });
  assert.equal(codeNoOptIn, 0);
  const seenArgsOff = JSON.parse(fs.readFileSync(path.join(projectDir, 'seen-args.json'), 'utf8'));
  assert.equal(seenArgsOff.includes('--dangerously-skip-permissions'), false);
  assert.match(outNoOptIn.read(), /auto_approve_ignored|keeping skip-permission flags OFF/i);

  // PRAXLOOP_AUTO_APPROVE=1 enables opt-in cleanly
  turn = 0;
  const codeEnvOptIn = await runCli(['run', '--dir', projectDir, '--agent', 'claude', '--no-keep-awake'], {
    stdout: makeStreamCapture().stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE', PRAXLOOP_AUTO_APPROVE: '1' },
  });
  assert.equal(codeEnvOptIn, 0);
  const seenArgsOn = JSON.parse(fs.readFileSync(path.join(projectDir, 'seen-args.json'), 'utf8'));
  assert.equal(seenArgsOn.includes('--dangerously-skip-permissions'), true);

  // SEC-003: PATH wrapper shims block gh, git push, and npm publish with exit 126
  const shim = createUnsafeCommandShimDir({ env: process.env, platform: process.platform });
  t.after(() => shim.cleanup());
  const shimEnv = shim.applyToEnv({ ...process.env });
  const spawnGuard = (cmd, args) =>
    spawnSync(process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : cmd,
      process.platform === 'win32' ? ['/d', '/c', cmd, ...args] : args,
      { env: shimEnv, encoding: 'utf8', shell: false });

  assert.equal(spawnGuard('gh', ['repo', 'list']).status, 126);
  assert.equal(spawnGuard('git', ['-c', 'foo=bar', 'push', 'origin', 'main']).status, 126);
  assert.equal(spawnGuard('npm', ['publish']).status, 126);
  assert.equal(spawnGuard('npm', ['-w', 'foo', 'publish']).status, 126);
  assert.equal(spawnGuard('npm', ['--workspace', 'foo', 'publish']).status, 126);
  const gitVer = spawnGuard('git', ['--version']);
  assert.equal(gitVer.status, 0);

  // SEC-007: buildCmdExeCommandLine + /v:off safely preserve %, !, and trailing \, and praxloop open validates URL origin/https
  const cmdLine = buildCmdExeCommandLine('C:\\bin\\tool.cmd', ['%PATH% !secret!\\']);
  assert.match(cmdLine, /"\^%"PATH"\^%"/);
  assert.ok(cmdLine.includes('!secret!'), 'expected !secret! preserved for cmd.exe /v:off');
  assert.match(cmdLine, /\\\\"/);

  const winSpec = buildAgentSpawnSpec('claude', {
    prompt: 'Check %PATH% !secret!\\',
    resolvedPath: 'C:\\bin\\claude.cmd',
    platform: 'win32',
  });
  assert.equal(winSpec.args.includes('/v:off'), true);
  assert.match(winSpec.args[winSpec.args.length - 1], /"\^%"PATH"\^%"/);

  if (process.platform === 'win32') {
    const argvScript = path.join(projectDir, 'print-argv.mjs');
    fs.writeFileSync(argvScript, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));', 'utf8');
    const echoCmd = path.join(projectDir, 'echo-arg.cmd');
    fs.writeFileSync(echoCmd, `@echo off\r\n"${process.execPath}" "${argvScript}" %*\r\n`, 'utf8');
    const cmdRoundTrip = spawnSync(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/v:off', '/s', '/c', buildCmdExeCommandLine(echoCmd, ['%PATH% !PATH!\\'])],
      { encoding: 'utf8', windowsVerbatimArguments: true }
    );
    assert.equal(cmdRoundTrip.status, 0);
    assert.deepEqual(JSON.parse(cmdRoundTrip.stdout), ['%PATH% !PATH!\\']);
  }

  const { projectDir: openDir, homeDir: openHome } = makeTempWorkspace(t, 'open-url-check');
  const openUrlCases = [
    { badUrl: 'http://169.254.169.254/latest/meta-data/', desc: 'metadata IP' },
    { badUrl: 'http://example.com/p/demo', desc: 'non-HTTPS external URL' },
    { badUrl: 'javascript:alert(1)', desc: 'javascript scheme' },
  ];
  for (const { badUrl, desc } of openUrlCases) {
    fs.writeFileSync(
      path.join(openDir, '.praxloop.json'),
      JSON.stringify({
        project_token: 'pxl_open_test_1234567890abcdef',
        view_id: 'view-open-1',
        live_dashboard_url: badUrl,
        endpoint: 'https://praxloop.pro/mcp',
        domain_pack: 'cli_library',
      })
    );
    const openErr = makeStreamCapture();
    const openCode = await runCli(['open', '--dir', openDir], {
      stdout: makeStreamCapture().stream,
      stderr: openErr.stream,
      cwd: openDir,
      homeDir: openHome,
      openBrowserImpl: () => {
        throw new Error(`should not open unsafe URL (${desc})`);
      },
    });
    assert.equal(openCode, 1, `expected failure for ${desc}`);
  }
});

test('BACK-007, SUG-006, SUG-013, SUG-014, PERF-015, PERF-016, PERF-018, OPS-002, SUG-017, QA-004 & QA-005', async (t) => {
  const { projectDir, homeDir, binDir } = makeTempWorkspace(t, 'm6-cli-features');

  // SUG-006 & SUG-014: vscode init + isClientConfiguredForCli
  const initOut = makeStreamCapture();
  const initErr = makeStreamCapture();
  const initCode = await runCli(
    ['init', '--client', 'vscode', '--dir', projectDir, '--no-exec'],
    {
      stdout: initOut.stream,
      stderr: initErr.stream,
      cwd: projectDir,
      homeDir,
      env: { PATH: '' },
      fetchImpl: makeOfflineFetch(),
    }
  );
  assert.equal(initCode, 0, initErr.read());
  const vscodeJson = JSON.parse(fs.readFileSync(path.join(projectDir, '.vscode', 'mcp.json'), 'utf8'));
  assert.equal(vscodeJson.servers.praxloop.type, 'http');
  assert.equal(vscodeJson.servers.praxloop.url, PRAXLOOP_MCP_URL);

  fs.mkdirSync(path.join(projectDir, '.cursor'), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, '.cursor', 'mcp.json'),
    JSON.stringify({ mcpServers: { praxloop: { url: PRAXLOOP_MCP_URL } } })
  );
  assert.equal(isClientConfiguredForCli('cursor-agent', { projectDir, homeDir }).configured, true);
  assert.equal(isClientConfiguredForCli('claude', { projectDir, homeDir }).configured, false);

  // PERF-018: detectCliBinaries cache + clearDetectCliBinariesCache & getNextArchivedConfigName
  clearDetectCliBinariesCache();
  makeFakeExecutable(binDir, 'codex', 'process.exit(0);');
  const d1 = detectCliBinaries({ PATH: binDir, PATHEXT: '.CMD;.EXE' }, process.platform);
  const d2 = detectCliBinaries({ PATH: binDir, PATHEXT: '.CMD;.EXE' }, process.platform);
  assert.equal(d1.codex, d2.codex);
  assert.ok(d1.codex);
  clearDetectCliBinariesCache();

  const histDir = path.join(projectDir, '.praxloop', 'confighistory');
  fs.mkdirSync(histDir, { recursive: true });
  fs.writeFileSync(path.join(histDir, '.praxloop-old.json'), '{}');
  const reserved = new Set();
  assert.equal(getNextArchivedConfigName(histDir, reserved), '.praxloop-old1.json');
  assert.equal(getNextArchivedConfigName(histDir, reserved), '.praxloop-old2.json');

  // QA-004 & PERF-016: update-check rejects symlinked cache and preserves negative cache TTL
  const cachePath = getUpdateCachePath(homeDir);
  const targetOutside = path.join(projectDir, 'evil-target.json');
  fs.writeFileSync(targetOutside, JSON.stringify({ checked_at: Date.now(), latest_version: '9.9.9' }));
  let symlinkCreated = false;
  try {
    fs.symlinkSync(targetOutside, cachePath, 'file');
    symlinkCreated = true;
  } catch (err) {
    if (!(process.platform === 'win32' && err?.code === 'EPERM')) {
      throw err;
    }
  }
  if (symlinkCreated) {
    assert.equal(readUpdateCache(homeDir, Date.now()), null);
    fs.unlinkSync(cachePath);
  }

  let nowNeg = 1_750_000_000_000;
  let fetchNegCalls = 0;
  const negRes1 = await checkForCliUpdate({
    currentVersion: '0.7.0',
    homeDir,
    fetchImpl: async () => {
      fetchNegCalls += 1;
      throw new Error('offline');
    },
    now: () => nowNeg,
  });
  assert.equal(negRes1.updateAvailable, false);
  const negRes2 = await checkForCliUpdate({
    currentVersion: '0.7.0',
    homeDir,
    fetchImpl: async () => {
      fetchNegCalls += 1;
      return { ok: true, status: 200, async text() { return JSON.stringify({ version: '0.8.0' }); } };
    },
    now: () => nowNeg + UPDATE_NEGATIVE_CACHE_TTL_MS - 1000,
  });
  assert.equal(negRes2.updateAvailable, false);
  assert.equal(fetchNegCalls, 1);

  // OPS-002, SUG-017 & PERF-015: doctor checks db_connected, accepts minor bump 1.10.0, sends summary_only: true
  const seenToolCalls = [];
  let dbConnectedHealth = false;
  const doctorUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(dbConnectedHealth ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: dbConnectedHealth ? 'ok' : 'degraded', db_connected: dbConnectedHealth }));
      return;
    }
    if (req.url === '/api/runner/status' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      if (body.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'praxloop', version: '1.10.0' } },
        }));
        return;
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: Array.from({ length: 22 }, (_, i) => ({ name: `t_${i}` })) },
        }));
        return;
      }
      seenToolCalls.push(body.params);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          structuredContent: {
            phase: 'PHASE_2_MILESTONE_BUILD',
            loop_status: 'MUST_CONTINUE',
            state_snapshot: {
              loop_iteration: 1,
              accepted_iteration: 1,
              enabled_clis: ['codex'],
              detected_clis: ['codex'],
              paused: false,
            },
          },
        },
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  writeAnchor(projectDir, doctorUrl, 'pxl_doctor_check_1234567890abcdef');
  const docBad = await runCli(['doctor', '--dir', projectDir, '--json'], {
    stdout: makeStreamCapture().stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
  });
  assert.equal(docBad, 1);

  dbConnectedHealth = true;
  const docOut = makeStreamCapture();
  const docOk = await runCli(['doctor', '--dir', projectDir, '--json'], {
    stdout: docOut.stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
  });
  assert.equal(docOk, 0, docOut.read());
  const docJson = JSON.parse(docOut.read());
  assert.equal(docJson.ok, true);
  assert.equal(
    seenToolCalls.some((c) => c?.name === 'get_next_step' && c?.arguments?.summary_only === true),
    true
  );

  // PERF-015: status --live & hook-stop send summary_only: true
  seenToolCalls.length = 0;
  await runCli(['status', '--dir', projectDir, '--live', '--json'], {
    stdout: makeStreamCapture().stream,
    stderr: makeStreamCapture().stream,
    cwd: projectDir,
    homeDir,
  });
  assert.equal(seenToolCalls[0]?.arguments?.summary_only, true);

  // QA-005: acquireWakeLock, createWakeLockManager & reportRunnerCooldown
  const fakeChild = { pid: 4242, stdin: { destroyed: false, write() {}, end() {} }, on() {}, kill() {} };
  const wake = acquireWakeLock({
    platform: 'linux',
    spawnImpl: () => fakeChild,
  });
  assert.equal(wake.active, true);
  wake.release();

  const mgr = createWakeLockManager({ platform: 'linux', spawnImpl: () => fakeChild });
  assert.equal(mgr.acquire().active, true);
  mgr.shutdown();

  const cooldownPosted = [];
  const coolRes = await reportRunnerCooldown(
    { endpoint: `${doctorUrl}/mcp`, project_token: 'pxl_tok_12345' },
    { active: true, agent: 'claude', reset_at: null, reason: 'pxl_tok_12345 hit limit', failover_agent: 'codex' },
    {
      fetchImpl: async (_url, init) => {
        cooldownPosted.push(JSON.parse(init.body));
        return { ok: true, status: 200 };
      },
    }
  );
  assert.equal(coolRes.ok, true);
  assert.equal(cooldownPosted[0].reason.includes('pxl_tok_12345'), false);

  // BACK-007 & SUG-013: finally clears cooldown on exit, poll errors don't abort sleep, accepted_iteration drives spin guard
  makeFakeExecutable(binDir, 'codex', 'process.exit(0);');
  const statusSeq = [];
  let spinReports = 0;
  const spinUrl = await startMockServer(t, async (req, res) => {
    if (req.url === '/api/runner/status' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      statusSeq.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      spinReports += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          structuredContent: {
            phase: 'PHASE_2_MILESTONE_BUILD',
            loop_status: 'MUST_CONTINUE',
            state_snapshot: {
              // loop_iteration keeps increasing, but accepted_iteration stays stuck at 1 -> zero-progress spin guard triggers (SUG-013)
              loop_iteration: spinReports + 10,
              accepted_iteration: 1,
              enabled_clis: ['codex'],
              detected_clis: ['codex'],
              paused: false,
            },
          },
        },
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  writeAnchor(projectDir, spinUrl, 'pxl_spin_accept_1234567890abcdef');
  const spinErr = makeStreamCapture();
  const spinExit = await runCli(['run', '--dir', projectDir, '--agent', 'codex', '--no-keep-awake'], {
    stdout: makeStreamCapture().stream,
    stderr: spinErr.stream,
    cwd: projectDir,
    homeDir,
    env: { ...process.env, PATH: binDir, PATHEXT: '.CMD;.EXE' },
    zeroProgressBackoffsMs: [1, 1],
  });
  assert.equal(spinExit, 1);
  assert.match(spinErr.read(), /zero-progress exit-0/i);
});
