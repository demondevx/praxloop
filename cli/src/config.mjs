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
  'opencode',
];

export const SUPPORTED_CLIENT_TARGETS = [
  'claude-code',
  'claude-desktop',
  'cursor',
  'vscode',
  'antigravity',
  'codex',
  'gemini',
  'opencode',
  'windsurf',
];

export const MAX_REFERENCE_FILES = 25;
export const REFERENCE_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif'];
export const REFERENCE_VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.mkv'];
export const REFERENCE_DOC_EXTENSIONS = ['.txt', '.md', '.pdf', '.json'];
export const ALLOWED_REFERENCE_EXTENSIONS = new Set([
  ...REFERENCE_IMAGE_EXTENSIONS,
  ...REFERENCE_VIDEO_EXTENSIONS,
  ...REFERENCE_DOC_EXTENSIONS,
]);

export const GITIGNORE_ENTRIES = [
  '.praxloop.json',
  '.praxloop-old*.json',
  '.praxloop/',
];

export const ANCHOR_REQUIRED_KEYS = [
  'project_token',
  'view_id',
  'live_dashboard_url',
  'endpoint',
  'domain_pack',
];

export const PROTECTED_RULES_FILES = new Set([
  '.praxloop-rules.md',
  '.praxloop-rules.json',
]);

export const REFERENCES_README_TEXT = [
  'Praxloop Local References (.praxloop/references/)',
  '',
  'Drop up to 25 reference files in this directory anytime:',
  '  - Images: .png, .jpg, .jpeg, .webp, .gif, .svg, .avif (up to 25 MB each)',
  '  - Videos: .mp4, .webm, .mov, .mkv (up to 250 MB each)',
  '  - Docs:   .txt, .md, .pdf, .json (up to 25 MB each)',
  '',
  'Praxloop agents scan this folder locally across discovery, blueprint,',
  'visual review, and Infinite Loop cycles. Reference files are read',
  'locally on your machine only and are never uploaded to Praxloop servers.',
  '',
  'Reference assets are inspiration only. All shipped assets must be 100% original.',
  '',
].join('\n');

export const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function safeJsonParse(raw) {
  return JSON.parse(raw, (key, value) => {
    if (FORBIDDEN_JSON_KEYS.has(key)) {
      return undefined;
    }
    return value;
  });
}

