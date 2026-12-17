import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import {
  appendGitignoreEntries,
  applyClientConfigTarget,
  CLAUDE_CODE_ADD_CMD,
  detectCliBinaries,
  detectInstalledClientTargets,
  getClientConfigTarget,
  maskProjectToken,
  PRAXLOOP_HEALTH_URL,
  readPraxloopAnchor,
  SUPPORTED_CLI_BINARIES,
  SUPPORTED_CLIENT_TARGETS,
} from './config.mjs';

export function getPackageVersion() {
  const pkgPath = new URL('../package.json', import.meta.url);
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return pkg.version || '0.1.0';
}

export function renderHelpText() {
  return [
    'praxloop - CLI helper for Praxloop MCP setup and project tracking',
    '',
    'Usage:',
    '  praxloop init [options]     Configure Praxloop MCP in supported coding clients',
    '  praxloop open [--dir path]  Open live_dashboard_url from .praxloop.json',
    '  praxloop status [--dir p]   Show project tracking status (masks project_token)',
    '  praxloop check              Check local CLIs and https://praxloop.pro/healthz',
    '  praxloop help               Show this help message',
    '  praxloop --version          Show CLI version',
    '',
    'Init options:',
    '  --client <list>             Comma-separated targets: claude-code,claude-desktop,cursor,antigravity,codex,gemini',
    '  --dir <path>                Target project directory (default: current directory)',
    '  --global                    Configure Cursor globally (~/.cursor/mcp.json)',
    '  --yes, -y                   Skip interactive prompt and configure detected targets (or cursor if none)',
    '  --no-exec                   Print claude mcp add command without executing it',
    '',
    'Open options:',
    '  --no-open                   Print live_dashboard_url without launching browser',
    '',
  ].join('\n');
}

export function parseCliArgs(argv) {
  const positionals = [];
  const flags = {
    clients: [],
    dir: null,
    global: false,
    yes: false,
    noExec: false,
    noOpen: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg === '--version' || arg === '-v') {
      flags.version = true;
    } else if (arg === '--global') {
      flags.global = true;
    } else if (arg === '--yes' || arg === '-y') {
      flags.yes = true;
    } else if (arg === '--no-exec') {
      flags.noExec = true;
    } else if (arg === '--no-open') {
      flags.noOpen = true;
    } else if (arg === '--dir') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --dir');
      flags.dir = val;
    } else if (arg.startsWith('--dir=')) {
      flags.dir = arg.slice('--dir='.length);
    } else if (arg === '--client' || arg === '--clients') {
      const val = argv[++i];
      if (!val) throw new Error(`Missing value for ${arg}`);
      flags.clients.push(
        ...val
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      );
    } else if (arg.startsWith('--client=')) {
      flags.clients.push(
        ...arg
          .slice('--client='.length)
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      );
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  return { command: positionals[0] || '', rest: positionals.slice(1), flags };
}

function defaultExecCommand(command, args, opts = {}) {
  const res = spawnSync(command, args, {
    cwd: opts.cwd,
    env: opts.env,
    encoding: 'utf8',
    shell: false,
  });
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: res.stdout || '',
    stderr: res.stderr || (res.error ? res.error.message : ''),
  };
}

function defaultOpenBrowser(url, platform = process.platform) {
  let cmd;
  let args;
  if (platform === 'win32') {
    cmd = 'rundll32.exe';
    args = ['url.dll,FileProtocolHandler', url];
  } else if (platform === 'darwin') {
    cmd = 'open';
    args = [url];
  } else {
    cmd = 'xdg-open';
    args = [url];
  }
  const res = spawnSync(cmd, args, {
    stdio: 'ignore',
    detached: true,
  });
  return !res.error && (res.status === 0 || res.status === null);
}

