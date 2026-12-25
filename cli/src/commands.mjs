import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import {
  appendGitignoreEntries,
  applyClientConfigTarget,
  callMcpJsonRpc,
  CLAUDE_CODE_ADD_CMD,
  cleanPraxloopConfigs,
  CLI_VERSION,
  detectCliBinaries,
  detectInstalledClientTargets,
  ensureReferencesDir,
  extractLoopEnvelopeFromMcpResult,
  getClientConfigTarget,
  inspectPraxloopConfigHygiene,
  maskProjectToken,
  PRAXLOOP_HEALTH_URL,
  PRAXLOOP_MCP_URL,
  readPraxloopAnchor,
  redactSecrets,
  REFERENCE_VIDEO_EXTENSIONS,
  SUPPORTED_CLI_BINARIES,
  SUPPORTED_CLIENT_TARGETS,
  validateEndpointUrl,
  validatePraxloopAnchor,
} from './config.mjs';
import {
  checkForCliUpdate,
  checkForCliUpdateFromCache,
  DEFAULT_UPDATE_TIMEOUT_MS,
  formatUpdateWarning,
  parseStrictSemver,
  shouldRunUpdateCheck,
  shouldUseYellowAnsi,
  spawnBackgroundUpdateCheck,
} from './update-check.mjs';

export const MAX_LOCAL_EVIDENCE_BYTES = 25_000_000;
export const MAX_VIDEO_EVIDENCE_BYTES = 250_000_000;
export const MAX_HASH_FILES = 64;
export const MAX_HASH_TOTAL_BYTES = 1_000_000_000;
export const EXPECTED_MCP_SERVER_VERSION = '1.9.0';
export const EXPECTED_MCP_TOOL_COUNT = 22;

const VIDEO_EXTENSION_SET = new Set(REFERENCE_VIDEO_EXTENSIONS);

export function getMaxLocalEvidenceBytesForPath(filePath) {
  const ext = path.extname(String(filePath ?? '')).toLowerCase();
  return VIDEO_EXTENSION_SET.has(ext) ? MAX_VIDEO_EVIDENCE_BYTES : MAX_LOCAL_EVIDENCE_BYTES;
}

export function getPackageVersion() {
  return CLI_VERSION;
}

export function renderHelpText() {
  return [
    'praxloop - CLI helper for Praxloop MCP setup, supervisor runs, hooks, prefs, diagnostics, and live status',
    '',
    'Usage:',
    '  praxloop run [options]           Run quota-resilient supervisor loop with multi-CLI failover',
    '  praxloop init [options]          Configure Praxloop MCP in supported coding clients',
    '  praxloop clean [options]         Clean stray .praxloop*.json variants and archive old configs',
    '  praxloop doctor [options]        Check local workspace, hook, prefs, and live /mcp server',
    '  praxloop prefs [subcommand]      Manage local ~/.praxloop-prefs.json defaults',
    '  praxloop tail [options]          Stream live /api/sse/:viewId events (with poll fallback)',
    '  praxloop hash <files...>         Compute { path, label, size_bytes, sha256 } JSON',
    '  praxloop open [--dir path]       Open live_dashboard_url from .praxloop.json',
    '  praxloop status [--live]         Show project tracking status (masks project_token)',
    '  praxloop check                   Check local CLIs and https://praxloop.pro/healthz',
    '  praxloop hook-stop               Run Claude Code Stop hook decision check (reads stdin)',
    '  praxloop help                    Show this help message',
    '  praxloop --version               Show CLI version',
    '',
    'Run options:',
    '  --agent <cli>                    Use single CLI (claude, codex, cursor-agent, agy, gemini, opencode)',
    '  --agents <list>                  Comma-separated failover order of CLIs',
    '  --auto-approve                   Enable cli_auto_approve for unattended runs',
    '  --visual-review=allow|deny       Override visual_review (also --visual_review:allow|deny)',
    '  --infinite-loop=allow|deny       Override infinite_loop (also --infinite_loop:allow|deny)',
    '  --checkpoints=<mode>             Override checkpoints_mode (none, uat, blueprint_and_uat)',
    '  --retry-minutes <n>              Fallback wait minutes if reset time cannot be parsed (1..1440)',
    '  --keep-awake / --no-keep-awake   Hold OS wake-lock during cooldown sleep (default: on)',
    '  --no-wait-on-limit               Exit 1 immediately instead of waiting when all CLIs hit limits',
    '  --max-failures <n>               Max consecutive non-limit crashes before exit (1..20, default: 3)',
    '  --dry-run                        Print resolved config and spawn command without running',
    '  --plain                          Disable live ANSI status box and print plain log lines',
    '  --dir <path>                     Target project directory (default: current directory)',
    '  --json                           Emit structured JSON events',
    '',
    'Status options:',
    '  --live                           Fetch live server settings and runner_cooldown via MCP',
    '  --dir <path>                     Target project directory (default: current directory)',
    '  --json                           Emit machine-readable JSON output',
    '',
    'Init options:',
    '  --client <list>                  Comma-separated targets: claude-code,claude-desktop,cursor,vscode,antigravity,codex,gemini,opencode,windsurf',
    '  --dir <path>                     Target project directory (default: current directory)',
    '  --global                         Configure Cursor globally (~/.cursor/mcp.json)',
    '  --hook                           Install local Claude Code Stop hook (.claude/hooks/praxloop-stop.mjs)',
    '  --global-hook                    Install global Claude Code Stop hook (~/.claude/hooks/praxloop-stop.mjs)',
    '  --clean-config                   Run config cleanup and archive .praxloop-old*.json (on by default in init)',
    '  --archive-active                 Archive current .praxloop.json into .praxloop/confighistory/',
    '  --yes, -y                        Skip interactive prompts',
    '  --no-exec                        Print claude mcp add command without executing it',
    '  --json                           Emit machine-readable JSON output',
    '',
    'Prefs subcommands:',
    '  praxloop prefs [view|show]       Show ~/.praxloop-prefs.json',
    '  praxloop prefs path              Print preferences file path',
    '  praxloop prefs validate          Validate ~/.praxloop-prefs.json schema',
    '  praxloop prefs set <k> <v>       Set a preference key locally (creates .bak backup)',
    '  praxloop prefs clear|reset [-y]  Remove ~/.praxloop-prefs.json (creates .bak backup)',
    '',
    'Tail options:',
    '  --once                           Print initial snapshot/status and exit',
    '  --poll                           Skip SSE and poll get_project_report/get_next_step',
    '  --interval <ms>                  Poll interval in ms (default: 3000, min: 1000)',
    '  --json                           Emit newline-delimited JSON events',
    '',
    'Hash options:',
    '  --allow-external                 Allow hashing files outside the workspace directory',
    '',
    'Open options:',
    '  --no-open                        Print live_dashboard_url without launching browser',
    '',
  ].join('\n');
}

const VALID_CHECKPOINT_MODES = new Set(['none', 'uat', 'blueprint_and_uat']);

function parsePositiveBoundedInt(raw, flagName, min, max) {
  if (raw === undefined || raw === null || raw === '') {
    throw new Error(`Missing value for ${flagName}`);
  }
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || String(parsed) !== String(raw).trim() || parsed < min || parsed > max) {
    throw new Error(`Invalid ${flagName} value "${raw}". Expected integer ${min}..${max}.`);
  }
  return parsed;
}

function parseAllowDenyValue(raw, flagName) {
  const normalized = String(raw ?? '').trim().toLowerCase();
  if (normalized !== 'allow' && normalized !== 'deny') {
    throw new Error(`Invalid ${flagName} value "${raw}". Expected allow or deny.`);
  }
  return normalized;
}

