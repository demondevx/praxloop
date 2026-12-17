import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PRAXLOOP_MCP_URL = 'https://praxloop.pro/mcp';
export const PRAXLOOP_HEALTH_URL = 'https://praxloop.pro/healthz';
export const CLAUDE_CODE_ADD_ARGS = [
  'mcp',
  'add',
  '--transport',
  'http',
  '--scope',
  'user',
  'praxloop',
  PRAXLOOP_MCP_URL,
];
export const CLAUDE_CODE_ADD_CMD = `claude ${CLAUDE_CODE_ADD_ARGS.join(' ')}`;

export const SUPPORTED_CLI_BINARIES = [
  'claude',
  'codex',
  'cursor-agent',
  'agy',
  'gemini',
];

export const SUPPORTED_CLIENT_TARGETS = [
  'claude-code',
  'claude-desktop',
  'cursor',
  'antigravity',
  'codex',
  'gemini',
];

export const GITIGNORE_ENTRIES = [
  '.praxloop.json',
  '.praxloop-old.json',
  '.praxloop/',
];

export function maskProjectToken(token) {
  if (typeof token !== 'string') return '(not set)';
  const trimmed = token.trim();
  if (!trimmed) return '(not set)';
  if (trimmed.length <= 8) return '****';
  const prefix = trimmed.startsWith('pxl_') ? 'pxl_' : '';
  return `${prefix}****...${trimmed.slice(-4)}`;
}

export function readPraxloopAnchor(projectDir) {
  const anchorPath = path.join(projectDir, '.praxloop.json');
  if (!fs.existsSync(anchorPath)) {
    return {
      ok: false,
      anchorPath,
      error: `No .praxloop.json found in ${projectDir}. Start a Praxloop project first.`,
    };
  }
  let raw;
  try {
    raw = fs.readFileSync(anchorPath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      anchorPath,
      error: `Failed to read ${anchorPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      anchorPath,
      error: `Invalid JSON in ${anchorPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      anchorPath,
      error: `${anchorPath} must contain a JSON object.`,
    };
  }
  return { ok: true, anchorPath, anchor: parsed };
}

export function appendGitignoreEntries(projectDir, entries = GITIGNORE_ENTRIES) {
  const gitignorePath = path.join(projectDir, '.gitignore');
  const existed = fs.existsSync(gitignorePath);
  const existingContent = existed ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const lineEnding = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const existingLines = new Set(
    existingContent
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
  );

  const added = [];
  for (const entry of entries) {
    if (existingLines.has(entry)) continue;
    if (entry.endsWith('/') && existingLines.has(entry.slice(0, -1))) continue;
    added.push(entry);
  }

  if (added.length === 0) {
    return { path: gitignorePath, added: [], changed: false };
  }

  let next = existingContent;
  if (next.length > 0 && !next.endsWith('\n')) {
    next += lineEnding;
  }
  next += added.join(lineEnding) + lineEnding;
  fs.writeFileSync(gitignorePath, next, 'utf8');
  return { path: gitignorePath, added, changed: true };
}

export function backupFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const backupPath = `${filePath}.bak`;
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

export function mergeJsonMcpConfig(existingText, serverKey, entryObj) {
  const trimmed = typeof existingText === 'string' ? existingText.trim() : '';
  let root = {};
  if (trimmed.length > 0) {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Existing MCP config must be a JSON object.');
    }
    root = parsed;
  }

  const existingServers =
    root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? root.mcpServers
      : {};

  const next = {
    ...root,
    mcpServers: {
      ...existingServers,
      [serverKey]: entryObj,
    },
  };
  return JSON.stringify(next, null, 2) + '\n';
}

export function mergeCodexTomlConfig(existingText, mcpUrl = PRAXLOOP_MCP_URL) {
  const raw = typeof existingText === 'string' ? existingText : '';
  const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n';
  const sectionHeader = '[mcp_servers.praxloop]';
  const newSectionLines = [sectionHeader, `url = "${mcpUrl}"`];

  if (raw.trim().length === 0) {
    return newSectionLines.join(lineEnding) + lineEnding;
  }

  const lines = raw.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => line.trim() === sectionHeader);
  if (startIdx === -1) {
    let base = raw;
    if (!base.endsWith('\n')) {
      base += lineEnding;
    }
    if (!base.endsWith(`${lineEnding}${lineEnding}`)) {
      base += lineEnding;
    }
    return base + newSectionLines.join(lineEnding) + lineEnding;
  }

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }

  const updated = [
    ...lines.slice(0, startIdx),
    ...newSectionLines,
    ...lines.slice(endIdx),
  ];
  let out = updated.join(lineEnding);
  if (!out.endsWith('\n')) {
    out += lineEnding;
  }
  return out;
}

