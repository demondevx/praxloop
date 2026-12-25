#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const EXPECTED_SERVER_VERSION = '1.9.0';
const EXPECTED_CLI_VERSION = '0.7.0';
const EXPECTED_MCP_URL = 'https://praxloop.pro/mcp';

const FORBIDDEN_UNICODE_RE = /[\u2013\u2014\u2018\u2019\u201c\u201d]|\p{Extended_Pictographic}/u;
const INTERNAL_LEAK_TERMS = [
  'Supa' + 'base',
  'Driz' + 'zle',
  'Ho' + 'no',
  'Post' + 'greSQL',
  'Post' + 'gres',
  'P' + 'M2',
  'Con' + 'tabo',
  'L1' + '-L5',
  'anti' + '-slop',
  'ed25519' + '.key',
  'C:\\Users\\' + 'demon',
  '/home/' + 'praxloop',
];
const REAL_TOKEN_RE = new RegExp('pxl_[A-Za-z0-9_' + '-]{16,}');
const TEXT_EXTENSIONS = new Set(['.md', '.yml', '.yaml', '.json', '.mjs']);

const errors = [];
const checks = [];

function fail(msg) {
  errors.push(msg);
}

function pass(msg) {
  checks.push(msg);
}

function readJson(relPath) {
  const fullPath = path.join(REPO_ROOT, relPath);
  try {
    return JSON.parse(readFileSync(fullPath, 'utf8'));
  } catch (err) {
    fail(`Invalid JSON in ${relPath}: ${err.message}`);
    return null;
  }
}