async function promptClientSelection({ detected, stdin, stdout }) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    stdout.write('Select clients to configure with Praxloop (https://praxloop.pro/mcp):\n');
    SUPPORTED_CLIENT_TARGETS.forEach((id, idx) => {
      const marker = detected.includes(id) ? ' [detected]' : '';
      stdout.write(`  ${idx + 1}. ${id}${marker}\n`);
    });
    const defaultHint = detected.length > 0 ? detected.join(',') : 'cursor';
    const answer = (
      await rl.question(`Enter numbers or names (comma-separated, default: ${defaultHint}): `)
    ).trim();

    if (!answer) {
      return detected.length > 0 ? detected : ['cursor'];
    }
    if (answer.toLowerCase() === 'all') {
      return [...SUPPORTED_CLIENT_TARGETS];
    }

    const selected = [];
    for (const part of answer.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
      const num = Number.parseInt(part, 10);
      if (String(num) === part && num >= 1 && num <= SUPPORTED_CLIENT_TARGETS.length) {
        selected.push(SUPPORTED_CLIENT_TARGETS[num - 1]);
      } else if (SUPPORTED_CLIENT_TARGETS.includes(part)) {
        selected.push(part);
      } else {
        throw new Error(`Unknown client selection "${part}".`);
      }
    }
    return [...new Set(selected)];
  } finally {
    rl.close();
  }
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const stdin = io.stdin || process.stdin;
  const env = io.env || process.env;
  const cwd = io.cwd || process.cwd();
  const homeDir = io.homeDir || os.homedir();
  const platform = io.platform || process.platform;
  const fetchImpl = io.fetchImpl || globalThis.fetch;
  const execImpl = io.execImpl || defaultExecCommand;
  const openBrowserImpl = io.openBrowserImpl || ((url) => defaultOpenBrowser(url, platform));

  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n\n`);
    stderr.write(renderHelpText());
    return 1;
  }

  const { command, flags } = parsed;

  if (flags.version) {
    stdout.write(`${getPackageVersion()}\n`);
    return 0;
  }

  if (flags.help || !command || command === 'help') {
    stdout.write(renderHelpText());
    return 0;
  }

  const projectDir = path.resolve(cwd, flags.dir || '.');

  if (command === 'init') {
    try {
      for (const c of flags.clients) {
        if (!SUPPORTED_CLIENT_TARGETS.includes(c)) {
          stderr.write(
            `Error: Unknown client "${c}". Supported: ${SUPPORTED_CLIENT_TARGETS.join(', ')}\n`
          );
          return 1;
        }
      }

      const detected = detectInstalledClientTargets({ projectDir, homeDir, platform, env });
      let selectedClients = [...new Set(flags.clients)];

      if (selectedClients.length === 0) {
        const isInteractive = Boolean(io.interactive ?? (stdin.isTTY && stdout.isTTY));
        if (flags.yes || !isInteractive) {
          selectedClients = detected.length > 0 ? detected : ['cursor'];
        } else {
          selectedClients = await promptClientSelection({ detected, stdin, stdout });
        }
      }

      const cliBins = detectCliBinaries(env, platform);

      for (const clientId of selectedClients) {
        const target = getClientConfigTarget(clientId, {
          projectDir,
          homeDir,
          platform,
          env,
          globalCursor: flags.global,
        });

        if (target.kind === 'command') {
          if (flags.noExec || !cliBins.claude) {
            stdout.write(`[${target.label}] Run:\n  ${CLAUDE_CODE_ADD_CMD}\n`);
          } else {
            const res = execImpl(target.command, target.args, { cwd: projectDir, env });
            if (res.status === 0) {
              stdout.write(`[${target.label}] Configured via: ${CLAUDE_CODE_ADD_CMD}\n`);
            } else {
              stderr.write(
                `[${target.label}] Command failed (exit ${res.status}). Run manually:\n  ${CLAUDE_CODE_ADD_CMD}\n`
              );
              if (res.stderr) stderr.write(`${res.stderr.trim()}\n`);
            }
          }
          continue;
        }

        const result = applyClientConfigTarget(target);
        const backupNote = result.backupPath ? ` (backup: ${result.backupPath})` : '';
        stdout.write(`[${target.label}] Updated ${result.configPath}${backupNote}\n`);
      }

      const gitignoreRes = appendGitignoreEntries(projectDir);
      if (gitignoreRes.changed) {
        stdout.write(
          `[gitignore] Added ${gitignoreRes.added.join(', ')} to ${gitignoreRes.path}\n`
        );
      } else {
        stdout.write(`[gitignore] ${gitignoreRes.path} already includes Praxloop entries\n`);
      }

      stdout.write('\nNext step: Run praxloop_build in your client to start a tracked build.\n');
      return 0;
    } catch (err) {
      stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  if (command === 'open') {
    const read = readPraxloopAnchor(projectDir);
    if (!read.ok) {
      stderr.write(`Error: ${read.error}\n`);
      return 1;
    }
    const rawUrl = read.anchor.live_dashboard_url;
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      stderr.write(`Error: live_dashboard_url is missing in ${read.anchorPath}\n`);
      return 1;
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl.trim());
    } catch {
      stderr.write(`Error: Invalid live_dashboard_url in ${read.anchorPath}\n`);
      return 1;
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      stderr.write(`Error: Unsupported URL protocol "${parsedUrl.protocol}"\n`);
      return 1;
    }
    const safeUrl = parsedUrl.toString();
    stdout.write(`Live tracker: ${safeUrl}\n`);
    if (!flags.noOpen) {
      const opened = openBrowserImpl(safeUrl);
      if (!opened) {
        stdout.write('Open the URL above in your browser to view live progress.\n');
      }
    }
    return 0;
  }

  if (command === 'status') {
    const read = readPraxloopAnchor(projectDir);
    if (!read.ok) {
      stderr.write(`Error: ${read.error}\n`);
      return 1;
    }
    const a = read.anchor;
    stdout.write(`Anchor file:    ${read.anchorPath}\n`);
    stdout.write(`View ID:        ${typeof a.view_id === 'string' && a.view_id ? a.view_id : '(not set)'}\n`);
    stdout.write(`Project Type:   ${typeof a.domain_pack === 'string' && a.domain_pack ? a.domain_pack : '(not set)'}\n`);
    stdout.write(`Endpoint:       ${typeof a.endpoint === 'string' && a.endpoint ? a.endpoint : '(not set)'}\n`);
    stdout.write(
      `Tracker URL:    ${typeof a.live_dashboard_url === 'string' && a.live_dashboard_url ? a.live_dashboard_url : '(not set)'}\n`
    );
    stdout.write(`Project Token:  ${maskProjectToken(a.project_token)}\n`);
    return 0;
  }

  if (command === 'check') {
    const bins = detectCliBinaries(env, platform);
    stdout.write('Local CLI Detection:\n');
    for (const bin of SUPPORTED_CLI_BINARIES) {
      stdout.write(`  ${bin.padEnd(14)} ${bins[bin] ? `installed (${bins[bin]})` : 'missing'}\n`);
    }

    stdout.write('\nServer Health Check:\n');
    let serverOk = false;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetchImpl(PRAXLOOP_HEALTH_URL, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        const text = await res.text();
        let summary = `HTTP ${res.status}`;
        try {
          const json = JSON.parse(text);
          if (json && typeof json === 'object') {
            summary = `HTTP ${res.status} (status=${json.status || 'unknown'})`;
          }
        } catch {
          // Non-JSON response
        }
        stdout.write(`  ${PRAXLOOP_HEALTH_URL}: ${summary}\n`);
        serverOk = res.ok;
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      stderr.write(
        `  ${PRAXLOOP_HEALTH_URL}: unreachable (${err instanceof Error ? err.message : String(err)})\n`
      );
    }
    return serverOk ? 0 : 1;
  }

  stderr.write(`Unknown command "${command}".\n\n`);
  stderr.write(renderHelpText());
  return 1;
}