export function assertNotSymlink(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to operate on symbolic link: ${targetPath}`);
    }
    return stat;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export function validateEndpointUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl ?? '').trim());
  } catch {
    throw new Error('Invalid URL.');
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';

  if (url.protocol === 'http:') {
    if (!isLoopback) {
      throw new Error(`Insecure http endpoint rejected for non-loopback host "${host}". Use https.`);
    }
  } else if (url.protocol !== 'https:') {
    throw new Error(`Unsupported endpoint protocol: ${url.protocol}`);
  }

  if (
    host === '0.0.0.0' ||
    host === '::' ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host.startsWith('::ffff:169.254.') ||
    host === '::ffff:0.0.0.0'
  ) {
    throw new Error(`Rejected restricted or link-local endpoint host "${host}".`);
  }

  return url;
}

export function redactSecrets(text, knownSecrets = []) {
  let out = typeof text === 'string' ? text : String(text ?? '');
  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.trim().length > 0) {
      out = out.split(secret.trim()).join('pxl_***');
    }
  }
  return out.replace(/pxl_[A-Za-z0-9_-]{6,}/g, 'pxl_***');
}

export function maskProjectToken(token) {
  if (typeof token !== 'string') return '(not set)';
  const trimmed = token.trim();
  if (!trimmed) return '(not set)';
  if (trimmed.length <= 8) return '****';
  const prefix = trimmed.startsWith('pxl_') ? 'pxl_' : '';
  return `${prefix}****...${trimmed.slice(-4)}`;
}

export function validatePraxloopAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) {
    return { valid: false, missing: [...ANCHOR_REQUIRED_KEYS], errors: ['Anchor must be a JSON object.'] };
  }
  const missing = [];
  const errors = [];
  for (const key of ANCHOR_REQUIRED_KEYS) {
    const val = anchor[key];
    if (typeof val !== 'string' || val.trim().length === 0) {
      missing.push(key);
    }
  }
  for (const urlKey of ['endpoint', 'live_dashboard_url']) {
    const val = anchor[urlKey];
    if (typeof val === 'string' && val.trim().length > 0) {
      try {
        const parsed = new URL(val.trim());
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          errors.push(`${urlKey} must use http or https.`);
        }
      } catch {
        errors.push(`${urlKey} is not a valid URL.`);
      }
    }
  }
  return {
    valid: missing.length === 0 && errors.length === 0,
    missing,
    errors,
  };
}

export function readPraxloopAnchor(projectDir) {
  const anchorPath = path.join(projectDir, '.praxloop.json');
  let stat;
  try {
    stat = fs.lstatSync(anchorPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        ok: false,
        anchorPath,
        error: `No .praxloop.json found in ${projectDir}. Start a Praxloop project first.`,
      };
    }
    return {
      ok: false,
      anchorPath,
      error: `Failed to inspect ${anchorPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return {
      ok: false,
      anchorPath,
      error: `${anchorPath} must be a regular file (symlinks are not allowed).`,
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
    parsed = safeJsonParse(raw);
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

export function isOldAnchorFileName(name) {
  return /^\.praxloop-old.*\.json$/i.test(name);
}

export function isUnrelatedPraxloopVariantName(name) {
  if (!/^\.praxloop.*\.json$/i.test(name)) return false;
  if (name === '.praxloop.json') return false;
  if (PROTECTED_RULES_FILES.has(name)) return false;
  if (isOldAnchorFileName(name)) return false;
  return true;
}

export function getNextArchivedConfigName(historyDir, reserved = new Set()) {
  let existingNames = new Set();
  try {
    existingNames = new Set(fs.readdirSync(historyDir));
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      throw err;
    }
  }
  for (let idx = 0; idx < 10_000; idx++) {
    const candidate = idx === 0 ? '.praxloop-old.json' : `.praxloop-old${idx}.json`;
    if (reserved.has(candidate) || existingNames.has(candidate)) continue;
    reserved.add(candidate);
    return candidate;
  }
  throw new Error('Unable to allocate an unused .praxloop-old archive filename.');
}

function moveFileSafely(srcPath, destPath) {
  try {
    fs.renameSync(srcPath, destPath);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.copyFileSync(srcPath, destPath);
      fs.unlinkSync(srcPath);
    } else {
      throw err;
    }
  }
}

export function cleanPraxloopConfigs(projectDir, options = {}) {
  const archiveActive = Boolean(options.archiveActive);
  const historyDir = path.join(projectDir, '.praxloop', 'confighistory');
  const deleted = [];
  const archived = [];

  if (!fs.existsSync(projectDir)) {
    return { deleted, archived, historyDir };
  }

  const entries = fs.readdirSync(projectDir, { withFileTypes: true });
  const unrelatedFiles = [];
  const oldFiles = [];
  let hasActive = false;

  for (const entry of entries) {
    const name = entry.name;
    if (PROTECTED_RULES_FILES.has(name)) continue;
    const isSymlink = entry.isSymbolicLink();
    if (!entry.isFile() && !isSymlink) continue;

    if (isSymlink) {
      if (
        (archiveActive && name === '.praxloop.json') ||
        isOldAnchorFileName(name) ||
        isUnrelatedPraxloopVariantName(name)
      ) {
        fs.unlinkSync(path.join(projectDir, name));
        deleted.push(name);
      }
      continue;
    }

    if (name === '.praxloop.json') {
      hasActive = true;
      continue;
    }
    if (isOldAnchorFileName(name)) {
      oldFiles.push(name);
      continue;
    }
    if (isUnrelatedPraxloopVariantName(name)) {
      unrelatedFiles.push(name);
    }
  }

  for (const name of unrelatedFiles.sort()) {
    fs.unlinkSync(path.join(projectDir, name));
    deleted.push(name);
  }

  const toArchive = [];
  if (archiveActive && hasActive) {
    toArchive.push('.praxloop.json');
  }
  for (const name of oldFiles.sort()) {
    toArchive.push(name);
  }

  if (toArchive.length > 0) {
    assertNotSymlink(path.join(projectDir, '.praxloop'));
    assertNotSymlink(historyDir);
    fs.mkdirSync(historyDir, { recursive: true });
    const reserved = new Set();
    for (const name of toArchive) {
      const targetName = getNextArchivedConfigName(historyDir, reserved);
      const srcPath = path.join(projectDir, name);
      const destPath = path.join(historyDir, targetName);
      assertNotSymlink(srcPath);
      assertNotSymlink(destPath);
      moveFileSafely(srcPath, destPath);
      archived.push({ from: name, to: path.posix.join('.praxloop', 'confighistory', targetName) });
    }
  }

  return { deleted, archived, historyDir };
}

export function ensureReferencesDir(projectDir) {
  const praxloopDir = path.join(projectDir, '.praxloop');
  const referencesDir = path.join(praxloopDir, 'references');
  const readmePath = path.join(referencesDir, 'README.txt');

  const praxloopStat = assertNotSymlink(praxloopDir);
  if (praxloopStat && !praxloopStat.isDirectory()) {
    throw new Error(`${praxloopDir} exists and is not a directory.`);
  }
  const refsStat = assertNotSymlink(referencesDir);
  if (refsStat && !refsStat.isDirectory()) {
    throw new Error(`${referencesDir} exists and is not a directory.`);
  }
  const readmeStat = assertNotSymlink(readmePath);

  const dirExisted = Boolean(refsStat);
  fs.mkdirSync(referencesDir, { recursive: true });
  let createdReadme = false;
  if (!readmeStat) {
    fs.writeFileSync(readmePath, REFERENCES_README_TEXT, 'utf8');
    createdReadme = true;
  }
  return {
    referencesDir,
    readmePath,
    createdDir: !dirExisted,
    createdReadme,
  };
}

export function inspectPraxloopConfigHygiene(projectDir) {
  const rootVariants = [];
  const rootOldFiles = [];
  let hasActiveAnchor = false;
  let hasRulesMd = false;
  let hasRulesJson = false;

  if (fs.existsSync(projectDir)) {
    for (const entry of fs.readdirSync(projectDir, { withFileTypes: true })) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      if (entry.name === '.praxloop.json') hasActiveAnchor = true;
      else if (entry.name === '.praxloop-rules.md') hasRulesMd = true;
      else if (entry.name === '.praxloop-rules.json') hasRulesJson = true;
      else if (isOldAnchorFileName(entry.name)) rootOldFiles.push(entry.name);
      else if (isUnrelatedPraxloopVariantName(entry.name)) rootVariants.push(entry.name);
    }
  }

  const historyDir = path.join(projectDir, '.praxloop', 'confighistory');
  const historyFiles = fs.existsSync(historyDir)
    ? fs
        .readdirSync(historyDir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .sort()
    : [];

  const referencesDir = path.join(projectDir, '.praxloop', 'references');
  const referencesReadme = path.join(referencesDir, 'README.txt');
  const referencesExists = fs.existsSync(referencesDir);
  const referencesReadmeExists = fs.existsSync(referencesReadme);
  const referenceImageCount = referencesExists
    ? fs
        .readdirSync(referencesDir, { withFileTypes: true })
        .filter((e) => {
          if (!e.isFile()) return false;
          if (e.name.toLowerCase() === 'readme.txt') return false;
          const ext = path.extname(e.name).toLowerCase();
          return ALLOWED_REFERENCE_EXTENSIONS.has(ext);
        }).length
    : 0;

  const gitignorePath = path.join(projectDir, '.gitignore');
  const gitignoreExists = fs.existsSync(gitignorePath);
  const gitignoreLines = new Set(
    gitignoreExists
      ? fs
          .readFileSync(gitignorePath, 'utf8')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length > 0 && !l.startsWith('#'))
      : []
  );
  const missingGitignoreEntries = GITIGNORE_ENTRIES.filter((entry) => {
    if (gitignoreLines.has(entry)) return false;
    if (entry.endsWith('/') && gitignoreLines.has(entry.slice(0, -1))) return false;
    return true;
  });

  return {
    hasActiveAnchor,
    hasRulesMd,
    hasRulesJson,
    rootVariants: rootVariants.sort(),
    rootOldFiles: rootOldFiles.sort(),
    historyDir,
    historyDirExists: fs.existsSync(historyDir),
    historyFiles,
    referencesDir,
    referencesExists,
    referencesReadmeExists,
    referenceImageCount,
    referenceCount: referenceImageCount,
    gitignorePath,
    gitignoreExists,
    missingGitignoreEntries,
  };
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

export function backupFile(filePath, { mode = 0o600 } = {}) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const backupPath = `${filePath}.bak`;
  assertNotSymlink(filePath);
  assertNotSymlink(backupPath);
  fs.copyFileSync(filePath, backupPath);
  try {
    fs.chmodSync(backupPath, mode);
  } catch {
    // Best-effort on Windows
  }
  return backupPath;
}