function parseSemver(version) {
  const match = String(version).trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function checkManifests() {
  const cliPkg = readJson('cli/package.json');
  if (cliPkg) {
    if (cliPkg.version !== EXPECTED_CLI_VERSION) {
      fail(`cli/package.json version must be ${EXPECTED_CLI_VERSION}, got ${cliPkg.version}`);
    }
    const deps = Object.keys(cliPkg.dependencies || {});
    const optDeps = Object.keys(cliPkg.optionalDependencies || {});
    const peerDeps = Object.keys(cliPkg.peerDependencies || {});
    if (deps.length || optDeps.length || peerDeps.length) {
      fail('cli/package.json must have zero external runtime/optional/peer dependencies');
    }
  }

  const serverJson = readJson('server.json');
  if (serverJson && serverJson.version !== EXPECTED_SERVER_VERSION) {
    fail(`server.json version must be ${EXPECTED_SERVER_VERSION}, got ${serverJson.version}`);
  }

  const antigravityPlugin = readJson('.antigravity-plugin/plugin.json');
  if (antigravityPlugin && antigravityPlugin.version !== EXPECTED_SERVER_VERSION) {
    fail(`.antigravity-plugin/plugin.json version must be ${EXPECTED_SERVER_VERSION}, got ${antigravityPlugin.version}`);
  }

  const claudePlugin = readJson('.claude-plugin/plugin.json');
  if (claudePlugin && claudePlugin.version !== EXPECTED_SERVER_VERSION) {
    fail(`.claude-plugin/plugin.json version must be ${EXPECTED_SERVER_VERSION}, got ${claudePlugin.version}`);
  }

  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  if (claudeMarket) {
    const pluginVersion = claudeMarket.plugins?.[0]?.version;
    if (pluginVersion !== EXPECTED_SERVER_VERSION) {
      fail(`.claude-plugin/marketplace.json plugins[0].version must be ${EXPECTED_SERVER_VERSION}, got ${pluginVersion}`);
    }
  }

  const agentsMarket = readJson('.agents/plugins/marketplace.json');
  if (agentsMarket) {
    const pluginVersion = agentsMarket.plugins?.[0]?.version;
    if (pluginVersion !== EXPECTED_SERVER_VERSION) {
      fail(`.agents/plugins/marketplace.json plugins[0].version must be ${EXPECTED_SERVER_VERSION}, got ${pluginVersion}`);
    }
  }

  const mcpConfig = readJson('mcp_config.json');
  if (mcpConfig) {
    const entry = mcpConfig.mcpServers?.praxloop;
    if (!entry || entry.serverUrl !== EXPECTED_MCP_URL || Object.prototype.hasOwnProperty.call(entry, 'url')) {
      fail(`mcp_config.json must define mcpServers.praxloop.serverUrl = "${EXPECTED_MCP_URL}" without legacy "url" key`);
    }
  }

  const dotMcp = readJson('.mcp.json');
  if (dotMcp) {
    const entry = dotMcp.mcpServers?.praxloop;
    if (!entry || entry.url !== EXPECTED_MCP_URL) {
      fail(`.mcp.json must define mcpServers.praxloop.url = "${EXPECTED_MCP_URL}"`);
    }
  }

  pass('Manifest versions, zero-dependency constraint, and MCP endpoint configs verified');
}

function checkChangelog() {
  const raw = readFileSync(path.join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');
  const serverTags = [];
  const cliTags = [];
  for (const line of raw.split(/\r?\n/)) {
    const serverMatch = line.match(/^##\s+\[(v\d+\.\d+\.\d+)\]/);
    if (serverMatch) {
      serverTags.push(serverMatch[1]);
      continue;
    }
    const cliMatch = line.match(/^##\s+\[(?:CLI\s+)?(\d+\.\d+\.\d+)\]/);
    if (cliMatch) {
      cliTags.push(cliMatch[1]);
    }
  }

  if (serverTags[0] !== `v${EXPECTED_SERVER_VERSION}`) {
    fail(`CHANGELOG.md top server release heading must be [v${EXPECTED_SERVER_VERSION}], got ${serverTags[0]}`);
  }

  const seenServer = new Set();
  for (let i = 0; i < serverTags.length; i += 1) {
    const tag = serverTags[i];
    if (seenServer.has(tag)) {
      fail(`CHANGELOG.md contains duplicate server heading [${tag}]`);
    }
    seenServer.add(tag);
    if (i > 0) {
      const prev = parseSemver(serverTags[i - 1]);
      const curr = parseSemver(tag);
      if (!prev || !curr || compareSemver(prev, curr) <= 0) {
        fail(`CHANGELOG.md server headings are not strictly descending: [${serverTags[i - 1]}] before [${tag}]`);
      }
    }
  }

  const seenCli = new Set();
  for (let i = 0; i < cliTags.length; i += 1) {
    const tag = cliTags[i];
    if (seenCli.has(tag)) {
      fail(`CHANGELOG.md contains duplicate CLI heading [${tag}]`);
    }
    seenCli.add(tag);
    if (i > 0) {
      const prev = parseSemver(cliTags[i - 1]);
      const curr = parseSemver(tag);
      if (!prev || !curr || compareSemver(prev, curr) <= 0) {
        fail(`CHANGELOG.md CLI headings are not strictly descending: [${cliTags[i - 1]}] before [${tag}]`);
      }
    }
  }

  pass('CHANGELOG.md heading ordering and uniqueness verified');
}

function checkReadmeAndCommands() {
  const readme = readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const introIdx = readme.indexOf('Praxloop is a free hosted MCP server');
  if (introIdx === -1) {
    fail('README.md missing expected intro sentence');
  } else {
    const headerSlice = readme.slice(0, introIdx);
    const imgCount = (headerSlice.match(/<img\b/gi) || []).length;
    if (imgCount !== 6) {
      fail(`README.md top header must keep 6 <img> tags (logo + 5 badges), found ${imgCount}`);
    }
  }

  const requiredButtons = [
    'btn-live-demo.svg',
    'btn-install-cursor.svg',
    'btn-install-vscode.svg',
    'btn-install-vscode-insiders.svg',
  ];
  for (const btn of requiredButtons) {
    if (!readme.includes(btn)) {
      fail(`README.md missing required button asset ${btn}`);
    }
  }

  for (const videoId of ['r1L3QqOOeCY', 'ted1KPFi3h4']) {
    if (!readme.includes(videoId)) {
      fail(`README.md missing required YouTube video ${videoId}`);
    }
  }

  const commandsMd = readFileSync(path.join(REPO_ROOT, 'commands.md'), 'utf8');
  if (commandsMd.includes('"mcpServers"') || commandsMd.includes('mcp_config.json')) {
    fail('commands.md must stay commands-only without mcpServers or mcp_config.json blocks');
  }

  pass('README.md layout invariants and commands.md boundary verified');
}

function walkFiles(dirPath, collected = []) {
  for (const entry of readdirSync(dirPath)) {
    if (entry === '.git' || entry === 'node_modules') continue;
    const fullPath = path.join(dirPath, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      walkFiles(fullPath, collected);
    } else if (TEXT_EXTENSIONS.has(path.extname(entry))) {
      collected.push(fullPath);
    }
  }
  return collected;
}

function checkTextHygiene() {
  const files = walkFiles(REPO_ROOT);
  const leakPatterns = INTERNAL_LEAK_TERMS.map((term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const needsBoundary = /^[A-Za-z0-9]/.test(term) && /[A-Za-z0-9]$/.test(term);
    return {
      term,
      re: new RegExp(needsBoundary ? `\\b${escaped}\\b` : escaped, 'i'),
    };
  });

  for (const fullPath of files) {
    const relPath = path.relative(REPO_ROOT, fullPath).replace(/\\/g, '/');
    const content = readFileSync(fullPath, 'utf8');

    const uniMatch = content.match(FORBIDDEN_UNICODE_RE);
    if (uniMatch) {
      fail(`Forbidden typography/emoji character in ${relPath}: U+${uniMatch[0].codePointAt(0).toString(16).toUpperCase()}`);
    }

    if (relPath === 'scripts/verify-repo-hygiene.mjs') {
      continue;
    }

    for (const { term, re } of leakPatterns) {
      if (re.test(content)) {
        fail(`Internal/private term "${term}" leaked in ${relPath}`);
      }
    }

    if (!relPath.startsWith('cli/test/') && REAL_TOKEN_RE.test(content)) {
      fail(`Potential real pxl_ token found in ${relPath}`);
    }
  }

  pass(`Public copy and privacy hygiene verified across ${files.length} files`);
}

checkManifests();
checkChangelog();
checkReadmeAndCommands();
checkTextHygiene();

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`[FAIL] ${err}`);
  }
  process.exit(1);
}

for (const ok of checks) {
  console.log(`[PASS] ${ok}`);
}