export function parseCliArgs(argv) {
  const positionals = [];
  const flags = {
    clients: [],
    dir: null,
    global: false,
    hook: false,
    globalHook: false,
    cleanConfig: false,
    archiveActive: false,
    yes: false,
    noExec: false,
    noOpen: false,
    json: false,
    plain: false,
    once: false,
    poll: false,
    allowExternal: false,
    intervalMs: null,
    live: false,
    agent: null,
    agents: [],
    autoApprove: false,
    visualReview: null,
    infiniteLoop: null,
    checkpointsMode: null,
    retryMinutes: null,
    keepAwake: true,
    noWaitOnLimit: false,
    maxFailures: null,
    dryRun: false,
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
    } else if (arg === '--hook') {
      flags.hook = true;
    } else if (arg === '--global-hook') {
      flags.globalHook = true;
    } else if (arg === '--clean-config') {
      flags.cleanConfig = true;
    } else if (arg === '--archive-active') {
      flags.archiveActive = true;
    } else if (arg === '--yes' || arg === '-y') {
      flags.yes = true;
    } else if (arg === '--no-exec') {
      flags.noExec = true;
    } else if (arg === '--no-open') {
      flags.noOpen = true;
    } else if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--plain') {
      flags.plain = true;
    } else if (arg === '--once') {
      flags.once = true;
    } else if (arg === '--poll') {
      flags.poll = true;
    } else if (arg === '--allow-external') {
      flags.allowExternal = true;
    } else if (arg === '--live') {
      flags.live = true;
    } else if (arg === '--auto-approve') {
      flags.autoApprove = true;
    } else if (arg === '--keep-awake') {
      flags.keepAwake = true;
    } else if (arg === '--no-keep-awake') {
      flags.keepAwake = false;
    } else if (arg === '--no-wait-on-limit') {
      flags.noWaitOnLimit = true;
    } else if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg === '--visual_review:allow' || arg === '--visual-review:allow') {
      flags.visualReview = 'allow';
    } else if (arg === '--visual_review:deny' || arg === '--visual-review:deny') {
      flags.visualReview = 'deny';
    } else if (arg.startsWith('--visual-review=') || arg.startsWith('--visual_review=')) {
      const val = arg.slice(arg.indexOf('=') + 1);
      flags.visualReview = parseAllowDenyValue(val, '--visual-review');
    } else if (arg === '--infinite_loop:allow' || arg === '--infinite-loop:allow') {
      flags.infiniteLoop = 'allow';
    } else if (arg === '--infinite_loop:deny' || arg === '--infinite-loop:deny') {
      flags.infiniteLoop = 'deny';
    } else if (arg.startsWith('--infinite-loop=') || arg.startsWith('--infinite_loop=')) {
      const val = arg.slice(arg.indexOf('=') + 1);
      flags.infiniteLoop = parseAllowDenyValue(val, '--infinite-loop');
    } else if (arg === '--checkpoints') {
      const val = argv[++i];
      if (!val || !VALID_CHECKPOINT_MODES.has(val.trim().toLowerCase())) {
        throw new Error(`Invalid --checkpoints value "${val || ''}". Expected: none, uat, blueprint_and_uat.`);
      }
      flags.checkpointsMode = val.trim().toLowerCase();
    } else if (arg.startsWith('--checkpoints=')) {
      const val = arg.slice('--checkpoints='.length).trim().toLowerCase();
      if (!VALID_CHECKPOINT_MODES.has(val)) {
        throw new Error(`Invalid --checkpoints value "${val}". Expected: none, uat, blueprint_and_uat.`);
      }
      flags.checkpointsMode = val;
    } else if (arg === '--agent') {
      const val = argv[++i]?.trim().toLowerCase();
      if (!val || !SUPPORTED_CLI_BINARIES.includes(val)) {
        throw new Error(`Invalid --agent value "${val || ''}". Supported: ${SUPPORTED_CLI_BINARIES.join(', ')}`);
      }
      flags.agent = val;
    } else if (arg.startsWith('--agent=')) {
      const val = arg.slice('--agent='.length).trim().toLowerCase();
      if (!val || !SUPPORTED_CLI_BINARIES.includes(val)) {
        throw new Error(`Invalid --agent value "${val}". Supported: ${SUPPORTED_CLI_BINARIES.join(', ')}`);
      }
      flags.agent = val;
    } else if (arg === '--agents') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --agents');
      for (const item of val.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
        if (!SUPPORTED_CLI_BINARIES.includes(item)) {
          throw new Error(`Invalid --agents entry "${item}". Supported: ${SUPPORTED_CLI_BINARIES.join(', ')}`);
        }
        flags.agents.push(item);
      }
    } else if (arg.startsWith('--agents=')) {
      const val = arg.slice('--agents='.length);
      for (const item of val.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
        if (!SUPPORTED_CLI_BINARIES.includes(item)) {
          throw new Error(`Invalid --agents entry "${item}". Supported: ${SUPPORTED_CLI_BINARIES.join(', ')}`);
        }
        flags.agents.push(item);
      }
    } else if (arg === '--retry-minutes') {
      flags.retryMinutes = parsePositiveBoundedInt(argv[++i], '--retry-minutes', 1, 1440);
    } else if (arg.startsWith('--retry-minutes=')) {
      flags.retryMinutes = parsePositiveBoundedInt(
        arg.slice('--retry-minutes='.length),
        '--retry-minutes',
        1,
        1440
      );
    } else if (arg === '--max-failures') {
      flags.maxFailures = parsePositiveBoundedInt(argv[++i], '--max-failures', 1, 20);
    } else if (arg.startsWith('--max-failures=')) {
      flags.maxFailures = parsePositiveBoundedInt(
        arg.slice('--max-failures='.length),
        '--max-failures',
        1,
        20
      );
    } else if (arg === '--interval') {
      const val = argv[++i];
      if (!val) throw new Error('Missing value for --interval');
      const parsed = Number.parseInt(val, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --interval value "${val}".`);
      }
      flags.intervalMs = Math.max(1000, parsed);
    } else if (arg.startsWith('--interval=')) {
      const val = arg.slice('--interval='.length);
      const parsed = Number.parseInt(val, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --interval value "${val}".`);
      }
      flags.intervalMs = Math.max(1000, parsed);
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