export function mergeJsonMcpConfig(
  existingText,
  serverKey,
  entryObj,
  { rootKey = 'mcpServers' } = {}
) {
  if (FORBIDDEN_JSON_KEYS.has(rootKey) || FORBIDDEN_JSON_KEYS.has(serverKey)) {
    throw new Error('Forbidden JSON config key.');
  }
  const trimmed = typeof existingText === 'string' ? existingText.trim() : '';
  let root = {};
  if (trimmed.length > 0) {
    const parsed = safeJsonParse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Existing MCP config must be a JSON object.');
    }
    root = parsed;
  }

  const existingServers =
    root[rootKey] && typeof root[rootKey] === 'object' && !Array.isArray(root[rootKey])
      ? root[rootKey]
      : {};

  const next = {
    ...root,
    [rootKey]: {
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
    case 'vscode':
      return {
        id: 'vscode',
        label: 'VS Code',
        kind: 'json',
        rootKey: 'servers',
        configPath: path.join(projectDir, '.vscode', 'mcp.json'),
        entry: {
          type: 'http',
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
        rootKey: 'mcpServers',
        configPath: path.join(homeDir, '.gemini', 'settings.json'),
        entry: {
          httpUrl: PRAXLOOP_MCP_URL,
        },
      };
    case 'opencode':
      return {
        id: 'opencode',
        label: 'OpenCode',
        kind: 'json',
        rootKey: 'mcp',
        configPath: path.join(homeDir, '.config', 'opencode', 'opencode.json'),
        entry: {
          type: 'remote',
          url: PRAXLOOP_MCP_URL,
          enabled: true,
        },
      };
    case 'windsurf':
      return {
        id: 'windsurf',
        label: 'Windsurf',
        kind: 'json',
        rootKey: 'mcpServers',
        configPath: path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
        entry: {
          serverUrl: PRAXLOOP_MCP_URL,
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

const cliBinariesCache = new Map();
const MAX_CLI_BINARIES_CACHE = 16;

export function clearDetectCliBinariesCache() {
  cliBinariesCache.clear();
}

export function detectCliBinaries(env = process.env, platform = process.platform) {
  const pathVal = env?.PATH || env?.Path || '';
  const pathextVal = platform === 'win32' ? env?.PATHEXT || '' : '';
  const cacheKey = `${platform}\0${pathVal}\0${pathextVal}`;
  const cached = cliBinariesCache.get(cacheKey);
  if (cached) {
    return { ...cached };
  }
  const out = {};
  for (const bin of SUPPORTED_CLI_BINARIES) {
    out[bin] = findExecutableOnPath(bin, env, platform);
  }
  if (cliBinariesCache.size >= MAX_CLI_BINARIES_CACHE) {
    const oldestKey = cliBinariesCache.keys().next().value;
    if (oldestKey !== undefined) {
      cliBinariesCache.delete(oldestKey);
    }
  }
  cliBinariesCache.set(cacheKey, { ...out });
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

  if (bins.claude || fs.existsSync(path.join(homeDir, '.claude')) || fs.existsSync(path.join(projectDir, '.claude'))) {
    detected.add('claude-code');
  }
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
  const vscodeUserDir =
    platform === 'win32'
      ? path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Code', 'User')
      : platform === 'darwin'
        ? path.join(homeDir, 'Library', 'Application Support', 'Code', 'User')
        : path.join(homeDir, '.config', 'Code', 'User');
  if (
    fs.existsSync(path.join(projectDir, '.vscode')) ||
    fs.existsSync(path.join(homeDir, '.vscode')) ||
    fs.existsSync(vscodeUserDir)
  ) {
    detected.add('vscode');
  }
  if (bins.agy || fs.existsSync(path.join(homeDir, '.gemini', 'antigravity'))) {
    detected.add('antigravity');
  }
  if (bins.opencode || fs.existsSync(path.join(homeDir, '.config', 'opencode'))) {
    detected.add('opencode');
  }
  if (fs.existsSync(path.join(homeDir, '.codeium', 'windsurf'))) {
    detected.add('windsurf');
  }

  const desktopTarget = getClientConfigTarget('claude-desktop', { projectDir, homeDir, platform, env });
  if (fs.existsSync(path.dirname(desktopTarget.configPath))) {
    detected.add('claude-desktop');
  }

  return SUPPORTED_CLIENT_TARGETS.filter((id) => detected.has(id));
}

function mapCliBinaryToClientTargetId(cli) {
  switch (cli) {
    case 'claude':
      return 'claude-code';
    case 'cursor-agent':
      return 'cursor';
    case 'agy':
      return 'antigravity';
    case 'codex':
      return 'codex';
    case 'gemini':
      return 'gemini';
    case 'opencode':
      return 'opencode';
    default:
      return null;
  }
}

export function isClientConfiguredForCli(
  cli,
  { projectDir, homeDir = os.homedir(), platform = process.platform, env = process.env, globalCursor = false } = {}
) {
  const targetId = mapCliBinaryToClientTargetId(cli);
  if (!targetId) {
    return { configured: false, clientId: null, configPath: null };
  }

  if (targetId === 'claude-code') {
    const candidates = [
      path.join(projectDir, '.mcp.json'),
      path.join(homeDir, '.claude.json'),
    ];
    for (const cfgPath of candidates) {
      try {
        if (!fs.existsSync(cfgPath)) continue;
        const parsed = safeJsonParse(fs.readFileSync(cfgPath, 'utf8'));
        if (parsed?.mcpServers?.praxloop) {
          return { configured: true, clientId: targetId, configPath: cfgPath };
        }
        if (parsed?.projects && typeof parsed.projects === 'object') {
          for (const projEntry of Object.values(parsed.projects)) {
            if (projEntry && typeof projEntry === 'object' && projEntry.mcpServers?.praxloop) {
              return { configured: true, clientId: targetId, configPath: cfgPath };
            }
          }
        }
      } catch {
        // Ignore unreadable/malformed config
      }
    }
    return { configured: false, clientId: targetId, configPath: path.join(homeDir, '.claude.json') };
  }

  const target = getClientConfigTarget(targetId, { projectDir, homeDir, platform, env, globalCursor });
  const pathsToCheck = [target.configPath];
  if (targetId === 'cursor' && !globalCursor) {
    pathsToCheck.push(path.join(homeDir, '.cursor', 'mcp.json'));
  }

  for (const cfgPath of pathsToCheck) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const raw = fs.readFileSync(cfgPath, 'utf8');
      if (target.kind === 'toml') {
        if (/^\s*\[mcp_servers\.praxloop\]\s*$/m.test(raw)) {
          return { configured: true, clientId: targetId, configPath: cfgPath };
        }
      } else {
        const parsed = safeJsonParse(raw);
        const rootKey = target.rootKey || 'mcpServers';
        if (parsed && typeof parsed === 'object' && parsed[rootKey]?.praxloop) {
          return { configured: true, clientId: targetId, configPath: cfgPath };
        }
      }
    } catch {
      // Ignore unreadable/malformed config
    }
  }

  return { configured: false, clientId: targetId, configPath: target.configPath };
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
      : mergeJsonMcpConfig(existing, 'praxloop', target.entry, {
          rootKey: target.rootKey || 'mcpServers',
        });
  fs.writeFileSync(target.configPath, nextContent, 'utf8');
  return { configPath: target.configPath, backupPath };
}

export function parseSseJsonRpcResponse(text, expectedId) {
  const blocks = text.split(/\r?\n\r?\n/);
  const parsedMessages = [];
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\n').trim();
    if (!payload) continue;
    try {
      const obj = JSON.parse(payload);
      if (obj && typeof obj === 'object') {
        parsedMessages.push(obj);
      }
    } catch {
      // Ignore non-JSON SSE frames
    }
  }
  if (expectedId !== undefined) {
    const matched = parsedMessages.find((m) => m.id === expectedId);
    if (matched) return matched;
  }
  return parsedMessages[parsedMessages.length - 1] ?? null;
}

export const CLI_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.7.0';
  } catch {
    return '0.7.0';
  }
})();
export const CLI_USER_AGENT = `praxloop-cli/${CLI_VERSION}`;

