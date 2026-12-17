import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/commands.mjs';
import {
  CLAUDE_CODE_ADD_CMD,
  maskProjectToken,
  mergeCodexTomlConfig,
  mergeJsonMcpConfig,
  PRAXLOOP_MCP_URL,
} from '../src/config.mjs';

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

function makeTempWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'praxloop-cli-test-'));
  const projectDir = path.join(root, 'project');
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

test('--version and help output via CLI entrypoint', () => {
  const ver = execFileSync(process.execPath, [BIN_PATH, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(ver, '0.1.0');

  const help = execFileSync(process.execPath, [BIN_PATH, 'help'], { encoding: 'utf8' });
  assert.match(help, /praxloop init/);
  assert.match(help, /praxloop open/);
  assert.match(help, /praxloop status/);
  assert.match(help, /praxloop check/);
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

test('init creates .bak backups, preserves existing MCP servers, updates TOML/JSON, and appends .gitignore idempotently', async (t) => {
  const { projectDir, homeDir } = makeTempWorkspace(t);

  // Seed existing Cursor, Antigravity, Claude Desktop, Codex, Gemini configs, plus .gitignore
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

  // Verify .bak backups match original contents
  assert.equal(fs.readFileSync(`${cursorPath}.bak`, 'utf8'), originalCursor);
  assert.equal(fs.existsSync(`${agyPath}.bak`), true);
  assert.equal(fs.existsSync(`${codexPath}.bak`), true);
  assert.equal(fs.existsSync(`${geminiPath}.bak`), true);
  assert.equal(fs.existsSync(`${desktopPath}.bak`), true);

  // Verify merged configs keep existing servers and add praxloop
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

  // Verify .gitignore appended without duplicating .praxloop.json
  const gitignoreLines = fs
    .readFileSync(path.join(projectDir, '.gitignore'), 'utf8')
    .trim()
    .split(/\r?\n/);
  assert.deepEqual(gitignoreLines, [
    'node_modules/',
    '.praxloop.json',
    '.praxloop-old.json',
    '.praxloop/',
  ]);

  // Re-running init does not duplicate .gitignore lines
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