export function getClientConfigTarget(
  clientId,
  { projectDir, homeDir = os.homedir(), platform = process.platform, env = process.env, globalCursor = false }
) {
  switch (clientId) {
    case 'claude-code':
      return {
        id: 'claude-code',
        label: 'Claude Code',
        kind: 'command',
        command: 'claude',
        args: [...CLAUDE_CODE_ADD_ARGS],
        displayCommand: CLAUDE_CODE_ADD_CMD,
      };
    case 'claude-desktop': {
      let configDir;
      if (platform === 'win32') {
        configDir = path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Claude');
      } else if (platform === 'darwin') {
        configDir = path.join(homeDir, 'Library', 'Application Support', 'Claude');
      } else {
        configDir = path.join(homeDir, '.config', 'Claude');
      }
      return {
        id: 'claude-desktop',
        label: 'Claude Desktop',
        kind: 'json',
        configPath: path.join(configDir, 'claude_desktop_config.json'),
        entry: {
          command: 'npx',
          args: ['-y', 'mcp-remote', PRAXLOOP_MCP_URL],
        },
      };
    }
    case 'cursor':
      return {
        id: 'cursor',
        label: 'Cursor',
        kind: 'json',
        configPath: globalCursor
          ? path.join(homeDir, '.cursor', 'mcp.json')
          : path.join(projectDir, '.cursor', 'mcp.json'),
        entry: {
          url: PRAXLOOP_MCP_URL,
        },
      };
    case 'antigravity':
      return {
        id: 'antigravity',
        label: 'Antigravity',
        kind: 'json',
        configPath: path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
        entry: {
          serverUrl: PRAXLOOP_MCP_URL,
        },
      };
    case 'codex':
      return {
        id: 'codex',
        label: 'Codex CLI',
        kind: 'toml',
        configPath: path.join(homeDir, '.codex', 'config.toml'),
        url: PRAXLOOP_MCP_URL,
      };
    case 'gemini':
      return {
        id: 'gemini',
        label: 'Gemini CLI',
        kind: 'json',
        configPath: path.join(homeDir, '.gemini', 'settings.json'),
        entry: {
          httpUrl: PRAXLOOP_MCP_URL,
        },
      };
    default:
      throw new Error(`Unsupported client "${clientId}". Supported clients: ${SUPPORTED_CLIENT_TARGETS.join(', ')}`);
  }
}

export function findExecutableOnPath(binaryName, env = process.env, platform = process.platform) {
  const pathValue = env.PATH || env.Path || '';
  if (!pathValue) return null;
  const dirs = pathValue.split(path.delimiter).filter(Boolean);

  const extensions =
    platform === 'win32'
      ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .map((e) => e.trim())
          .filter(Boolean)
      : [''];

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidateName =
        platform === 'win32' && ext && !binaryName.toLowerCase().endsWith(ext.toLowerCase())
          ? `${binaryName}${ext}`
          : binaryName;
      const fullPath = path.join(dir, candidateName);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) continue;
        if (platform !== 'win32') {
          fs.accessSync(fullPath, fs.constants.X_OK);
        }
        return fullPath;
      } catch {
        // Ignore missing or non-executable entries
      }
    }
  }
  return null;
}

export function detectCliBinaries(env = process.env, platform = process.platform) {
  const out = {};
  for (const bin of SUPPORTED_CLI_BINARIES) {
    out[bin] = findExecutableOnPath(bin, env, platform);
  }
  return out;
}

export function detectInstalledClientTargets({
  projectDir,
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
}) {
  const bins = detectCliBinaries(env, platform);
  const detected = new Set();

  if (bins.claude) detected.add('claude-code');
  if (bins.codex || fs.existsSync(path.join(homeDir, '.codex'))) detected.add('codex');
  if (bins.gemini || fs.existsSync(path.join(homeDir, '.gemini', 'settings.json'))) {
    detected.add('gemini');
  }
  if (
    bins['cursor-agent'] ||
    fs.existsSync(path.join(projectDir, '.cursor')) ||
    fs.existsSync(path.join(homeDir, '.cursor'))
  ) {
    detected.add('cursor');
  }
  if (bins.agy || fs.existsSync(path.join(homeDir, '.gemini', 'antigravity'))) {
    detected.add('antigravity');
  }

  const desktopTarget = getClientConfigTarget('claude-desktop', { projectDir, homeDir, platform, env });
  if (fs.existsSync(path.dirname(desktopTarget.configPath))) {
    detected.add('claude-desktop');
  }

  return SUPPORTED_CLIENT_TARGETS.filter((id) => detected.has(id));
}

export function applyClientConfigTarget(target) {
  if (target.kind === 'command') {
    throw new Error('Command targets must be executed or printed via the command runner.');
  }
  fs.mkdirSync(path.dirname(target.configPath), { recursive: true });
  const existing = fs.existsSync(target.configPath) ? fs.readFileSync(target.configPath, 'utf8') : '';
  const backupPath = backupFile(target.configPath);
  const nextContent =
    target.kind === 'toml'
      ? mergeCodexTomlConfig(existing, target.url)
      : mergeJsonMcpConfig(existing, 'praxloop', target.entry);
  fs.writeFileSync(target.configPath, nextContent, 'utf8');
  return { configPath: target.configPath, backupPath };
}