export async function callMcpJsonRpc(
  endpoint,
  rpcBody,
  { fetchImpl = globalThis.fetch, timeoutMs = 5000, userAgent = CLI_USER_AGENT } = {}
) {
  const url = validateEndpointUrl(endpoint);
  const res = await fetchImpl(url.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': userAgent,
    },
    body: JSON.stringify(rpcBody),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`MCP endpoint returned HTTP ${res.status}`);
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/event-stream')) {
    const parsed = parseSseJsonRpcResponse(text, rpcBody.id);
    if (!parsed) {
      throw new Error('MCP SSE response did not contain a valid JSON-RPC payload.');
    }
    return parsed;
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  return JSON.parse(trimmed);
}

export function extractLoopEnvelopeFromMcpResult(rpcResponse) {
  if (!rpcResponse || typeof rpcResponse !== 'object') {
    throw new Error('Empty MCP JSON-RPC response.');
  }
  if (rpcResponse.error) {
    const msg = typeof rpcResponse.error.message === 'string' ? rpcResponse.error.message : 'MCP RPC error';
    throw new Error(msg);
  }
  const result = rpcResponse.result;
  if (!result || typeof result !== 'object') {
    throw new Error('MCP JSON-RPC response is missing result.');
  }
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  if (Array.isArray(result.content)) {
    const textItem = result.content.find((item) => item && item.type === 'text' && typeof item.text === 'string');
    if (textItem) {
      return JSON.parse(textItem.text);
    }
  }
  throw new Error('MCP tool result contained neither structuredContent nor JSON text.');
}
