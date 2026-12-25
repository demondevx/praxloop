import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotSymlink, CLI_USER_AGENT, safeJsonParse } from './config.mjs';

export const NPM_LATEST_URL = 'https://registry.npmjs.org/praxloop/latest';
export const UPDATE_CACHE_FILENAME = '.praxloop-update-check.json';
export const UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const UPDATE_NEGATIVE_CACHE_TTL_MS = 60 * 60 * 1000;
export const DEFAULT_UPDATE_TIMEOUT_MS = 1200;

const SILENT_UPDATE_COMMANDS = new Set(['', 'help', 'hash', 'hook-stop']);
const KNOWN_HINT_COMMANDS = new Set([
  'run',
  'init',
  'clean',
  'doctor',
  'prefs',
  'tail',
  'open',
  'status',
  'check',
]);
const STRICT_SEMVER_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;

export function parseStrictSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 24) return null;
  const match = STRICT_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
  ];
}

export function isNewerSemver(latest, current) {
  const a = parseStrictSemver(latest);
  const b = parseStrictSemver(current);
  if (!a || !b) return false;
  if (a[0] !== b[0]) return a[0] > b[0];
  if (a[1] !== b[1]) return a[1] > b[1];
  return a[2] > b[2];
}

export function shouldRunUpdateCheck({ command = '', flags = {}, env = {}, io = {} } = {}) {
  if (io.checkForUpdates === false) return false;
  if (flags.json || flags.version || flags.help) return false;
  if (SILENT_UPDATE_COMMANDS.has(String(command || ''))) return false;

  const noNotify = String(env.PRAXLOOP_NO_UPDATE_NOTIFIER || '').trim().toLowerCase();
  if (noNotify === '1' || noNotify === 'true') return false;

  const ciFlag = String(env.CI || '').trim().toLowerCase();
  if (ciFlag === '1' || ciFlag === 'true') return false;

  if (io.checkForUpdates === true) return true;
  if (io.fetchImpl || io.stdout || io.stderr || env.NODE_TEST_CONTEXT) return false;
  return true;
}

export function getUpdateCachePath(homeDir) {
  return path.join(homeDir, UPDATE_CACHE_FILENAME);
}

export function readUpdateCache(homeDir, nowMs = Date.now()) {
  try {
    if (!homeDir) return null;
    const cachePath = getUpdateCachePath(homeDir);
    const stat = assertNotSymlink(cachePath);
    if (!stat || !stat.isFile()) return null;
    const raw = fs.readFileSync(cachePath, 'utf8');
    if (raw.length > 4096) return null;
    const parsed = safeJsonParse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const checkedAt = Number(parsed.checked_at);
    if (!Number.isFinite(checkedAt)) return null;
    const ageMs = nowMs - checkedAt;

    if (parsed.latest_version === null) {
      const fresh = ageMs >= 0 && ageMs < UPDATE_NEGATIVE_CACHE_TTL_MS;
      return { fresh, latestVersion: null, checkedAt, negative: true };
    }

    const latestVersion =
      typeof parsed.latest_version === 'string' && parseStrictSemver(parsed.latest_version)
        ? parsed.latest_version.trim()
        : null;
    if (!latestVersion) return null;
    const fresh = ageMs >= 0 && ageMs < UPDATE_CACHE_TTL_MS;
    return { fresh, latestVersion, checkedAt, negative: false };
  } catch {
    return null;
  }
}