async function promptYesNo({ message, stdin, stdout }) {
  if (stdin.readableEnded) return false;
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await rl.question(message)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

function resolveRemoteUrls({ anchor, env }) {
  const envMcp = typeof env.PRAXLOOP_MCP_URL === 'string' && env.PRAXLOOP_MCP_URL.trim()
    ? env.PRAXLOOP_MCP_URL.trim()
    : null;
  const anchorEndpoint = typeof anchor?.endpoint === 'string' && anchor.endpoint.trim()
    ? anchor.endpoint.trim()
    : null;
  const mcpUrl = envMcp || anchorEndpoint || PRAXLOOP_MCP_URL;
  let healthUrl = PRAXLOOP_HEALTH_URL;
  if (typeof env.PRAXLOOP_HEALTH_URL === 'string' && env.PRAXLOOP_HEALTH_URL.trim()) {
    healthUrl = env.PRAXLOOP_HEALTH_URL.trim();
  } else if (mcpUrl !== PRAXLOOP_MCP_URL) {
    try {
      healthUrl = new URL('/healthz', mcpUrl).toString();
    } catch {
      healthUrl = PRAXLOOP_HEALTH_URL;
    }
  }
  return { mcpUrl, healthUrl };
}

export async function verifyInitMcpHandshake({
  mcpUrl = PRAXLOOP_MCP_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
} = {}) {
  try {
    const initRpc = await callMcpJsonRpc(
      mcpUrl,
      {
        jsonrpc: '2.0',
        id: 'init-handshake',
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'praxloop-cli', version: getPackageVersion() },
        },
      },
      { fetchImpl, timeoutMs }
    );
    if (!initRpc || initRpc.error || !initRpc.result) {
      throw new Error(initRpc?.error?.message || 'MCP initialize did not return a valid result.');
    }
    const serverVersion = initRpc?.result?.serverInfo?.version || null;
    const toolsRpc = await callMcpJsonRpc(
      mcpUrl,
      {
        jsonrpc: '2.0',
        id: 'init-tools',
        method: 'tools/list',
        params: {},
      },
      { fetchImpl, timeoutMs }
    );
    if (!toolsRpc || toolsRpc.error || !toolsRpc.result) {
      throw new Error(toolsRpc?.error?.message || 'MCP tools/list did not return a valid result.');
    }
    const toolsList = Array.isArray(toolsRpc?.result?.tools) ? toolsRpc.result.tools : [];
    const toolCount = toolsList.length;
    const ok = toolCount === EXPECTED_MCP_TOOL_COUNT;
    return {
      ok,
      endpoint: mcpUrl,
      server_version: serverVersion,
      tool_count: toolCount,
      expected_tool_count: EXPECTED_MCP_TOOL_COUNT,
      warning: ok
        ? null
        : `Expected ${EXPECTED_MCP_TOOL_COUNT} tools at ${mcpUrl}, got ${toolCount}.`,
    };
  } catch (err) {
    return {
      ok: false,
      endpoint: mcpUrl,
      server_version: null,
      tool_count: 0,
      expected_tool_count: EXPECTED_MCP_TOOL_COUNT,
      warning: err instanceof Error ? err.message : String(err),
    };
  }
}

async function runDoctorCommand({ projectDir, homeDir, platform, env, fetchImpl, json, stdout }) {
  const checks = [];
  const addCheck = (name, status, detail, extra = undefined) => {
    checks.push({ name, status, detail, ...(extra ? { extra } : {}) });
  };

  // 1. Node.js version
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] || '0', 10);
  if (Number.isFinite(nodeMajor) && nodeMajor >= 22) {
    addCheck('node_version', 'ok', `Node.js ${process.versions.node} (>= 22.0.0)`);
  } else {
    addCheck('node_version', 'error', `Node.js ${process.versions.node} is below >= 22.0.0`);
  }

  // 2. .praxloop.json anchor check
  const anchorRead = readPraxloopAnchor(projectDir);
  let validAnchor = null;
  let secretToken = null;
  if (!anchorRead.ok) {
    if (fs.existsSync(path.join(projectDir, '.praxloop.json'))) {
      addCheck('anchor_file', 'error', anchorRead.error);
    } else {
      addCheck('anchor_file', 'warn', 'No .praxloop.json in workspace yet (run praxloop_build to create one).');
    }
  } else {
    const valCheck = validatePraxloopAnchor(anchorRead.anchor);
    if (typeof anchorRead.anchor.project_token === 'string') {
      secretToken = anchorRead.anchor.project_token;
    }
    if (valCheck.valid) {
      validAnchor = anchorRead.anchor;
      addCheck(
        'anchor_file',
        'ok',
        `Valid .praxloop.json (view_id=${anchorRead.anchor.view_id}, domain_pack=${anchorRead.anchor.domain_pack}, token=${maskProjectToken(anchorRead.anchor.project_token)})`,
        {
          view_id: anchorRead.anchor.view_id,
          domain_pack: anchorRead.anchor.domain_pack,
          endpoint: anchorRead.anchor.endpoint,
          live_dashboard_url: anchorRead.anchor.live_dashboard_url,
          project_token: maskProjectToken(anchorRead.anchor.project_token),
        }
      );
    } else {
      const reasons = [
        ...(valCheck.missing.length > 0 ? [`missing: ${valCheck.missing.join(', ')}`] : []),
        ...valCheck.errors,
      ];
      addCheck('anchor_file', 'error', `Invalid .praxloop.json (${reasons.join('; ')})`);
    }
  }

  // 3. Root config hygiene & .praxloop/confighistory/
  const hygiene = inspectPraxloopConfigHygiene(projectDir);
  if (hygiene.rootVariants.length > 0 || hygiene.rootOldFiles.length > 0) {
    const stray = [...hygiene.rootVariants, ...hygiene.rootOldFiles];
    addCheck(
      'config_hygiene',
      'error',
      `Stray root config files found (${stray.join(', ')}). Run "praxloop clean" or "praxloop init".`,
      { stray_files: stray }
    );
  } else {
    const historyNote = hygiene.historyDirExists
      ? `.praxloop/confighistory/ has ${hygiene.historyFiles.length} archived file(s)`
      : 'no stray root variants';
    addCheck('config_hygiene', 'ok', `Single-file config hygiene clean (${historyNote})`, {
      confighistory_count: hygiene.historyFiles.length,
    });
  }

  // 4. .gitignore
  if (!hygiene.gitignoreExists) {
    addCheck('gitignore', 'warn', 'No .gitignore found. Run "praxloop init" to create one.');
  } else if (hygiene.missingGitignoreEntries.length > 0) {
    addCheck(
      'gitignore',
      'warn',
      `.gitignore missing entries: ${hygiene.missingGitignoreEntries.join(', ')}`
    );
  } else {
    addCheck('gitignore', 'ok', '.gitignore includes .praxloop.json, .praxloop-old*.json, and .praxloop/');
  }

  // 5. .praxloop/references/ and README.txt
  if (hygiene.referencesExists && hygiene.referencesReadmeExists) {
    addCheck(
      'references_dir',
      'ok',
      `.praxloop/references/ ready (${hygiene.referenceImageCount} file(s), README.txt present)`
    );
  } else {
    addCheck(
      'references_dir',
      'warn',
      '.praxloop/references/ or README.txt missing. Run "praxloop init" or "praxloop clean".'
    );
  }

  // 6. ~/.praxloop-prefs.json
  const { readSavedPreferences } = await import('./prefs.mjs');
  const prefsRead = readSavedPreferences(homeDir);
  if (!prefsRead.exists) {
    addCheck('saved_preferences', 'ok', `No ${prefsRead.prefsPath} (optional local defaults not set)`);
  } else if (prefsRead.valid) {
    const decisionCount = prefsRead.prefs?.decisions ? Object.keys(prefsRead.prefs.decisions).length : 0;
    addCheck(
      'saved_preferences',
      'ok',
      `Valid ${prefsRead.prefsPath} (version=${prefsRead.prefs?.version ?? 1}, decisions=${decisionCount})`
    );
  } else {
    addCheck('saved_preferences', 'error', `Invalid ${prefsRead.prefsPath}: ${prefsRead.errors.join(' ')}`);
  }

  // 7. Local CLIs & Claude Stop hook
  const bins = detectCliBinaries(env, platform);
  const detectedTargets = detectInstalledClientTargets({ projectDir, homeDir, platform, env });
  const installedBins = SUPPORTED_CLI_BINARIES.filter((b) => Boolean(bins[b]));
  addCheck(
    'local_clis',
    'ok',
    `CLI binaries: ${installedBins.length > 0 ? installedBins.join(', ') : 'none on PATH'}; client dirs: ${detectedTargets.length > 0 ? detectedTargets.join(', ') : 'none'}`,
    { binaries: bins, targets: detectedTargets }
  );

  const { detectClaudeStopHook } = await import('./hook.mjs');
  const hookState = detectClaudeStopHook({ projectDir, homeDir });
  if (hookState.local.error || hookState.global.error) {
    addCheck(
      'claude_stop_hook',
      'error',
      `Malformed Claude settings.json: ${hookState.local.error || hookState.global.error}`
    );
  } else if (hookState.configured) {
    const scopes = [];
    if (hookState.local.configured && hookState.local.scriptExists) scopes.push('local');
    if (hookState.global.configured && hookState.global.scriptExists) scopes.push('global');
    addCheck('claude_stop_hook', 'ok', `Claude Code Stop hook configured (${scopes.join(', ')})`);
  } else {
    addCheck(
      'claude_stop_hook',
      'warn',
      'Claude Code Stop hook not configured. Run "praxloop init --hook" to install it.'
    );
  }

  // 8. Remote /healthz + /mcp probe
  const { mcpUrl, healthUrl } = resolveRemoteUrls({ anchor: validAnchor, env });
  try {
    const safeHealthUrl = validateEndpointUrl(healthUrl).toString();
    const res = await fetchImpl(safeHealthUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const text = await res.text();
    let detail = `HTTP ${res.status}`;
    let bodyHealthy = true;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        const statusStr = typeof parsed.status === 'string' ? parsed.status : 'unknown';
        const dbPart = parsed.db_connected === false ? ', db_connected=false' : '';
        detail = `HTTP ${res.status} (status=${statusStr}${dbPart})`;
        if (parsed.db_connected === false || (typeof parsed.status === 'string' && parsed.status.toLowerCase() !== 'ok')) {
          bodyHealthy = false;
        }
      }
    } catch {
      // Non-JSON response
    }
    addCheck('remote_healthz', res.ok && bodyHealthy ? 'ok' : 'error', `${healthUrl}: ${detail}`);
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err), [secretToken]);
    addCheck('remote_healthz', 'error', `${healthUrl}: unreachable (${msg})`);
  }

  try {
    const initRpc = await callMcpJsonRpc(
      mcpUrl,
      {
        jsonrpc: '2.0',
        id: 'doctor-init',
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'praxloop-cli', version: getPackageVersion() },
        },
      },
      { fetchImpl, timeoutMs: 5000 }
    );
    const serverVersion = initRpc?.result?.serverInfo?.version;
    const toolsRpc = await callMcpJsonRpc(
      mcpUrl,
      {
        jsonrpc: '2.0',
        id: 'doctor-tools',
        method: 'tools/list',
        params: {},
      },
      { fetchImpl, timeoutMs: 5000 }
    );
    const toolsList = Array.isArray(toolsRpc?.result?.tools) ? toolsRpc.result.tools : [];
    const parsedServerVer = parseStrictSemver(typeof serverVersion === 'string' ? serverVersion : '');
    const parsedExpectedVer = parseStrictSemver(EXPECTED_MCP_SERVER_VERSION);
    const versionCompatible = Boolean(
      parsedServerVer &&
        parsedExpectedVer &&
        parsedServerVer[0] === parsedExpectedVer[0] &&
        parsedServerVer[1] >= 8
    );
    const toolsOk = toolsList.length === EXPECTED_MCP_TOOL_COUNT;
    if (versionCompatible && toolsOk) {
      const minorDiffNote =
        parsedServerVer[1] > parsedExpectedVer[1]
          ? ' (newer minor server release; upgrade CLI if desired)'
          : '';
      addCheck(
        'remote_mcp',
        'ok',
        `${mcpUrl}: server v${serverVersion}, ${toolsList.length} tools${minorDiffNote}`,
        { version: serverVersion, tool_count: toolsList.length }
      );
    } else {
      addCheck(
        'remote_mcp',
        'error',
        `${mcpUrl}: expected v${EXPECTED_MCP_SERVER_VERSION} (1.8+) and ${EXPECTED_MCP_TOOL_COUNT} tools, got v${serverVersion || 'unknown'} and ${toolsList.length} tools`,
        { version: serverVersion || null, tool_count: toolsList.length }
      );
    }

    if (validAnchor) {
      const nextStepRpc = await callMcpJsonRpc(
        mcpUrl,
        {
          jsonrpc: '2.0',
          id: 'doctor-next-step',
          method: 'tools/call',
          params: {
            name: 'get_next_step',
            arguments: { project_token: validAnchor.project_token, summary_only: true },
          },
        },
        { fetchImpl, timeoutMs: 5000 }
      );
      const envObj = extractLoopEnvelopeFromMcpResult(nextStepRpc);
      if (envObj?.recovery?.error_code === 'NOT_FOUND') {
        addCheck('project_probe', 'warn', 'Project token was not found on server (may have expired or rotated).');
      } else {
        addCheck(
          'project_probe',
          'ok',
          `Live project state reachable (phase=${envObj.phase}, loop_status=${envObj.loop_status})`
        );
      }
    }
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err), [secretToken]);
    addCheck('remote_mcp', 'error', `${mcpUrl}: probe failed (${msg})`);
  }

  const errorCount = checks.filter((c) => c.status === 'error').length;
  const warningCount = checks.filter((c) => c.status === 'warn').length;
  const ok = errorCount === 0;

  if (json) {
    stdout.write(
      JSON.stringify({ ok, errors: errorCount, warnings: warningCount, checks }, null, 2) + '\n'
    );
  } else {
    stdout.write('Praxloop Doctor:\n');
    for (const c of checks) {
      const tag = c.status === 'ok' ? 'OK  ' : c.status === 'warn' ? 'WARN' : 'ERR ';
      stdout.write(`  [${tag}] ${c.name}: ${c.detail}\n`);
    }
    stdout.write(`\nSummary: ${checks.length} checks, ${errorCount} error(s), ${warningCount} warning(s)\n`);
  }

  return ok ? 0 : 1;
}

