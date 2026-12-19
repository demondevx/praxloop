import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/commands.mjs';
import {
  CLAUDE_CODE_ADD_CMD,
  cleanPraxloopConfigs,
  maskProjectToken,
  mergeCodexTomlConfig,
  mergeJsonMcpConfig,
  PRAXLOOP_MCP_URL,
} from '../src/config.mjs';
import { evaluateStopHookEnvelope, runStopHook } from '../src/hook.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '../bin/praxloop.mjs');

function makeStreamCapture() {
  let buf = '';
  return {
    stream: {
      isTTY: false,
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
  assert.equal(ver, '0.2.0');

  const help = execFileSync(process.execPath, [BIN_PATH, 'help'], { encoding: 'utf8' });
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
  assert.match(fs.readFileSync(refsReadmePath, 'utf8'), /up to 10/i);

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
  let mcpVersion = '1.4.0';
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
  assert.equal(remoteMcp.extra.version, '1.4.0');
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
  } catch {
    // Windows unprivileged environments may disallow file symlinks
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