export function writeUpdateCache(homeDir, latestVersion, nowMs = Date.now()) {
  try {
    if (!homeDir || !parseStrictSemver(latestVersion)) return false;
    const cachePath = getUpdateCachePath(homeDir);
    assertNotSymlink(cachePath);
    const payload = JSON.stringify(
      {
        checked_at: Math.floor(nowMs),
        latest_version: latestVersion.trim(),
      },
      null,
      2
    ) + '\n';
    fs.writeFileSync(cachePath, payload, { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function writeNegativeUpdateCache(homeDir, nowMs = Date.now()) {
  try {
    if (!homeDir) return false;
    const cachePath = getUpdateCachePath(homeDir);
    assertNotSymlink(cachePath);
    const payload = JSON.stringify(
      {
        checked_at: Math.floor(nowMs),
        latest_version: null,
      },
      null,
      2
    ) + '\n';
    fs.writeFileSync(cachePath, payload, { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function checkForCliUpdateFromCache({ currentVersion, homeDir, now = () => Date.now() } = {}) {
  const safeCurrent = parseStrictSemver(currentVersion) ? currentVersion.trim() : null;
  if (!safeCurrent) {
    return {
      updateAvailable: false,
      currentVersion: currentVersion || null,
      latestVersion: null,
      fromCache: false,
      needsRefresh: false,
    };
  }
  const nowMs = typeof now === 'function' ? now() : Date.now();
  const cached = readUpdateCache(homeDir, nowMs);
  if (!cached) {
    return {
      updateAvailable: false,
      currentVersion: safeCurrent,
      latestVersion: null,
      fromCache: false,
      needsRefresh: true,
    };
  }
  if (cached.negative) {
    return {
      updateAvailable: false,
      currentVersion: safeCurrent,
      latestVersion: null,
      fromCache: cached.fresh,
      needsRefresh: !cached.fresh,
    };
  }
  return {
    updateAvailable: isNewerSemver(cached.latestVersion, safeCurrent),
    currentVersion: safeCurrent,
    latestVersion: cached.latestVersion,
    fromCache: true,
    needsRefresh: !cached.fresh,
  };
}

export function spawnBackgroundUpdateCheck({
  currentVersion,
  homeDir,
  timeoutMs = DEFAULT_UPDATE_TIMEOUT_MS,
  registryUrl = NPM_LATEST_URL,
  spawnImpl = spawn,
} = {}) {
  try {
    if (!homeDir || !parseStrictSemver(currentVersion)) return false;
    const selfPath = fileURLToPath(import.meta.url);
    const script = [
      'import { pathToFileURL } from "node:url";',
      'const mod = await import(pathToFileURL(process.env.PRAXLOOP_UPDATE_MOD).href);',
      'await mod.checkForCliUpdate({',
      '  currentVersion: process.env.PRAXLOOP_UPDATE_CUR,',
      '  homeDir: process.env.PRAXLOOP_UPDATE_HOME,',
      '  timeoutMs: Number(process.env.PRAXLOOP_UPDATE_TIMEOUT || 1200),',
      '  registryUrl: process.env.PRAXLOOP_UPDATE_URL,',
      '});',
    ].join(' ');
    const child = spawnImpl(process.execPath, ['--input-type=module', '-e', script], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: false,
      env: {
        ...process.env,
        PRAXLOOP_UPDATE_MOD: selfPath,
        PRAXLOOP_UPDATE_CUR: currentVersion.trim(),
        PRAXLOOP_UPDATE_HOME: homeDir,
        PRAXLOOP_UPDATE_TIMEOUT: String(timeoutMs),
        PRAXLOOP_UPDATE_URL: registryUrl,
      },
    });
    child?.unref?.();
    return true;
  } catch {
    return false;
  }
}

async function fetchWithTimeoutRace(fetchImpl, url, init, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return await fetchImpl(url, init);
  }
  let timer = null;
  try {
    return await Promise.race([
      fetchImpl(url, init),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Update check timed out')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkForCliUpdate({
  currentVersion,
  homeDir,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = DEFAULT_UPDATE_TIMEOUT_MS,
  registryUrl = NPM_LATEST_URL,
} = {}) {
  const safeCurrent = parseStrictSemver(currentVersion) ? currentVersion.trim() : null;
  if (!safeCurrent) {
    return { updateAvailable: false, currentVersion: currentVersion || null, latestVersion: null, fromCache: false };
  }

  const nowMs = typeof now === 'function' ? now() : Date.now();
  const cached = readUpdateCache(homeDir, nowMs);
  if (cached && cached.fresh) {
    if (cached.negative) {
      return {
        updateAvailable: false,
        currentVersion: safeCurrent,
        latestVersion: null,
        fromCache: true,
      };
    }
    return {
      updateAvailable: isNewerSemver(cached.latestVersion, safeCurrent),
      currentVersion: safeCurrent,
      latestVersion: cached.latestVersion,
      fromCache: true,
    };
  }

  try {
    const res = await fetchWithTimeoutRace(
      fetchImpl,
      registryUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': CLI_USER_AGENT,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      },
      timeoutMs
    );
    if (!res || !res.ok) {
      writeNegativeUpdateCache(homeDir, nowMs);
      return { updateAvailable: false, currentVersion: safeCurrent, latestVersion: null, fromCache: false };
    }
    const text = await res.text();
    if (!text || text.length > 65536) {
      writeNegativeUpdateCache(homeDir, nowMs);
      return { updateAvailable: false, currentVersion: safeCurrent, latestVersion: null, fromCache: false };
    }
    const data = safeJsonParse(text);
    const rawLatest = typeof data?.version === 'string' ? data.version.trim() : '';
    if (!parseStrictSemver(rawLatest)) {
      writeNegativeUpdateCache(homeDir, nowMs);
      return { updateAvailable: false, currentVersion: safeCurrent, latestVersion: null, fromCache: false };
    }

    writeUpdateCache(homeDir, rawLatest, nowMs);
    return {
      updateAvailable: isNewerSemver(rawLatest, safeCurrent),
      currentVersion: safeCurrent,
      latestVersion: rawLatest,
      fromCache: false,
    };
  } catch {
    writeNegativeUpdateCache(homeDir, nowMs);
    return { updateAvailable: false, currentVersion: safeCurrent, latestVersion: null, fromCache: false };
  }
}

export function shouldUseYellowAnsi(stream, env = {}) {
  if (!stream || !stream.isTTY) return false;
  if (env.NO_COLOR !== undefined && String(env.NO_COLOR) !== '') return false;
  if (String(env.TERM || '').trim().toLowerCase() === 'dumb') return false;
  return true;
}

export function formatUpdateWarning({
  currentVersion,
  latestVersion,
  command = '',
  useColor = false,
} = {}) {
  if (!parseStrictSemver(currentVersion) || !parseStrictSemver(latestVersion)) {
    return '';
  }
  const safeCurrent = currentVersion.trim();
  const safeLatest = latestVersion.trim();
  const safeCmd = KNOWN_HINT_COMMANDS.has(String(command || '')) ? ` ${command}` : '';
  const line1 = `Warning: Praxloop CLI update available (${safeCurrent} -> ${safeLatest})`;
  const line2 = `Run: npx --yes praxloop@latest${safeCmd} (or: npm install -g praxloop@latest)`;

  if (useColor) {
    return `\n\x1b[1;33m${line1}\x1b[0m\n\x1b[33m${line2}\x1b[0m\n`;
  }
  return `\n${line1}\n${line2}\n`;
}