async function runPrefsCommand({ rest, flags, homeDir, interactive, stdin, stdout, stderr }) {
  const {
    clearSavedPreferences,
    getPrefsPath,
    readSavedPreferences,
    setSavedPreference,
  } = await import('./prefs.mjs');
  const action = (rest[0] || 'view').toLowerCase();

  if (action === 'path') {
    const prefsPath = getPrefsPath(homeDir);
    if (flags.json) {
      stdout.write(JSON.stringify({ path: prefsPath }, null, 2) + '\n');
    } else {
      stdout.write(`${prefsPath}\n`);
    }
    return 0;
  }

  if (action === 'view' || action === 'show') {
    const read = readSavedPreferences(homeDir);
    if (!read.valid) {
      if (flags.json) {
        stdout.write(JSON.stringify(read, null, 2) + '\n');
      } else {
        stderr.write(`Invalid preferences file at ${read.prefsPath}: ${read.errors.join(' ')}\n`);
      }
      return 1;
    }
    if (flags.json) {
      stdout.write(JSON.stringify({ exists: read.exists, path: read.prefsPath, prefs: read.prefs }, null, 2) + '\n');
    } else if (!read.exists) {
      stdout.write(`No preferences file found at ${read.prefsPath}.\n`);
    } else {
      stdout.write(`Preferences file: ${read.prefsPath}\n`);
      stdout.write(JSON.stringify(read.prefs, null, 2) + '\n');
    }
    return 0;
  }

  if (action === 'validate') {
    const read = readSavedPreferences(homeDir);
    if (flags.json) {
      stdout.write(JSON.stringify({ exists: read.exists, valid: read.valid, path: read.prefsPath, errors: read.errors }, null, 2) + '\n');
    } else if (!read.exists) {
      stdout.write(`No preferences file found at ${read.prefsPath} (valid empty state).\n`);
    } else if (read.valid) {
      stdout.write(`Valid preferences schema at ${read.prefsPath}.\n`);
    } else {
      stderr.write(`Invalid preferences at ${read.prefsPath}: ${read.errors.join(' ')}\n`);
    }
    return read.valid ? 0 : 1;
  }

  if (action === 'set') {
    const key = rest[1];
    const value = rest[2];
    if (!key || value === undefined) {
      stderr.write('Usage: praxloop prefs set <key> <value>\n');
      return 1;
    }
    try {
      const updated = setSavedPreference(homeDir, key, value);
      if (flags.json) {
        stdout.write(JSON.stringify({ ok: true, ...updated }, null, 2) + '\n');
      } else {
        const backupNote = updated.backupPath ? ` (backup: ${updated.backupPath})` : '';
        stdout.write(`Updated ${updated.prefsPath}${backupNote}\n`);
      }
      return 0;
    } catch (err) {
      stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  if (action === 'clear' || action === 'reset') {
    const prefsPath = getPrefsPath(homeDir);
    if (!flags.yes) {
      if (!interactive) {
        stderr.write(`Refusing to clear ${prefsPath} without --yes in non-interactive mode.\n`);
        return 1;
      }
      const confirmed = await promptYesNo({
        message: `Clear local preferences at ${prefsPath}? (y/N): `,
        stdin,
        stdout,
      });
      if (!confirmed) {
        stdout.write('Cancelled.\n');
        return 0;
      }
    }
    const res = clearSavedPreferences(homeDir);
    if (flags.json) {
      stdout.write(JSON.stringify({ ok: true, ...res }, null, 2) + '\n');
    } else if (!res.existed) {
      stdout.write(`No preferences file found at ${res.prefsPath}.\n`);
    } else {
      stdout.write(`Cleared ${res.prefsPath} (backup: ${res.backupPath})\n`);
    }
    return 0;
  }

  stderr.write(`Unknown prefs subcommand "${action}". Expected: view, show, path, validate, set, clear, reset.\n`);
  return 1;
}

function formatSnapshotLine(snap) {
  const ts = new Date().toISOString();
  const milestone = snap.active_milestone_code || snap.current_milestone || '-';
  const reqs =
    typeof snap.requirements_verified === 'number' && typeof snap.requirements_total === 'number'
      ? `${snap.requirements_verified}/${snap.requirements_total}`
      : snap.verified_reqs || '-';
  const bugs = typeof snap.open_bugs === 'number' ? snap.open_bugs : '-';
  const cycle = snap.improvement_cycle ?? snap.loop_iteration ?? 1;
  return `[${ts}] phase=${snap.phase || '-'} cycle=${cycle} milestone=${milestone} reqs=${reqs} bugs=${bugs}`;
}

function snapshotFromEnvelope(env) {
  const s = env?.state_snapshot || {};
  return {
    phase: env?.phase,
    loop_status: env?.loop_status,
    completion_percent: env?.completion_percent,
    loop_iteration: s.loop_iteration,
    improvement_cycle: s.improvement_cycle,
    active_milestone_code: s.current_milestone,
    milestones_passed: s.milestones_passed,
    milestones_total: s.milestones_total,
    verified_reqs: s.verified_reqs,
    open_bugs: s.open_bugs,
    visual_review_status: s.visual_review_status,
    paused: s.paused === true,
  };
}

function parseSseFrame(block) {
  let eventName = 'message';
  const dataLines = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  const rawData = dataLines.join('\n');
  let data = rawData;
  try {
    data = JSON.parse(rawData);
  } catch {
    // Leave as raw string
  }
  return { event: eventName, data };
}

function sleepAbortable(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function runTailCommand({ projectDir, flags, fetchImpl, signal, stdout, stderr }) {
  const anchorRead = readPraxloopAnchor(projectDir);
  if (!anchorRead.ok) {
    stderr.write(`Error: ${anchorRead.error}\n`);
    return 1;
  }
  const val = validatePraxloopAnchor(anchorRead.anchor);
  if (!val.valid) {
    const reasons = [...val.missing.map((k) => `missing ${k}`), ...val.errors];
    stderr.write(`Error: Invalid .praxloop.json (${reasons.join('; ')})\n`);
    return 1;
  }

  const { project_token: token, view_id: viewId, endpoint } = anchorRead.anchor;
  let validatedEndpoint;
  try {
    validatedEndpoint = validateEndpointUrl(endpoint);
  } catch (err) {
    stderr.write(`Error: Invalid endpoint in .praxloop.json (${err instanceof Error ? err.message : String(err)})\n`);
    return 1;
  }
  const sseUrl = `${validatedEndpoint.origin}/api/sse/${encodeURIComponent(viewId)}`;
  const pollInterval = Math.max(1000, flags.intervalMs || 3000);

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  const onSigInt = () => controller.abort();
  const onSigTerm = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigTerm);

  const emit = (kind, payload, formatted) => {
    if (flags.json) {
      stdout.write(redactSecrets(JSON.stringify({ event: kind, data: payload }), [token]) + '\n');
    } else {
      stdout.write(redactSecrets(formatted, [token]) + '\n');
    }
  };

  try {
    let shouldPoll = Boolean(flags.poll);

    if (!shouldPoll) {
      try {
        const res = await fetchImpl(sseUrl, {
          method: 'GET',
          headers: { Accept: 'text/event-stream' },
          redirect: 'error',
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          if (!flags.json) {
            stderr.write(`[tail] SSE unavailable (HTTP ${res.status}); falling back to MCP polling.\n`);
          }
          shouldPoll = true;
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          try {
            while (!controller.signal.aborted) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              let sepIdx;
              while ((sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
                const match = buffer.match(/\r?\n\r?\n/);
                const sepLen = match ? match[0].length : 2;
                const block = buffer.slice(0, sepIdx);
                buffer = buffer.slice(sepIdx + sepLen);
                const frame = parseSseFrame(block);
                if (!frame) continue;
                if (frame.event === 'snapshot' && frame.data && typeof frame.data === 'object') {
                  emit('snapshot', frame.data, formatSnapshotLine(frame.data));
                  if (flags.once) {
                    controller.abort();
                    break;
                  }
                } else if (frame.event === 'activity' && frame.data && typeof frame.data === 'object') {
                  const ev = frame.data;
                  const ts = ev.timestamp || new Date().toISOString();
                  emit(
                    'activity',
                    ev,
                    `[${ts}] ${ev.eventType || 'ACTIVITY'} (${ev.phase || '-'}): ${ev.summary || ''}`
                  );
                  if (flags.once) {
                    controller.abort();
                    break;
                  }
                } else {
                  emit(frame.event, frame.data, `[${new Date().toISOString()}] ${frame.event}: ${JSON.stringify(frame.data)}`);
                  if (flags.once) {
                    controller.abort();
                    break;
                  }
                }
              }
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
          if (!flags.once && !controller.signal.aborted) {
            shouldPoll = true;
          }
        }
      } catch (err) {
        if (controller.signal.aborted) {
          return 0;
        }
        const msg = redactSecrets(err instanceof Error ? err.message : String(err), [token]);
        if (!flags.json) {
          stderr.write(`[tail] SSE stream ended (${msg}); falling back to MCP polling.\n`);
        }
        shouldPoll = true;
      }
    }

    if (shouldPoll && !controller.signal.aborted) {
      let lastKey = null;
      while (!controller.signal.aborted) {
        let envelope;
        try {
          let rpcRes;
          try {
            rpcRes = await callMcpJsonRpc(
              endpoint,
              {
                jsonrpc: '2.0',
                id: 'tail-report',
                method: 'tools/call',
                params: { name: 'get_project_report', arguments: { project_token: token, summary_only: true } },
              },
              { fetchImpl, timeoutMs: 5000 }
            );
          } catch {
            rpcRes = await callMcpJsonRpc(
              endpoint,
              {
                jsonrpc: '2.0',
                id: 'tail-next',
                method: 'tools/call',
                params: { name: 'get_next_step', arguments: { project_token: token, summary_only: true } },
              },
              { fetchImpl, timeoutMs: 5000 }
            );
          }
          envelope = extractLoopEnvelopeFromMcpResult(rpcRes);
        } catch (err) {
          if (controller.signal.aborted) break;
          const msg = redactSecrets(err instanceof Error ? err.message : String(err), [token]);
          stderr.write(`[tail] Poll failed: ${msg}\n`);
          if (flags.once) return 1;
          await sleepAbortable(pollInterval, controller.signal);
          continue;
        }

        const snap = snapshotFromEnvelope(envelope);
        const key = JSON.stringify(snap);
        if (key !== lastKey) {
          lastKey = key;
          emit('snapshot', snap, formatSnapshotLine(snap));
        }
        if (flags.once) break;
        await sleepAbortable(pollInterval, controller.signal);
      }
    }

    return 0;
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

function streamHashFile(filePath, maxBytes) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let total = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        stream.destroy();
        reject(new Error(`File exceeds maximum size of ${maxBytes} bytes.`));
        return;
      }
      hash.update(chunk);
    });
    stream.on('error', (err) => reject(err));
    stream.on('end', () => {
      if (total <= 0) {
        reject(new Error('File is empty (0 bytes).'));
        return;
      }
      resolve({ sizeBytes: total, sha256: hash.digest('hex') });
    });
  });
}

async function runHashCommand({ rest, projectDir, allowExternal = false, stdout, stderr }) {
  if (rest.length === 0) {
    stderr.write('Usage: praxloop hash <files...> [--dir <path>] [--allow-external]\n');
    return 1;
  }
  if (rest.length > MAX_HASH_FILES) {
    stderr.write(`Error: Too many files (${rest.length}; max ${MAX_HASH_FILES}).\n`);
    return 1;
  }

  let realProjectDir;
  try {
    realProjectDir = fs.realpathSync(projectDir);
  } catch (err) {
    stderr.write(`Error: Cannot resolve workspace directory: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  let cumulativeBytes = 0;
  const results = [];
  for (const inputPath of rest) {
    const resolved = path.isAbsolute(inputPath) ? inputPath : path.resolve(projectDir, inputPath);
    let stat;
    try {
      stat = fs.lstatSync(resolved);
    } catch (err) {
      stderr.write(`Error: Cannot inspect "${inputPath}": ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }

    if (stat.isSymbolicLink()) {
      stderr.write(`Error: Symbolic links are not allowed: ${inputPath}\n`);
      return 1;
    }
    if (!stat.isFile()) {
      stderr.write(`Error: Path is not a regular file: ${inputPath}\n`);
      return 1;
    }

    let realTarget;
    try {
      realTarget = fs.realpathSync(resolved);
    } catch (err) {
      stderr.write(`Error: Cannot resolve "${inputPath}": ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }

    if (!allowExternal) {
      const rel = path.relative(realProjectDir, realTarget);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        stderr.write(`Error: Path escapes workspace root (pass --allow-external to override): ${inputPath}\n`);
        return 1;
      }
    }

    if (stat.size <= 0) {
      stderr.write(`Error: File is empty (0 bytes): ${inputPath}\n`);
      return 1;
    }
    const fileMaxBytes = getMaxLocalEvidenceBytesForPath(realTarget);
    if (stat.size > fileMaxBytes) {
      stderr.write(
        `Error: File exceeds maximum size of ${fileMaxBytes} bytes (${stat.size} bytes): ${inputPath}\n`
      );
      return 1;
    }
    if (cumulativeBytes + stat.size > MAX_HASH_TOTAL_BYTES) {
      stderr.write(
        `Error: Total size exceeds maximum batch cap of ${MAX_HASH_TOTAL_BYTES} bytes.\n`
      );
      return 1;
    }

    let hashed;
    try {
      hashed = await streamHashFile(realTarget, fileMaxBytes);
    } catch (err) {
      stderr.write(`Error: Failed to hash "${inputPath}": ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }

    cumulativeBytes += hashed.sizeBytes;
    if (cumulativeBytes > MAX_HASH_TOTAL_BYTES) {
      stderr.write(
        `Error: Total size exceeds maximum batch cap of ${MAX_HASH_TOTAL_BYTES} bytes.\n`
      );
      return 1;
    }

    const normalizedPath = inputPath.replace(/\\/g, '/');
    const label = path.posix.basename(normalizedPath);
    results.push({
      path: normalizedPath,
      label,
      size_bytes: hashed.sizeBytes,
      sha256: hashed.sha256,
    });
  }

  stdout.write(JSON.stringify(results, null, 2) + '\n');
  return 0;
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
  const isInteractive = Boolean(io.interactive ?? (stdin.isTTY && stdout.isTTY));

  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n\n`);
    stderr.write(renderHelpText());
    return 1;
  }

  const { rest, flags } = parsed;
  const command = parsed.command || (flags.cleanConfig ? 'clean' : '');

  if (flags.version) {
    stdout.write(`${getPackageVersion()}\n`);
    return 0;
  }

  if (flags.help || !command || command === 'help') {
    stdout.write(renderHelpText());
    return 0;
  }

  const projectDir = path.resolve(cwd, flags.dir || '.');

  const updateCheckEnabled = shouldRunUpdateCheck({ command, flags, env, io });
  const updateFetch = io.updateFetchImpl || (io.checkForUpdates ? fetchImpl : globalThis.fetch);
  const currentVersion = io.currentVersion || getPackageVersion();
  const updateTimeoutMs = io.updateTimeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;

  let warningPrinted = false;
  const emitUpdateResultWarning = (result) => {
    if (warningPrinted || !result || !result.updateAvailable || !result.latestVersion) return;
    const msg = formatUpdateWarning({
      currentVersion: result.currentVersion || currentVersion,
      latestVersion: result.latestVersion,
      command,
      useColor: shouldUseYellowAnsi(stderr, env),
    });
    if (msg) {
      stderr.write(msg);
      warningPrinted = true;
    }
  };

  let updateCheckPromise = null;
  if (updateCheckEnabled) {
    const cachedResult = checkForCliUpdateFromCache({
      currentVersion,
      homeDir,
      now: io.now,
    });
    if (cachedResult.updateAvailable && cachedResult.latestVersion) {
      emitUpdateResultWarning(cachedResult);
    } else if (cachedResult.needsRefresh) {
      if (io.checkForUpdates === true && !io.nonBlockingUpdateCheck) {
        updateCheckPromise = checkForCliUpdate({
          currentVersion,
          homeDir,
          fetchImpl: updateFetch,
          now: io.now,
          timeoutMs: updateTimeoutMs,
          registryUrl: io.updateRegistryUrl,
        });
      } else {
        spawnBackgroundUpdateCheck({
          currentVersion,
          homeDir,
          timeoutMs: updateTimeoutMs,
          registryUrl: io.updateRegistryUrl,
        });
      }
    }
  }

  const emitUpdateWarningIfAvailable = async () => {
    if (!updateCheckPromise || warningPrinted) return;
    try {
      const result = await updateCheckPromise;
      emitUpdateResultWarning(result);
    } catch {
      // Never let update check errors affect CLI exit behavior
    }
  };

  const isLongRunning = command === 'run' || (command === 'tail' && !flags.once);
  if (isLongRunning) {
    await emitUpdateWarningIfAvailable();
  }

  const exitCode = await runCliCommand({
    command,
    rest,
    flags,
    projectDir,
    homeDir,
    platform,
    env,
    fetchImpl,
    execImpl,
    openBrowserImpl,
    isInteractive,
    stdin,
    stdout,
    stderr,
    io,
  });

  if (!isLongRunning) {
    await emitUpdateWarningIfAvailable();
  }
  return exitCode;
}

async function runCliCommand({
  command,
  rest,
  flags,
  projectDir,
  homeDir,
  platform,
  env,
  fetchImpl,
  execImpl,
  openBrowserImpl,
  isInteractive,
  stdin,
  stdout,
  stderr,
  io,
}) {

  if (command === 'clean') {
    try {
      const cleanup = cleanPraxloopConfigs(projectDir, { archiveActive: flags.archiveActive });
      const refs = ensureReferencesDir(projectDir);
      if (flags.json) {
        stdout.write(JSON.stringify({ ok: true, cleanup, references: refs }, null, 2) + '\n');
      } else {
        if (cleanup.deleted.length > 0) {
          stdout.write(`[clean] Deleted stray variants: ${cleanup.deleted.join(', ')}\n`);
        }
        if (cleanup.archived.length > 0) {
          stdout.write(
            `[clean] Archived ${cleanup.archived.map((a) => `${a.from} -> ${a.to}`).join(', ')}\n`
          );
        }
        if (cleanup.deleted.length === 0 && cleanup.archived.length === 0) {
          stdout.write('[clean] Workspace config hygiene is already clean.\n');
        }
        stdout.write(`[references] Ready at ${refs.referencesDir}\n`);
      }
      return 0;
    } catch (err) {
      stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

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

      const cleanup = cleanPraxloopConfigs(projectDir, { archiveActive: flags.archiveActive });
      const refs = ensureReferencesDir(projectDir);

      const detected = detectInstalledClientTargets({ projectDir, homeDir, platform, env });
      let selectedClients = [...new Set(flags.clients)];

      if (selectedClients.length === 0) {
        if (flags.yes || !isInteractive) {
          selectedClients = detected.length > 0 ? detected : ['cursor'];
        } else {
          selectedClients = await promptClientSelection({ detected, stdin, stdout });
        }
      }

      const cliBins = detectCliBinaries(env, platform);
      const clientResults = [];
      const selectedLabels = [];

      for (const clientId of selectedClients) {
        const target = getClientConfigTarget(clientId, {
          projectDir,
          homeDir,
          platform,
          env,
          globalCursor: flags.global,
        });
        selectedLabels.push(target.label);

        if (target.kind === 'command') {
          if (flags.noExec || !cliBins.claude) {
            if (!flags.json) {
              stdout.write(`[${target.label}] Run:\n  ${CLAUDE_CODE_ADD_CMD}\n`);
            }
            clientResults.push({ client: clientId, mode: 'manual', command: CLAUDE_CODE_ADD_CMD });
          } else {
            const res = execImpl(target.command, target.args, { cwd: projectDir, env });
            if (res.status === 0) {
              if (!flags.json) {
                stdout.write(`[${target.label}] Configured via: ${CLAUDE_CODE_ADD_CMD}\n`);
              }
              clientResults.push({ client: clientId, mode: 'executed', status: 0 });
            } else {
              if (!flags.json) {
                stderr.write(
                  `[${target.label}] Command failed (exit ${res.status}). Run manually:\n  ${CLAUDE_CODE_ADD_CMD}\n`
                );
                if (res.stderr) stderr.write(`${res.stderr.trim()}\n`);
              }
              clientResults.push({ client: clientId, mode: 'failed', status: res.status });
            }
          }
          continue;
        }

        const result = applyClientConfigTarget(target);
        clientResults.push({ client: clientId, ...result });
        if (!flags.json) {
          const backupNote = result.backupPath ? ` (backup: ${result.backupPath})` : '';
          stdout.write(`[${target.label}] Updated ${result.configPath}${backupNote}\n`);
        }
      }

      const gitignoreRes = appendGitignoreEntries(projectDir);
      if (!flags.json) {
        if (cleanup.deleted.length > 0) {
          stdout.write(`[clean] Deleted stray variants: ${cleanup.deleted.join(', ')}\n`);
        }
        if (cleanup.archived.length > 0) {
          stdout.write(
            `[clean] Archived ${cleanup.archived.map((a) => `${a.from} -> ${a.to}`).join(', ')}\n`
          );
        }
        stdout.write(
          refs.createdReadme
            ? `[references] Created ${refs.referencesDir} and README.txt\n`
            : `[references] Verified ${refs.referencesDir}\n`
        );
        if (gitignoreRes.changed) {
          stdout.write(
            `[gitignore] Added ${gitignoreRes.added.join(', ')} to ${gitignoreRes.path}\n`
          );
        } else {
          stdout.write(`[gitignore] ${gitignoreRes.path} already includes Praxloop entries\n`);
        }
      }

      let hookResult = null;
      let installHook = flags.hook || flags.globalHook;
      if (!installHook && isInteractive && !flags.yes && (selectedClients.includes('claude-code') || detected.includes('claude-code'))) {
        installHook = await promptYesNo({
          message: 'Install Claude Code Stop hook (.claude/hooks/praxloop-stop.mjs)? (y/N): ',
          stdin,
          stdout,
        });
      }
      if (installHook) {
        const { installClaudeStopHook } = await import('./hook.mjs');
        hookResult = installClaudeStopHook({
          projectDir,
          homeDir,
          globalHook: flags.globalHook,
        });
        if (!flags.json) {
          const hookBak = hookResult.hookBackupPath ? ` (backup: ${hookResult.hookBackupPath})` : '';
          const setBak = hookResult.settingsBackupPath
            ? ` (backup: ${hookResult.settingsBackupPath})`
            : '';
          stdout.write(`[hook] Wrote ${hookResult.hookPath}${hookBak}\n`);
          stdout.write(`[hook] Merged Stop hook into ${hookResult.settingsPath}${setBak}\n`);
        }
      }

      const { mcpUrl } = resolveRemoteUrls({ anchor: null, env });
      const handshake = await verifyInitMcpHandshake({
        mcpUrl,
        fetchImpl,
        timeoutMs: io.handshakeTimeoutMs ?? 5000,
      });
      const clientDisplay = selectedLabels.length > 0 ? selectedLabels.join(', ') : 'your client';
      const starterPrompt = `Next step: Paste into ${clientDisplay}: "Build <your idea> with Praxloop"`;

      if (flags.json) {
        stdout.write(
          JSON.stringify(
            {
              ok: true,
              clients: clientResults,
              cleanup,
              references: refs,
              gitignore: gitignoreRes,
              hook: hookResult,
              handshake,
              starter_prompt: starterPrompt,
            },
            null,
            2
          ) + '\n'
        );
      } else {
        if (handshake.ok) {
          stdout.write(
            `\nVerified live MCP handshake: ${handshake.tool_count} tools ready at ${handshake.endpoint}\n`
          );
        } else {
          stdout.write(
            `\n[warn] Could not verify live MCP handshake at ${handshake.endpoint} (${handshake.warning}); local config files were still written.\n`
          );
        }
        stdout.write(`${starterPrompt}\n`);
      }
      return 0;
    } catch (err) {
      stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  if (command === 'doctor') {
    return await runDoctorCommand({
      projectDir,
      homeDir,
      platform,
      env,
      fetchImpl,
      json: flags.json,
      stdout,
    });
  }

  if (command === 'prefs') {
    return await runPrefsCommand({
      rest,
      flags,
      homeDir,
      interactive: isInteractive,
      stdin,
      stdout,
      stderr,
    });
  }

  if (command === 'tail') {
    return await runTailCommand({
      projectDir,
      flags,
      fetchImpl,
      signal: io.signal,
      stdout,
      stderr,
    });
  }

  if (command === 'hash') {
    return await runHashCommand({
      rest,
      projectDir,
      allowExternal: flags.allowExternal,
      stdout,
      stderr,
    });
  }

  if (command === 'hook-stop') {
    const { runStopHook } = await import('./hook.mjs');
    return await runStopHook({
      stdin,
      stdout,
      stderr,
      cwd: projectDir,
      fetchImpl,
    });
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
      parsedUrl = validateEndpointUrl(rawUrl.trim());
    } catch (err) {
      stderr.write(
        `Error: Invalid live_dashboard_url in ${read.anchorPath} (${redactSecrets(err instanceof Error ? err.message : String(err), [read.anchor.project_token])})\n`
      );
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

  if (command === 'run') {
    const { runSupervisorCommand } = await import('./run.mjs');
    return await runSupervisorCommand({
      projectDir,
      homeDir,
      flags,
      env,
      platform,
      fetchImpl,
      spawnImpl: io.spawnImpl,
      spawnSyncImpl: io.spawnSyncImpl,
      now: io.now,
      tickMs: io.tickMs,
      panelRefreshMs: io.panelRefreshMs,
      pollIntervalMs: io.pollIntervalMs,
      backoffMs: io.backoffMs,
      zeroProgressBackoffsMs: io.zeroProgressBackoffsMs,
      signal: io.signal,
      interactive: isInteractive,
      stdin,
      stdout,
      stderr,
    });
  }

  if (command === 'status') {
    const read = readPraxloopAnchor(projectDir);
    if (!read.ok) {
      stderr.write(`Error: ${read.error}\n`);
      return 1;
    }
    const a = read.anchor;
    const maskedToken = maskProjectToken(a.project_token);

    if (flags.live) {
      const val = validatePraxloopAnchor(a);
      if (!val.valid) {
        const reasons = [...val.missing.map((k) => `missing ${k}`), ...val.errors];
        stderr.write(`Error: Invalid .praxloop.json (${reasons.join('; ')})\n`);
        return 1;
      }
      try {
        validateEndpointUrl(a.endpoint);
      } catch (err) {
        stderr.write(
          `Error: Invalid endpoint in .praxloop.json (${redactSecrets(err instanceof Error ? err.message : String(err), [a.project_token])})\n`
        );
        return 1;
      }

      let envelope;
      try {
        try {
          const rpcRes = await callMcpJsonRpc(
            a.endpoint,
            {
              jsonrpc: '2.0',
              id: 'status-live-report',
              method: 'tools/call',
              params: {
                name: 'get_project_report',
                arguments: { project_token: a.project_token, summary_only: true },
              },
            },
            { fetchImpl, timeoutMs: 8000 }
          );
          envelope = extractLoopEnvelopeFromMcpResult(rpcRes);
        } catch {
          const rpcRes = await callMcpJsonRpc(
            a.endpoint,
            {
              jsonrpc: '2.0',
              id: 'status-live-next',
              method: 'tools/call',
              params: {
                name: 'get_next_step',
                arguments: { project_token: a.project_token, summary_only: true },
              },
            },
            { fetchImpl, timeoutMs: 8000 }
          );
          envelope = extractLoopEnvelopeFromMcpResult(rpcRes);
        }
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err), [a.project_token]);
        stderr.write(`Error: Failed to fetch live status (${msg})\n`);
        return 1;
      }

      if (envelope?.recovery?.error_code === 'NOT_FOUND') {
        stderr.write('Error: Project token was not found on server.\n');
        return 1;
      }

      const { extractServerStateFromEnvelope } = await import('./run.mjs');
      const live = extractServerStateFromEnvelope(envelope);
      const livePayload = {
        anchor_path: read.anchorPath,
        view_id: a.view_id || null,
        domain_pack: a.domain_pack || null,
        endpoint: a.endpoint || null,
        live_dashboard_url: a.live_dashboard_url || null,
        project_token: maskedToken,
        phase: live.phase,
        cycle: live.improvement_cycle ?? live.loop_iteration ?? 1,
        infinite_loop: live.infinite_loop,
        visual_review: live.visual_review_enabled,
        active_rule_packs: live.active_rule_packs,
        checkpoints_mode: live.checkpoints_mode,
        enabled_clis: live.enabled_clis,
        cli_role_mapping: live.cli_role_mapping,
        paused: live.paused,
        runner_cooldown: live.runner_cooldown,
      };

      if (flags.json) {
        stdout.write(
          redactSecrets(JSON.stringify(livePayload, null, 2), [a.project_token]) + '\n'
        );
        return 0;
      }

      const lines = [
        `Anchor file:       ${read.anchorPath}`,
        `View ID:           ${livePayload.view_id || '(not set)'}`,
        `Project Type:      ${livePayload.domain_pack || '(not set)'}`,
        `Endpoint:          ${livePayload.endpoint || '(not set)'}`,
        `Tracker URL:       ${livePayload.live_dashboard_url || '(not set)'}`,
        `Project Token:     ${maskedToken}`,
        `phase:             ${livePayload.phase || '(unknown)'}`,
        `cycle:             ${livePayload.cycle}`,
        `infinite_loop:     ${livePayload.infinite_loop}`,
        `visual_review:     ${livePayload.visual_review}`,
        `active_rule_packs: ${livePayload.active_rule_packs.length > 0 ? livePayload.active_rule_packs.join(', ') : 'none'}`,
        `checkpoints_mode:  ${livePayload.checkpoints_mode || 'none'}`,
        `enabled_clis:      ${livePayload.enabled_clis.length > 0 ? livePayload.enabled_clis.join(', ') : 'none'}`,
        `cli_role_mapping:  ${Object.keys(livePayload.cli_role_mapping).length > 0 ? JSON.stringify(livePayload.cli_role_mapping) : '{}'}`,
        `paused:            ${livePayload.paused}`,
        `runner_cooldown:   ${livePayload.runner_cooldown ? JSON.stringify(livePayload.runner_cooldown) : 'none'}`,
      ];
      stdout.write(redactSecrets(lines.join('\n') + '\n', [a.project_token]));
      return 0;
    }

    if (flags.json) {
      stdout.write(
        JSON.stringify(
          {
            anchor_path: read.anchorPath,
            view_id: a.view_id || null,
            domain_pack: a.domain_pack || null,
            endpoint: a.endpoint || null,
            live_dashboard_url: a.live_dashboard_url || null,
            project_token: maskedToken,
          },
          null,
          2
        ) + '\n'
      );
      return 0;
    }
    stdout.write(`Anchor file:    ${read.anchorPath}\n`);
    stdout.write(`View ID:        ${typeof a.view_id === 'string' && a.view_id ? a.view_id : '(not set)'}\n`);
    stdout.write(`Project Type:   ${typeof a.domain_pack === 'string' && a.domain_pack ? a.domain_pack : '(not set)'}\n`);
    stdout.write(`Endpoint:       ${typeof a.endpoint === 'string' && a.endpoint ? a.endpoint : '(not set)'}\n`);
    stdout.write(
      `Tracker URL:    ${typeof a.live_dashboard_url === 'string' && a.live_dashboard_url ? a.live_dashboard_url : '(not set)'}\n`
    );
    stdout.write(`Project Token:  ${maskedToken}\n`);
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
      const res = await fetchImpl(PRAXLOOP_HEALTH_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      const text = await res.text();
      let summary = `HTTP ${res.status}`;
      let bodyHealthy = true;
      try {
        const json = JSON.parse(text);
        if (json && typeof json === 'object') {
          const statusStr = typeof json.status === 'string' ? json.status : 'unknown';
          const dbPart = json.db_connected === false ? ', db_connected=false' : '';
          summary = `HTTP ${res.status} (status=${statusStr}${dbPart})`;
          if (json.db_connected === false || (typeof json.status === 'string' && json.status.toLowerCase() !== 'ok')) {
            bodyHealthy = false;
          }
        }
      } catch {
        // Non-JSON response
      }
      stdout.write(`  ${PRAXLOOP_HEALTH_URL}: ${summary}\n`);
      serverOk = res.ok && bodyHealthy;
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
