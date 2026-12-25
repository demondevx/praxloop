import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import {
  assertNotSymlink,
  callMcpJsonRpc,
  detectCliBinaries,
  extractLoopEnvelopeFromMcpResult,
  findExecutableOnPath,
  isClientConfiguredForCli,
  readPraxloopAnchor,
  redactSecrets,
  SUPPORTED_CLI_BINARIES,
  validateEndpointUrl,
  validatePraxloopAnchor,
} from './config.mjs';

export const DEFAULT_RETRY_MINUTES = 15;
export const DEFAULT_MAX_FAILURES = 3;
export const RESET_SAFETY_BUFFER_MS = 60_000;
export const COOLDOWN_POLL_INTERVAL_MS = 60_000;
export const COOLDOWN_TICK_MS = 1_000;
export const PANEL_REFRESH_MS = 1_000;
export const PRODUCTION_COMPLETE_STAR_NOTE =
  'Build verified. If Praxloop saved you time, a star on https://github.com/demondevx/praxloop helps other developers find it.';

const NORMAL_MODE_STOP_PHASES = new Set([
  'PRODUCTION_COMPLETE',
  'AWAITING_USER_SETUP',
  'AWAITING_BLUEPRINT_APPROVAL',
  'AWAITING_USER_ACCEPTANCE',
  'AWAITING_CREDENTIALS',
]);

const EXPLICIT_RATE_LIMIT_PATTERNS = [
  /hit (?:your|the) (?:usage |rate )?limit/i,
  /you(?:'ve| have) hit (?:your|the) limit/i,
  /usage[ _-]?limit(?:s)?(?: reached| exceeded)?/i,
  /rate_limit_exceeded/i,
  /usage_limit_reached/i,
  /RESOURCE_EXHAUSTED/,
  /quota(?: has been)? exceeded/i,
  /exceeded your (?:current )?quota/i,
  /too many requests/i,
  /429 Too Many Requests/i,
  /\bHTTP\s+429\b/i,
  /\bstatus(?:\s+code)?[:=]?\s*429\b/i,
  /out of extra usage/i,
  /\bresets?\s+(?:at\s+)?(?:\d|in\s+\d)/i,
  /\btry again in\s+\d/i,
];

const GENERAL_RATE_LIMIT_PATTERNS = [
  ...EXPLICIT_RATE_LIMIT_PATTERNS,
  /\brate[ -]?limit(?:ed| reached| exceeded)?\b/i,
];

const CONTEXT_OR_TURN_LIMIT_PATTERNS = [
  /prompt is too long/i,
  /context_length_exceeded/i,
  /maximum context length/i,
  /context window(?: limit)? (?:exceeded|reached|full)/i,
  /exceeded (?:the )?(?:model(?:'s)? )?context window/i,
  /reached the maximum number of turns/i,
  /max(?:imum)? turns? (?:reached|exceeded)/i,
  /exceeded max(?:imum)? turns/i,
  /conversation is too long/i,
];

function tailWindow(text, maxChars = 8192, maxLines = 60) {
  const str = typeof text === 'string' ? text : '';
  const sliced = str.length > maxChars ? str.slice(-maxChars) : str;
  const lines = sliced.split(/\r?\n/);
  if (lines.length > maxLines) {
    return lines.slice(-maxLines).join('\n');
  }
  return sliced;
}

export function extractServerStateFromEnvelope(envelope) {
  const snap = envelope?.state_snapshot || {};
  const enabledClis = Array.isArray(snap.enabled_clis)
    ? snap.enabled_clis.filter((c) => SUPPORTED_CLI_BINARIES.includes(c))
    : [];
  const detectedClis = Array.isArray(snap.detected_clis)
    ? snap.detected_clis.filter((c) => SUPPORTED_CLI_BINARIES.includes(c))
    : [];
  const roleMap =
    snap.cli_role_mapping && typeof snap.cli_role_mapping === 'object' && !Array.isArray(snap.cli_role_mapping)
      ? { ...snap.cli_role_mapping }
      : {};

  return {
    project_name: typeof snap.project_name === 'string' ? snap.project_name : null,
    domain_pack: typeof snap.domain_pack === 'string' ? snap.domain_pack : null,
    client_name: typeof snap.client_name === 'string' ? snap.client_name : null,
    client_environment: typeof snap.client_environment === 'string' ? snap.client_environment : null,
    milestones_passed: typeof snap.milestones_passed === 'number' ? snap.milestones_passed : null,
    milestones_total: typeof snap.milestones_total === 'number' ? snap.milestones_total : null,
    phase: typeof envelope?.phase === 'string' ? envelope.phase : null,
    loop_status: typeof envelope?.loop_status === 'string' ? envelope.loop_status : null,
    loop_iteration: typeof snap.loop_iteration === 'number' ? snap.loop_iteration : 0,
    accepted_iteration: typeof snap.accepted_iteration === 'number' ? snap.accepted_iteration : null,
    improvement_cycle: typeof snap.improvement_cycle === 'number' ? snap.improvement_cycle : null,
    current_milestone: typeof snap.current_milestone === 'string' ? snap.current_milestone : null,
    enabled_clis: enabledClis,
    detected_clis: detectedClis,
    cli_role_mapping: roleMap,
    cli_auto_approve: Boolean(snap.cli_auto_approve),
    infinite_loop: Boolean(snap.infinite_loop),
    visual_review_enabled:
      typeof snap.visual_review_enabled === 'boolean'
        ? snap.visual_review_enabled
        : typeof snap.visual_review_status === 'string'
          ? snap.visual_review_status !== 'skipped'
          : false,
    visual_review_status: typeof snap.visual_review_status === 'string' ? snap.visual_review_status : null,
    checkpoints_mode: typeof snap.checkpoints_mode === 'string' ? snap.checkpoints_mode : null,
    active_rule_packs: Array.isArray(snap.active_rule_packs) ? [...snap.active_rule_packs] : [],
    paused: Boolean(snap.paused),
    runner_cooldown: snap.runner_cooldown && typeof snap.runner_cooldown === 'object' ? snap.runner_cooldown : null,
  };
}

export function shouldExitSupervisor(envelope, { stopFileExists = false } = {}) {
  if (stopFileExists) {
    return { exit: true, code: 0, reason: 'stop_sentinel', message: 'Stopped cleanly via .praxloop/stop sentinel.' };
  }
  const state = extractServerStateFromEnvelope(envelope);
  if (state.paused) {
    return { exit: true, code: 0, reason: 'paused', message: 'Project is paused on Praxloop.' };
  }
  if (state.phase === 'AWAITING_USER_SETUP' || state.loop_status === 'AWAITING_USER_SETUP') {
    return {
      exit: true,
      code: 0,
      reason: 'AWAITING_USER_SETUP',
      message: 'Project is awaiting 1-by-1 user setup answers in client before unattended execution.',
    };
  }
  if (state.phase === 'AWAITING_CREDENTIALS' || state.loop_status === 'AWAITING_CREDENTIALS') {
    return {
      exit: true,
      code: 0,
      reason: 'AWAITING_CREDENTIALS',
      message: 'Project is awaiting local credentials/secrets (AWAITING_CREDENTIALS).',
    };
  }
  if (state.infinite_loop) {
    return { exit: false, code: 0, reason: 'infinite_loop_active', message: null };
  }
  if (
    NORMAL_MODE_STOP_PHASES.has(state.loop_status) ||
    NORMAL_MODE_STOP_PHASES.has(state.phase)
  ) {
    const statusLabel = NORMAL_MODE_STOP_PHASES.has(state.loop_status)
      ? state.loop_status
      : state.phase;
    return {
      exit: true,
      code: 0,
      reason: statusLabel,
      message: `Project reached ${statusLabel}; exiting cleanly.`,
    };
  }
  return { exit: false, code: 0, reason: 'continue', message: null };
}

export function parseRateLimitSignal({ exitCode = 1, stdout = '', stderr = '' } = {}) {
  const stdoutStr = typeof stdout === 'string' ? stdout : '';
  const stderrStr = typeof stderr === 'string' ? stderr : '';
  const stdoutLines = stdoutStr.split(/\r?\n/);
  const trailing15 = stdoutLines.slice(-15).join('\n');
  const isLongExitZero =
    exitCode === 0 && (stdoutStr.length > 2048 || stdoutLines.length > 30);

  const checkLines = (text, patterns) => {
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      for (const re of patterns) {
        if (re.test(trimmed)) {
          return { isRateLimit: true, matchedLine: trimmed, reason: trimmed.slice(0, 240) };
        }
      }
    }
    return null;
  };

  // Priority 1: stderr and trailing 15 lines of stdout with explicit provider exhaustion phrasing
  const stderrHit = checkLines(tailWindow(stderrStr, 8192, 60), EXPLICIT_RATE_LIMIT_PATTERNS);
  if (stderrHit) return stderrHit;

  const trailing15Hit = checkLines(trailing15, EXPLICIT_RATE_LIMIT_PATTERNS);
  if (trailing15Hit) return trailing15Hit;

  // False-positive guard on long exit-0 outputs: do not match incidental strings in middle output
  if (isLongExitZero) {
    return { isRateLimit: false, matchedLine: null, reason: null };
  }

  // Priority 2: broader trailing window for non-zero exits or short outputs
  const stderrGeneral = checkLines(tailWindow(stderrStr, 8192, 60), GENERAL_RATE_LIMIT_PATTERNS);
  if (stderrGeneral) return stderrGeneral;

  const stdoutGeneral = checkLines(tailWindow(stdoutStr, 8192, 60), GENERAL_RATE_LIMIT_PATTERNS);
  if (stdoutGeneral) return stdoutGeneral;

  return { isRateLimit: false, matchedLine: null, reason: null };
}

export function detectContextOrTurnLimit({ exitCode = 1, stdout = '', stderr = '' } = {}) {
  const stdoutStr = typeof stdout === 'string' ? stdout : '';
  const stderrStr = typeof stderr === 'string' ? stderr : '';
  const stdoutLines = stdoutStr.split(/\r?\n/);
  const isLongExitZero =
    exitCode === 0 && (stdoutStr.length > 2048 || stdoutLines.length > 30);

  const searchText = isLongExitZero
    ? `${tailWindow(stderrStr, 8192, 60)}\n${stdoutLines.slice(-15).join('\n')}`
    : `${tailWindow(stderrStr, 8192, 60)}\n${tailWindow(stdoutStr, 8192, 60)}`;

  for (const line of searchText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    for (const re of CONTEXT_OR_TURN_LIMIT_PATTERNS) {
      if (re.test(trimmed)) {
        return { isContextOrTurnLimit: true, matchedLine: trimmed };
      }
    }
  }
  return { isContextOrTurnLimit: false, matchedLine: null };
}

function getZonedDateTimeParts(utcMs, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const p of dtf.formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') {
      parts[p.type] = Number.parseInt(p.value, 10);
    }
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour === 24 ? 0 : parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function zonedWallClockToUtcMs(year, month, day, hour, minute, timeZone) {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 2; i++) {
    const actual = getZonedDateTimeParts(guess, timeZone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0
    );
    guess += targetAsUtc - actualAsUtc;
  }
  return guess;
}

function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseResetTimestamp(
  text,
  { nowMs = Date.now(), retryMinutes = DEFAULT_RETRY_MINUTES } = {}
) {
  const str = typeof text === 'string' ? text : '';
  const maxFutureMs = nowMs + 30 * 86_400_000;
  const minEpochMs = 1_700_000_000_000; // 2023-11-14
  const maxEpochMs = 4_102_444_800_000; // 2100-01-01

  // Format 2: ISO-8601 or "YYYY-MM-DD HH:MM(:SS)? UTC"
  const isoMatch = str.match(
    /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2}))\b/
  );
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1]);
    if (Number.isFinite(parsed) && parsed > nowMs - 60_000 && parsed <= maxFutureMs) {
      const buffered = parsed + RESET_SAFETY_BUFFER_MS;
      return {
        resetAtMs: buffered,
        resetAtIso: new Date(buffered).toISOString(),
        source: 'iso',
        usedFallback: false,
      };
    }
  }

  const spaceUtcMatch = str.match(
    /\b(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*(?:UTC|GMT)\b/i
  );
  if (spaceUtcMatch) {
    const timePart = spaceUtcMatch[2].length === 5 ? `${spaceUtcMatch[2]}:00` : spaceUtcMatch[2];
    const parsed = Date.parse(`${spaceUtcMatch[1]}T${timePart}Z`);
    if (Number.isFinite(parsed) && parsed > nowMs - 60_000 && parsed <= maxFutureMs) {
      const buffered = parsed + RESET_SAFETY_BUFFER_MS;
      return {
        resetAtMs: buffered,
        resetAtIso: new Date(buffered).toISOString(),
        source: 'iso_utc',
        usedFallback: false,
      };
    }
  }

  // Format 1: Unix epoch (10-digit seconds or 13-digit ms)
  const epochContextMatch = str.match(
    /(?:resets?(?:\s+at)?|retry(?:\s+after|\s+at)?|until|reset_at|timestamp)\s*[:=]?\s*(\d{13}|\d{10})\b/i
  );
  const epochFallbackMatch = str.match(/(?:^|[^\d])(\d{13}|\d{10})(?:[^\d]|$)/);
  const rawEpoch = epochContextMatch?.[1] || epochFallbackMatch?.[1];
  if (rawEpoch) {
    const num = Number.parseInt(rawEpoch, 10);
    const epochMs = rawEpoch.length === 13 ? num : num * 1000;
    if (
      Number.isFinite(epochMs) &&
      epochMs >= minEpochMs &&
      epochMs <= maxEpochMs &&
      epochMs > nowMs - 60_000 &&
      epochMs <= maxFutureMs
    ) {
      const buffered = epochMs + RESET_SAFETY_BUFFER_MS;
      return {
        resetAtMs: buffered,
        resetAtIso: new Date(buffered).toISOString(),
        source: 'epoch',
        usedFallback: false,
      };
    }
  }

  // Format 3: Relative spans (e.g. "in 4h 12m", "try again in 35 minutes", "retry after 120s", "in 1d 2h")
  const relMatch = str.match(
    /\b(?:try again in|retry (?:after|in)|resets?\s+in|wait|in)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)\b[\s,and]*)+)/i
  );
  if (relMatch) {
    const spanText = relMatch[1];
    let deltaMs = 0;
    const unitRe = /(\d+)\s*(days?|d|hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)\b/gi;
    let m;
    while ((m = unitRe.exec(spanText)) !== null) {
      const qty = Number.parseInt(m[1], 10);
      const unit = m[2].toLowerCase();
      if (unit.startsWith('d')) deltaMs += qty * 86_400_000;
      else if (unit.startsWith('h')) deltaMs += qty * 3_600_000;
      else if (unit.startsWith('m')) deltaMs += qty * 60_000;
      else if (unit.startsWith('s')) deltaMs += qty * 1_000;
    }
    if (deltaMs > 0 && deltaMs <= 30 * 86_400_000) {
      const buffered = nowMs + deltaMs + RESET_SAFETY_BUFFER_MS;
      return {
        resetAtMs: buffered,
        resetAtIso: new Date(buffered).toISOString(),
        source: 'relative',
        usedFallback: false,
      };
    }
  }

  // Format 4: Clock times (e.g. "resets 3:30pm", "at 14:45 UTC", "at 5pm (America/New_York)")
  const clockMatch = str.match(
    /(?:resets?(?:\s+at)?|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*(?:\(([^)]+)\)|\b(UTC|GMT)\b))?/i
  );
  if (clockMatch) {
    const rawHour = Number.parseInt(clockMatch[1], 10);
    const rawMinute = clockMatch[2] !== undefined ? Number.parseInt(clockMatch[2], 10) : 0;
    const ampm = clockMatch[3]?.toLowerCase() || null;
    const parenTz = clockMatch[4]?.trim() || null;
    const abbrTz = clockMatch[5]?.toUpperCase() || null;
    const hasTimeSyntax = Boolean(clockMatch[2] !== undefined || ampm || parenTz || abbrTz);

    if (hasTimeSyntax && rawMinute >= 0 && rawMinute <= 59) {
      let hour24 = rawHour;
      let validHour = false;
      if (ampm) {
        if (rawHour >= 1 && rawHour <= 12) {
          validHour = true;
          if (ampm === 'am') hour24 = rawHour === 12 ? 0 : rawHour;
          else hour24 = rawHour === 12 ? 12 : rawHour + 12;
        }
      } else if (rawHour >= 0 && rawHour <= 23) {
        validHour = true;
      }

      if (validHour) {
        let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        if (abbrTz === 'UTC' || abbrTz === 'GMT') {
          timeZone = 'UTC';
        } else if (parenTz) {
          if (/^(UTC|GMT)$/i.test(parenTz)) {
            timeZone = 'UTC';
          } else if (isValidTimeZone(parenTz)) {
            timeZone = parenTz;
          }
        }

        const nowParts = getZonedDateTimeParts(nowMs, timeZone);
        let candidateMs = zonedWallClockToUtcMs(
          nowParts.year,
          nowParts.month,
          nowParts.day,
          hour24,
          rawMinute,
          timeZone
        );
        if (candidateMs <= nowMs) {
          const nextDayRef = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + 1));
          candidateMs = zonedWallClockToUtcMs(
            nextDayRef.getUTCFullYear(),
            nextDayRef.getUTCMonth() + 1,
            nextDayRef.getUTCDate(),
            hour24,
            rawMinute,
            timeZone
          );
        }
        if (candidateMs > nowMs && candidateMs <= maxFutureMs) {
          const buffered = candidateMs + RESET_SAFETY_BUFFER_MS;
          return {
            resetAtMs: buffered,
            resetAtIso: new Date(buffered).toISOString(),
            source: 'clock',
            usedFallback: false,
          };
        }
      }
    }
  }

  const safeMinutes =
    Number.isFinite(retryMinutes) && retryMinutes >= 1 && retryMinutes <= 1440
      ? retryMinutes
      : DEFAULT_RETRY_MINUTES;
  const fallbackMs = nowMs + safeMinutes * 60_000;
  return {
    resetAtMs: fallbackMs,
    resetAtIso: new Date(fallbackMs).toISOString(),
    source: 'retry_minutes',
    usedFallback: true,
  };
}

export function unwrapWindowsCmdShim(cmdPath, env = process.env) {
  const lower = cmdPath.toLowerCase();
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat')) {
    return { command: cmdPath, argsPrefix: [], unwrapped: false };
  }

  let content = '';
  try {
    content = fs.readFileSync(cmdPath, 'utf8');
  } catch {
    return {
      command: env.ComSpec || 'cmd.exe',
      argsPrefix: ['/d', '/s', '/c', cmdPath],
      unwrapped: false,
    };
  }

  const re = /(?:%~dp0|%dp0%)[\\/]([^"'\r\n]+?\.(?:mjs|cjs|js))/gi;
  let match;
  while ((match = re.exec(content)) !== null) {
    const relTarget = match[1].trim().replace(/[\\/]+/g, path.sep);
    const resolved = path.resolve(path.dirname(cmdPath), relTarget);
    try {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) {
        return { command: process.execPath, argsPrefix: [resolved], unwrapped: true };
      }
    } catch {
      // Keep scanning other matches
    }
  }

  return {
    command: env.ComSpec || 'cmd.exe',
    argsPrefix: ['/d', '/s', '/c', cmdPath],
    unwrapped: false,
  };
}

export function normalizePromptSingleLine(prompt) {
  return String(prompt ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizePromptIdentifier(value, fallback = 'UNKNOWN') {
  const cleaned = String(value ?? '').replace(/[^A-Za-z0-9_.-]/g, '');
  return cleaned || fallback;
}

function quoteCmdExeArg(arg) {
  const clean = String(arg ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, "'")
    .replace(/(\\+)(?=%|$)/g, '$1$1')
    .replace(/%/g, '"^%"');
  return `"${clean}"`;
}

export function buildCmdExeCommandLine(cmdPath, args) {
  const safeCmd = String(cmdPath ?? '')
    .replace(/[\r\n"]/g, '')
    .replace(/(\\+)(?=%|$)/g, '$1$1')
    .replace(/%/g, '"^%"');
  const quotedCmd = `"${safeCmd}"`;
  const quotedArgs = args.map((a) => quoteCmdExeArg(a));
  const inner = [quotedCmd, ...quotedArgs].join(' ');
  return `"${inner}"`;
}

const GUARD_SHIM_SCRIPT = `'use strict';
const { spawnSync } = require('node:child_process');
const tool = process.argv[2];
const args = process.argv.slice(3);

function findFirstSubcommand(argv, valueFlags) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      return argv[i + 1] || '';
    }
    if (a.startsWith('-')) {
      if (valueFlags.has(a)) {
        i += 1;
      }
      continue;
    }
    return a;
  }
  return '';
}

if (tool === 'gh') {
  process.stderr.write('[praxloop guard] Blocked unattended "gh" execution.\\n');
  process.exit(126);
}

if (tool === 'git') {
  const gitValFlags = new Set([
    '-C',
    '-c',
    '--git-dir',
    '--work-tree',
    '--namespace',
    '--super-prefix',
    '--exec-path',
    '--config-env',
  ]);
  const sub = findFirstSubcommand(args, gitValFlags).toLowerCase();
  if (sub === 'push') {
    process.stderr.write('[praxloop guard] Blocked unattended "git push" execution.\\n');
    process.exit(126);
  }
  const realGit = process.env.PRAXLOOP_REAL_GIT || 'git';
  const res = spawnSync(realGit, args, { stdio: 'inherit', shell: false });
  if (res.error) {
    process.stderr.write(res.error.message + '\\n');
    process.exit(127);
  }
  process.exit(res.status ?? 1);
}

if (tool === 'npm' || tool === 'cargo') {
  const valFlags = new Set([
    '-w',
    '--workspace',
    '--cache',
    '--prefix',
    '-C',
    '--manifest-path',
    '--registry',
    '--userconfig',
  ]);
  const sub = findFirstSubcommand(args, valFlags).toLowerCase();
  if (sub === 'publish') {
    process.stderr.write('[praxloop guard] Blocked unattended "' + tool + ' publish" execution.\\n');
    process.exit(126);
  }
  const envKey = tool === 'npm' ? 'PRAXLOOP_REAL_NPM' : 'PRAXLOOP_REAL_CARGO';
  const realBin = process.env[envKey] || tool;
  const useCmd = process.platform === 'win32' && /\\.(cmd|bat)$/i.test(realBin);
  const res = useCmd
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/c', realBin, ...args], { stdio: 'inherit', shell: false })
    : spawnSync(realBin, args, { stdio: 'inherit', shell: false });
  if (res.error) {
    process.stderr.write(res.error.message + '\\n');
    process.exit(127);
  }
  process.exit(res.status ?? 1);
}

process.exit(126);
`;

export function createUnsafeCommandShimDir({
  env = process.env,
  platform = process.platform,
  tmpRoot = os.tmpdir(),
} = {}) {
  const shimDir = fs.mkdtempSync(path.join(tmpRoot, 'praxloop-guard-'));
  const guardPath = path.join(shimDir, 'guard.cjs');
  fs.writeFileSync(guardPath, GUARD_SHIM_SCRIPT, { encoding: 'utf8', mode: 0o600 });

  const realBins = {
    PRAXLOOP_REAL_GIT: findExecutableOnPath('git', env, platform) || '',
    PRAXLOOP_REAL_NPM: findExecutableOnPath('npm', env, platform) || '',
    PRAXLOOP_REAL_CARGO: findExecutableOnPath('cargo', env, platform) || '',
  };

  for (const tool of ['gh', 'git', 'npm', 'cargo']) {
    const posixShim = path.join(shimDir, tool);
    const posixBody = `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(guardPath)} ${tool} "$@"\n`;
    fs.writeFileSync(posixShim, posixBody, { encoding: 'utf8', mode: 0o755 });

    if (platform === 'win32') {
      const cmdShim = path.join(shimDir, `${tool}.cmd`);
      const cmdBody = `@ECHO off\r\n"${process.execPath}" "${guardPath}" ${tool} %*\r\n`;
      fs.writeFileSync(cmdShim, cmdBody, { encoding: 'utf8' });
    }
  }

  return {
    shimDir,
    realBins,
    applyToEnv(targetEnv = process.env) {
      const baseEnv = { ...targetEnv };
      for (const [k, v] of Object.entries(realBins)) {
        if (v) baseEnv[k] = v;
      }
      const existingPath = baseEnv.PATH || baseEnv.Path || '';
      const nextPath = existingPath ? `${shimDir}${path.delimiter}${existingPath}` : shimDir;
      baseEnv.PATH = nextPath;
      if (platform === 'win32' && 'Path' in baseEnv) {
        baseEnv.Path = nextPath;
      }
      baseEnv.PRAXLOOP_SUPERVISOR_UNSAFE_BLOCK = '1';
      return baseEnv;
    },
    cleanup() {
      try {
        fs.rmSync(shimDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    },
  };
}

export function buildSupervisorPrompt(envelope) {
  const state = extractServerStateFromEnvelope(envelope);
  const safePhase = sanitizePromptIdentifier(state.phase, 'UNKNOWN');
  const safeNextTool = sanitizePromptIdentifier(envelope?.next_required_tool, 'get_next_step');
  const safeMilestone = state.current_milestone
    ? sanitizePromptIdentifier(state.current_milestone, '')
    : '';
  const milestoneNote = safeMilestone ? ` milestone=${safeMilestone}` : '';
  return normalizePromptSingleLine(
    `Read .praxloop.json in this workspace, call Praxloop MCP get_next_step (current phase=${safePhase}${milestoneNote}, expected next_required_tool=${safeNextTool}), execute mandatory_directive strictly using the required Praxloop MCP tools, never run git push, gh, npm publish, or cargo publish unattended, and stop cleanly once the phase completes or pauses for user input.`
  );
}

export function buildAgentSpawnSpec(
  cli,
  {
    prompt,
    autoApprove = false,
    resolvedPath = null,
    env = process.env,
    platform = process.platform,
    shimHelper = null,
  } = {}
) {
  const safePrompt = normalizePromptSingleLine(prompt);
  let cliArgs;
  switch (cli) {
    case 'claude':
      cliArgs = [
        ...(autoApprove ? ['--dangerously-skip-permissions'] : []),
        '--disallowedTools',
        'Bash(git push*),Bash(gh *),Bash(npm publish*),Bash(cargo publish*)',
        '-p',
        safePrompt,
      ];
      break;
    case 'codex':
      cliArgs = [
        'exec',
        ...(autoApprove ? ['--full-auto'] : []),
        '--sandbox',
        'workspace-write',
        safePrompt,
      ];
      break;
    case 'cursor-agent':
      cliArgs = [
        ...(autoApprove ? ['--force', '--approve-mcps', '--trust'] : []),
        '-p',
        safePrompt,
      ];
      break;
    case 'agy':
      cliArgs = [...(autoApprove ? ['--dangerously-skip-permissions'] : []), '-p', safePrompt];
      break;
    case 'gemini':
      cliArgs = [...(autoApprove ? ['--yolo'] : []), '-p', safePrompt];
      break;
    case 'opencode':
      cliArgs = ['run', safePrompt];
      break;
    default:
      throw new Error(`Unsupported CLI agent "${cli}".`);
  }

  const spawnEnv = shimHelper ? shimHelper.applyToEnv(env) : { ...env, PRAXLOOP_SUPERVISOR_UNSAFE_BLOCK: '1' };
  const targetPath = resolvedPath || findExecutableOnPath(cli, env, platform) || cli;
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(targetPath)) {
    const unwrapped = unwrapWindowsCmdShim(targetPath, env);
    if (!unwrapped.unwrapped) {
      return {
        cli,
        command: unwrapped.command,
        args: ['/d', '/v:off', '/s', '/c', buildCmdExeCommandLine(targetPath, cliArgs)],
        unwrappedShim: false,
        shell: false,
        windowsVerbatimArguments: true,
        env: spawnEnv,
      };
    }
    return {
      cli,
      command: unwrapped.command,
      args: [...unwrapped.argsPrefix, ...cliArgs],
      unwrappedShim: true,
      shell: false,
      windowsVerbatimArguments: false,
      env: spawnEnv,
    };
  }

  return {
    cli,
    command: targetPath,
    args: cliArgs,
    unwrappedShim: false,
    shell: false,
    windowsVerbatimArguments: false,
    env: spawnEnv,
  };
}

export function resolveAgentOrder({
  requestedAgents = [],
  requestedAgent = null,
  serverState = {},
  detectedBins = {},
} = {}) {
  const dedupe = (list) => {
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (SUPPORTED_CLI_BINARIES.includes(item) && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
    return out;
  };

  if (Array.isArray(requestedAgents) && requestedAgents.length > 0) {
    return dedupe(requestedAgents);
  }
  if (requestedAgent) {
    return dedupe([requestedAgent]);
  }

  const enabled = Array.isArray(serverState.enabled_clis)
    ? dedupe(serverState.enabled_clis)
    : [];
  const roleMap =
    serverState.cli_role_mapping && typeof serverState.cli_role_mapping === 'object'
      ? serverState.cli_role_mapping
      : {};

  if (enabled.length > 0) {
    if (enabled.length >= 2 && typeof roleMap.coding === 'string' && enabled.includes(roleMap.coding)) {
      return dedupe([roleMap.coding, ...enabled]);
    }
    return enabled;
  }

  const rolePriority = ['coding', 'architecture', 'docs', 'research', 'ui_design', 'qa_audit'];
  const fromRoles = dedupe(rolePriority.map((r) => roleMap[r]).filter(Boolean));
  if (fromRoles.length > 0) {
    return fromRoles;
  }

  for (const bin of SUPPORTED_CLI_BINARIES) {
    if (detectedBins[bin]) {
      return [bin];
    }
  }
  return [];
}

async function fetchLiveEnvelope(endpoint, projectToken, { fetchImpl }) {
  try {
    const rpcRes = await callMcpJsonRpc(
      endpoint,
      {
        jsonrpc: '2.0',
        id: 'praxloop-run-report',
        method: 'tools/call',
        params: {
          name: 'get_project_report',
          arguments: { project_token: projectToken, summary_only: true },
        },
      },
      { fetchImpl, timeoutMs: 10_000 }
    );
    return extractLoopEnvelopeFromMcpResult(rpcRes);
  } catch {
    const fallbackRes = await callMcpJsonRpc(
      endpoint,
      {
        jsonrpc: '2.0',
        id: 'praxloop-run-next',
        method: 'tools/call',
        params: {
          name: 'get_next_step',
          arguments: { project_token: projectToken, summary_only: true },
        },
      },
      { fetchImpl, timeoutMs: 10_000 }
    );
    return extractLoopEnvelopeFromMcpResult(fallbackRes);
  }
}

async function callControlProject(endpoint, args, { fetchImpl }) {
  const rpcRes = await callMcpJsonRpc(
    endpoint,
    {
      jsonrpc: '2.0',
      id: `praxloop-control-${Date.now()}`,
      method: 'tools/call',
      params: {
        name: 'control_project',
        arguments: args,
      },
    },
    { fetchImpl, timeoutMs: 10_000 }
  );
  return extractLoopEnvelopeFromMcpResult(rpcRes);
}

export async function reportRunnerCooldown(
  anchor,
  payload,
  { fetchImpl = globalThis.fetch } = {}
) {
  try {
    const url = validateEndpointUrl(anchor.endpoint);
    const statusUrl = `${url.origin}/api/runner/status`;
    const body = payload.active
      ? {
          active: true,
          agent: payload.agent || 'all',
          reset_at: payload.reset_at ?? null,
          reason:
            typeof payload.reason === 'string'
              ? redactSecrets(payload.reason, [anchor.project_token]).slice(0, 240)
              : null,
          failover_agent: payload.failover_agent ?? null,
        }
      : { active: false };
    const res = await fetchImpl(statusUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${anchor.project_token}`,
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return {
      ok: false,
      error: redactSecrets(err instanceof Error ? err.message : String(err), [anchor.project_token]),
    };
  }
}

export function acquireWakeLock({ platform = process.platform, spawnImpl = spawn, spawnSyncImpl = spawnSync } = {}) {
  let child = null;
  try {
    if (platform === 'win32') {
      const psScript = [
        'Add-Type -TypeDefinition @"',
        'using System;',
        'using System.Runtime.InteropServices;',
        'public static class PraxloopPower {',
        '  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);',
        '}',
        '"@',
        '[PraxloopPower]::SetThreadExecutionState(0x80000001) | Out-Null',
        'while ($true) { Start-Sleep -Seconds 30 }',
      ].join('\n');
      child = spawnImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true, shell: false }
      );
    } else if (platform === 'darwin') {
      child = spawnImpl('caffeinate', ['-i', '-w', String(process.pid)], {
        stdio: 'ignore',
        shell: false,
      });
    } else {
      child = spawnImpl(
        'systemd-inhibit',
        ['--what=idle:sleep', '--who=praxloop', '--why=Praxloop quota cooldown wait', 'sleep', '86400'],
        { stdio: 'ignore', shell: false }
      );
    }
    child?.on?.('error', () => {
      // Best-effort wake lock; ignore missing OS utility
    });
  } catch {
    child = null;
  }

  let released = false;
  return {
    active: Boolean(child),
    release() {
      if (released) return;
      released = true;
      if (!child) return;
      try {
        if (platform === 'win32' && child.pid) {
          spawnSyncImpl('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            shell: false,
          });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // Ignore already-exited wake lock process
      }
      child = null;
    },
  };
}

export function createWakeLockManager({ platform = process.platform, spawnImpl = spawn, spawnSyncImpl = spawnSync } = {}) {
  let psChild = null;
  let psFailed = false;
  let currentHandle = null;

  const ensureWindowsHelper = () => {
    if (psChild && !psChild.killed && psChild.stdin && !psChild.stdin.destroyed) {
      return psChild;
    }
    if (psFailed) return null;
    const psLoopScript = [
      'Add-Type -TypeDefinition @"',
      'using System;',
      'using System.Runtime.InteropServices;',
      'public static class PraxloopPower {',
      '  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);',
      '}',
      '"@',
      'while ($line = [Console]::In.ReadLine()) {',
      '  if ($line -eq "LOCK") { [PraxloopPower]::SetThreadExecutionState(0x80000001) | Out-Null }',
      '  elseif ($line -eq "UNLOCK") { [PraxloopPower]::SetThreadExecutionState(0x80000000) | Out-Null }',
      '  elseif ($line -eq "EXIT") { break }',
      '}',
    ].join('\n');
    try {
      const child = spawnImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psLoopScript],
        { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, shell: false }
      );
      child?.on?.('error', () => {
        psFailed = true;
        psChild = null;
      });
      child?.on?.('exit', () => {
        if (psChild === child) psChild = null;
      });
      psChild = child;
      return psChild;
    } catch {
      psFailed = true;
      return null;
    }
  };

  return {
    acquire() {
      if (platform !== 'win32') {
        currentHandle = acquireWakeLock({ platform, spawnImpl, spawnSyncImpl });
        return currentHandle;
      }
      const child = ensureWindowsHelper();
      let lockActive = false;
      try {
        if (child?.stdin && !child.stdin.destroyed) {
          child.stdin.write('LOCK\n');
          lockActive = true;
        }
      } catch {
        lockActive = false;
      }
      let released = false;
      currentHandle = {
        active: lockActive,
        release() {
          if (released) return;
          released = true;
          try {
            if (psChild?.stdin && !psChild.stdin.destroyed) {
              psChild.stdin.write('UNLOCK\n');
            }
          } catch {
            // Ignore closed pipe
          }
        },
      };
      return currentHandle;
    },
    shutdown() {
      if (currentHandle) {
        currentHandle.release();
        currentHandle = null;
      }
      if (psChild) {
        try {
          if (psChild.stdin && !psChild.stdin.destroyed) {
            psChild.stdin.end('EXIT\n');
          }
          if (psChild.pid) {
            spawnSyncImpl('taskkill', ['/PID', String(psChild.pid), '/T', '/F'], {
              stdio: 'ignore',
              shell: false,
            });
          } else {
            psChild.kill?.('SIGTERM');
          }
        } catch {
          // Ignore already exited
        }
        psChild = null;
      }
    },
  };
}

export function killProcessTree(
  child,
  { platform = process.platform, spawnSyncImpl = spawnSync } = {}
) {
  if (!child) return;
  const pid = child.pid;
  if (platform === 'win32') {
    if (pid) {
      try {
        spawnSyncImpl('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          shell: false,
        });
      } catch {
        // Fallback to direct kill
      }
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // Ignore already dead process
    }
    return;
  }

  if (pid) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }
    }, 300);
    timer.unref?.();
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore
    }
  }
}

function sleepTick(ms, signal) {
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

function openRunLogFile(projectDir) {
  const praxloopDir = path.join(projectDir, '.praxloop');
  const logsDir = path.join(praxloopDir, 'logs');
  assertNotSymlink(praxloopDir);
  assertNotSymlink(logsDir);
  fs.mkdirSync(logsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = path.join(logsDir, `run-${stamp}.log`);
  assertNotSymlink(logPath);
  const fd = fs.openSync(logPath, 'a', 0o600);
  try {
    fs.chmodSync(logPath, 0o600);
  } catch {
    // Best-effort on Windows
  }
  const stream = fs.createWriteStream(logPath, { fd, encoding: 'utf8' });
  return { logPath, stream };
}

function createStreamRedactor(secretToken, onFlush) {
  let pending = '';
  const minHold = Math.max(
    typeof secretToken === 'string' ? secretToken.length : 0,
    128
  );

  const emitRedacted = (raw) => {
    if (!raw) return;
    onFlush(redactSecrets(raw, [secretToken]));
  };

  return {
    push(chunk) {
      pending += String(chunk);
      const lastNewline = pending.lastIndexOf('\n');
      if (lastNewline !== -1) {
        const ready = pending.slice(0, lastNewline + 1);
        pending = pending.slice(lastNewline + 1);
        emitRedacted(ready);
        return;
      }
      if (pending.length > 8192) {
        let cut = pending.length - minHold;
        const pxlIdx = pending.lastIndexOf('pxl_', cut);
        if (pxlIdx !== -1 && pxlIdx > cut - minHold) {
          cut = pxlIdx;
        } else {
          const tailPrefix = pending.slice(Math.max(0, cut - 3), cut);
          if (/(?:p|px|pxl)$/.test(tailPrefix)) {
            cut = Math.max(0, cut - 3);
          }
        }
        if (cut > 0) {
          const ready = pending.slice(0, cut);
          pending = pending.slice(cut);
          emitRedacted(ready);
        }
      }
    },
    flush() {
      if (pending.length > 0) {
        const rest = pending;
        pending = '';
        emitRedacted(rest);
      }
    },
  };
}

function hasStopSentinel(projectDir) {
  return fs.existsSync(path.join(projectDir, '.praxloop', 'stop'));
}

export function shouldUseAnsiPanel({ stdout, flags = {}, env = process.env } = {}) {
  if (!stdout || stdout.isTTY !== true) return false;
  if (flags.json || flags.plain) return false;
  const term = typeof env?.TERM === 'string' ? env.TERM.toLowerCase() : '';
  if (term === 'dumb') return false;
  return true;
}

export function formatDurationCompact(ms) {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSec = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}h ${pad(minutes)}m ${pad(seconds)}s`;
  }
  return `${pad(minutes)}m ${pad(seconds)}s`;
}

function sanitizePanelText(value, secretTokens = []) {
  // Strip CSI/OSC terminal escapes and C0/C1 control characters FIRST so tokens
  // split by embedded ESC sequences are rejoined before secret redaction runs.
  const stripped = String(value ?? '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return redactSecrets(stripped, secretTokens);
}

function truncatePanelText(text, maxLen) {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  if (maxLen <= 3) return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 3)}...`;
}

function stripAnsiSgr(str) {
  return String(str ?? '').replace(/\x1b\[[0-9;]*m/g, '');
}

function padStyledLine(styled, width) {
  const visible = stripAnsiSgr(styled).length;
  if (visible >= width) return styled;
  return styled + ' '.repeat(width - visible);
}

export function formatFailoverRail({
  agents = [],
  activeAgent = null,
  cooldownUntilByAgent = new Map(),
  missingAgents = new Set(),
  nowMs = Date.now(),
  color = false,
  secretTokens = [],
} = {}) {
  const list = Array.isArray(agents) && agents.length > 0 ? agents : [];
  if (list.length === 0) return 'none';

  const parts = list.map((cli) => {
    const safeCli = sanitizePanelText(cli, secretTokens);
    const cooldownUntil =
      cooldownUntilByAgent instanceof Map
        ? cooldownUntilByAgent.get(cli) ?? 0
        : cooldownUntilByAgent?.[cli] ?? 0;
    const isMissing =
      missingAgents instanceof Set
        ? missingAgents.has(cli)
        : Array.isArray(missingAgents)
          ? missingAgents.includes(cli)
          : false;

    let status = 'ready';
    if (isMissing) status = 'missing';
    else if (cooldownUntil > nowMs) status = 'cooldown';
    else if (activeAgent && activeAgent === cli) status = 'active';

    const label = `${safeCli} [${status}]`;
    if (!color) return label;
    if (status === 'active') return `\x1b[32m${label}\x1b[0m`;
    if (status === 'cooldown') return `\x1b[33m${label}\x1b[0m`;
    if (status === 'missing') return `\x1b[31m${label}\x1b[0m`;
    return `\x1b[2m${label}\x1b[0m`;
  });

  return parts.join(' -> ');
}

export function renderStatusPanel(state = {}, { color = true, secretTokens = [] } = {}) {
  const cols =
    Number.isFinite(state.columns) && state.columns >= 44
      ? Math.min(Math.floor(state.columns), 96)
      : 76;
  const innerWidth = Math.max(40, cols - 4);
  const nowMs = Number.isFinite(state.nowMs) ? state.nowMs : Date.now();
  const clean = (v) => sanitizePanelText(v, secretTokens);

  const projectName = clean(state.projectName || state.viewId || 'project');
  const phase = clean(state.phase || 'UNKNOWN');
  const cycleNum =
    Number.isFinite(state.cycle) && state.cycle > 0
      ? state.cycle
      : Number.isFinite(state.loopIteration) && state.loopIteration > 0
        ? state.loopIteration
        : 1;
  const milestonePart = state.milestone ? ` (${clean(state.milestone)})` : '';
  const elapsedMs = Number.isFinite(state.elapsedMs)
    ? state.elapsedMs
    : Number.isFinite(state.startedAtMs)
      ? Math.max(0, nowMs - state.startedAtMs)
      : 0;
  const elapsed = formatDurationCompact(elapsedMs);

  const plainRail = formatFailoverRail({
    agents: state.agents,
    activeAgent: state.activeAgent,
    cooldownUntilByAgent: state.cooldownUntilByAgent,
    missingAgents: state.missingAgents,
    nowMs,
    color: false,
    secretTokens,
  });
  const styledRail =
    plainRail.length <= innerWidth - 6
      ? formatFailoverRail({
          agents: state.agents,
          activeAgent: state.activeAgent,
          cooldownUntilByAgent: state.cooldownUntilByAgent,
          missingAgents: state.missingAgents,
          nowMs,
          color,
          secretTokens,
        })
      : truncatePanelText(plainRail, innerWidth - 6);

  let cooldownLine;
  if (state.sleeping && Number.isFinite(state.wakeAtMs)) {
    const remaining = Math.max(0, state.wakeAtMs - nowMs);
    const wakeLabel = state.keepAwake
      ? state.wakeLockActive
        ? 'active'
        : 'unavailable'
      : 'off';
    const raw = `Cooldown: ${formatDurationCompact(remaining)} remaining | Wake-lock: ${wakeLabel}`;
    const trimmed = truncatePanelText(raw, innerWidth);
    cooldownLine = color ? `\x1b[33m${trimmed}\x1b[0m` : trimmed;
  } else {
    let soonestAgent = null;
    let soonestUntil = Infinity;
    const entries =
      state.cooldownUntilByAgent instanceof Map
        ? state.cooldownUntilByAgent.entries()
        : Object.entries(state.cooldownUntilByAgent || {});
    for (const [cli, until] of entries) {
      if (Number.isFinite(until) && until > nowMs && until < soonestUntil) {
        soonestUntil = until;
        soonestAgent = cli;
      }
    }
    const wakeLabel = state.keepAwake ? 'standby' : 'off';
    const cooldownText = soonestAgent
      ? `${clean(soonestAgent)} resets in ${formatDurationCompact(soonestUntil - nowMs)}`
      : 'none';
    const raw = `Cooldown: ${cooldownText} | Wake-lock: ${wakeLabel}`;
    const trimmed = truncatePanelText(raw, innerWidth);
    cooldownLine = soonestAgent && color ? `\x1b[33m${trimmed}\x1b[0m` : trimmed;
  }

  const statusLabel = clean(
    state.statusText ||
      (state.sleeping
        ? 'Waiting for quota reset'
        : state.activeAgent
          ? `Running ${state.activeAgent}`
          : 'Ready')
  );

  const line1 = truncatePanelText(`Praxloop | ${projectName}`, innerWidth);
  const line2 = truncatePanelText(`Phase: ${phase}${milestonePart} | Cycle: ${cycleNum}`, innerWidth);
  const line3 = `CLIs: ${styledRail}`;
  const line4 = cooldownLine;
  const line5 = truncatePanelText(`Status: ${statusLabel} | Elapsed: ${elapsed}`, innerWidth);

  const border = `+${'-'.repeat(innerWidth + 2)}+`;
  const dim = (s) => (color ? `\x1b[2m${s}\x1b[0m` : s);
  const bold = (s) => (color ? `\x1b[1m${s}\x1b[0m` : s);

  const rows = [
    dim(border),
    `${dim('|')} ${bold(padStyledLine(line1, innerWidth))} ${dim('|')}`,
    `${dim('|')} ${padStyledLine(line2, innerWidth)} ${dim('|')}`,
    `${dim('|')} ${padStyledLine(line3, innerWidth)} ${dim('|')}`,
    `${dim('|')} ${padStyledLine(line4, innerWidth)} ${dim('|')}`,
    `${dim('|')} ${padStyledLine(line5, innerWidth)} ${dim('|')}`,
    dim(border),
  ];

  const text = redactSecrets(`${rows.join('\n')}\n`, secretTokens);
  return {
    text,
    lineCount: rows.length,
  };
}

export const PANEL_WRITE_THROTTLE_MS = 65;

export function createAnsiStatusPanel({
  stdout,
  getState,
  now = () => Date.now(),
  env = process.env,
  secretTokens = [],
  refreshMs = PANEL_REFRESH_MS,
  writeThrottleMs = PANEL_WRITE_THROTTLE_MS,
} = {}) {
  const color = !env?.NO_COLOR;
  let renderedLines = 0;
  let started = false;
  let closed = false;
  let timer = null;
  let pendingRedrawTimer = null;
  let lastDrawAt = 0;

  const erase = () => {
    if (renderedLines > 0) {
      stdout.write(`\r\x1b[${renderedLines}A\x1b[0J`);
      renderedLines = 0;
    }
  };

  const draw = () => {
    if (pendingRedrawTimer) {
      clearTimeout(pendingRedrawTimer);
      pendingRedrawTimer = null;
    }
    const panel = renderStatusPanel(
      { ...getState(), nowMs: now(), columns: stdout.columns || 76 },
      { color, secretTokens }
    );
    stdout.write(panel.text);
    renderedLines = panel.lineCount;
    lastDrawAt = Date.now();
  };

  const scheduleRedraw = () => {
    if (closed || !started) return;
    const elapsed = Date.now() - lastDrawAt;
    if (writeThrottleMs <= 0 || elapsed >= writeThrottleMs) {
      draw();
      return;
    }
    if (!pendingRedrawTimer) {
      const waitMs = Math.max(1, writeThrottleMs - elapsed);
      pendingRedrawTimer = setTimeout(() => {
        pendingRedrawTimer = null;
        if (closed || !started) return;
        erase();
        draw();
      }, waitMs);
      pendingRedrawTimer.unref?.();
    }
  };

  return {
    start() {
      if (started || closed) return;
      started = true;
      stdout.write('\x1b[?25l');
      draw();
      if (Number.isFinite(refreshMs) && refreshMs > 0) {
        timer = setInterval(() => {
          if (closed) return;
          erase();
          draw();
        }, refreshMs);
        timer.unref?.();
      }
    },
    refresh() {
      if (!started || closed) return;
      erase();
      draw();
    },
    writeAbove(text, stream = stdout) {
      const safe = redactSecrets(String(text ?? ''), secretTokens);
      if (!safe) return;
      if (!started || closed) {
        stream.write(safe);
        return;
      }
      erase();
      stream.write(safe.endsWith('\n') ? safe : `${safe}\n`);
      scheduleRedraw();
    },
    finish() {
      if (closed) return;
      closed = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (pendingRedrawTimer) {
        clearTimeout(pendingRedrawTimer);
        pendingRedrawTimer = null;
      }
      if (started) {
        erase();
        draw();
        stdout.write('\x1b[?25h');
      }
    },
    get closed() {
      return closed;
    },
    get renderedLines() {
      return renderedLines;
    },
  };
}

export function shouldPrintStarNote({ exitCode, reason, flags = {} } = {}) {
  return exitCode === 0 && reason === 'PRODUCTION_COMPLETE' && !flags.json && !flags.dryRun;
}

function resolveSafeViewUrl(anchor) {
  if (!anchor || typeof anchor !== 'object') return null;
  const knownSecrets =
    typeof anchor.project_token === 'string' && anchor.project_token.trim()
      ? [anchor.project_token]
      : [];
  const raw = typeof anchor.live_dashboard_url === 'string' ? anchor.live_dashboard_url.trim() : '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return redactSecrets(parsed.toString(), knownSecrets);
      }
    } catch {
      // Fall back to view_id
    }
  }
  if (typeof anchor.view_id === 'string' && anchor.view_id.trim()) {
    return `https://praxloop.pro/p/${encodeURIComponent(anchor.view_id.trim())}`;
  }
  return null;
}

function recordTelemetryState(telemetry, state) {
  if (!telemetry || !state) return;
  if (state.phase) telemetry.finalPhase = state.phase;
  if (state.loop_status || state.phase) {
    telemetry.finalStatus = state.loop_status || state.phase;
  }
  if (state.paused) {
    telemetry.finalStatus = 'paused';
  }
  const cycleNum =
    typeof state.improvement_cycle === 'number' && state.improvement_cycle > 0
      ? state.improvement_cycle
      : typeof state.loop_iteration === 'number' && state.loop_iteration > 0
        ? state.loop_iteration
        : null;
  if (cycleNum !== null) {
    telemetry.cyclesSeen.add(cycleNum);
    telemetry.cyclesAttempted = telemetry.cyclesSeen.size;
  }
}

export function buildExitSummaryPayload(
  telemetry,
  { exitCode = 0, nowMs = Date.now(), secretTokens = [] } = {}
) {
  const safeStart = Number.isFinite(telemetry?.startedAtMs) ? telemetry.startedAtMs : nowMs;
  const elapsedMs = Math.max(0, nowMs - safeStart);
  const clisUsed = Array.isArray(telemetry?.clisUsed) ? [...telemetry.clisUsed] : [];
  const cyclesAttempted =
    telemetry?.cyclesAttempted > 0
      ? telemetry.cyclesAttempted
      : telemetry?.cyclesSeen?.size > 0
        ? telemetry.cyclesSeen.size
        : telemetry?.turnsExecuted > 0
          ? 1
          : 0;
  return {
    event: 'exit_summary',
    exit_code: exitCode,
    elapsed_ms: elapsedMs,
    elapsed: formatDurationCompact(elapsedMs),
    cycles_attempted: cyclesAttempted,
    turns_executed: telemetry?.turnsExecuted || 0,
    clis_used: clisUsed,
    cli_switch_count: telemetry?.cliSwitchCount || 0,
    quota_retries: telemetry?.quotaRetries || 0,
    final_phase: telemetry?.finalPhase || null,
    final_status: telemetry?.finalStatus || null,
    exit_reason: telemetry?.exitReason || (exitCode === 0 ? 'completed' : 'error'),
    view_url: telemetry?.viewUrl ? redactSecrets(telemetry.viewUrl, secretTokens) : null,
  };
}

export function formatExitSummaryText(summary, { secretTokens = [] } = {}) {
  const clisLabel = summary.clis_used.length > 0 ? summary.clis_used.join(', ') : 'none';
  const phaseLabel = summary.final_phase || 'unknown';
  const statusLabel = summary.final_status || 'unknown';
  const lines = [
    '',
    'Praxloop Run Summary:',
    `  Duration:     ${summary.elapsed}`,
    `  Cycles/Turns: ${summary.cycles_attempted} cycle(s), ${summary.turns_executed} turn(s)`,
    `  CLIs Used:    ${clisLabel} (${summary.cli_switch_count} failover(s), ${summary.quota_retries} quota retry(s))`,
    `  Final State:  ${phaseLabel} / ${statusLabel} (reason: ${summary.exit_reason}, exit: ${summary.exit_code})`,
  ];
  if (summary.view_url) {
    lines.push(`  Tracker URL:  ${summary.view_url}`);
  }
  return redactSecrets(lines.join('\n') + '\n', secretTokens);
}

const GUI_ONLY_CLIENT_NAMES = new Set(['claude_desktop', 'chatgpt']);

export function mapCliBinaryToClientName(cliBinary) {
  switch (cliBinary) {
    case 'claude':
      return 'claude_code';
    case 'cursor-agent':
      return 'cursor';
    case 'agy':
      return 'antigravity';
    case 'opencode':
      return 'opencode';
    case 'codex':
      return 'codex';
    case 'gemini':
      return 'gemini_cli';
    default:
      return 'other';
  }
}

export function mapClientNameToCliBinary(clientName) {
  switch (clientName) {
    case 'claude_code':
      return 'claude';
    case 'cursor':
      return 'cursor-agent';
    case 'antigravity':
      return 'agy';
    case 'opencode':
      return 'opencode';
    case 'codex':
      return 'codex';
    case 'gemini_cli':
      return 'gemini';
    case 'windsurf':
      return 'claude';
    default:
      return null;
  }
}

export function createBoundedTailBuffer(maxChars = 65_536) {
  const chunks = [];
  let totalLen = 0;

  return {
    push(chunk) {
      const str = typeof chunk === 'string' ? chunk : String(chunk ?? '');
      if (!str) return;
      chunks.push(str);
      totalLen += str.length;
      while (chunks.length > 1 && totalLen - chunks[0].length >= maxChars) {
        totalLen -= chunks[0].length;
        chunks.shift();
      }
    },
    toString() {
      if (chunks.length === 0) return '';
      const joined = chunks.length === 1 ? chunks[0] : chunks.join('');
      return joined.length > maxChars ? joined.slice(-maxChars) : joined;
    },
  };
}

export async function applyRunOverrides({ anchor, flags = {}, serverState = {}, detectedBins = {}, fetchImpl }) {
  const requestedAgents = Array.isArray(flags.agents)
    ? [...new Set(flags.agents.filter((c) => SUPPORTED_CLI_BINARIES.includes(c)))]
    : [];
  const requestedSingle = flags.agent && SUPPORTED_CLI_BINARIES.includes(flags.agent) ? flags.agent : null;
  const requestedClis =
    requestedAgents.length > 0
      ? requestedAgents
      : requestedSingle
        ? [requestedSingle]
        : [];
  const hasCliOverride = requestedClis.length > 0 || Boolean(flags.autoApprove);
  const isStoredGuiOrChat =
    GUI_ONLY_CLIENT_NAMES.has(serverState.client_name) ||
    serverState.client_environment === 'chat_only';
  const useFeatures = [];
  const skipFeatures = [];

  if (flags.visualReview === 'allow') useFeatures.push('visual_review');
  else if (flags.visualReview === 'deny') skipFeatures.push('visual_review');

  if (flags.infiniteLoop === 'allow') useFeatures.push('infinite_loop');
  else if (flags.infiniteLoop === 'deny') skipFeatures.push('infinite_loop');

  let latestEnvelope = null;

  if (hasCliOverride || useFeatures.length > 0 || isStoredGuiOrChat) {
    const args = {
      project_token: anchor.project_token,
      action: 'use',
    };
    if (useFeatures.length > 0) {
      args.features = useFeatures;
    }
    if (hasCliOverride || isStoredGuiOrChat) {
      const localInstalled = SUPPORTED_CLI_BINARIES.filter((c) => Boolean(detectedBins[c]));
      const fromStoredClient = mapClientNameToCliBinary(serverState.client_name);
      const hostPrimaryCli =
        (fromStoredClient && SUPPORTED_CLI_BINARIES.includes(fromStoredClient) ? fromStoredClient : null) ||
        (typeof serverState.cli_role_mapping?.coding === 'string' &&
        SUPPORTED_CLI_BINARIES.includes(serverState.cli_role_mapping.coding)
          ? serverState.cli_role_mapping.coding
          : null) ||
        (Array.isArray(serverState.enabled_clis) && serverState.enabled_clis.length > 0
          ? serverState.enabled_clis[0]
          : null) ||
        (localInstalled.length > 0 ? localInstalled[0] : null);

      let enabledClis;
      if (requestedAgents.length > 0) {
        enabledClis = [...requestedAgents];
        if (hostPrimaryCli && !enabledClis.includes(hostPrimaryCli)) {
          enabledClis.push(hostPrimaryCli);
        }
      } else if (requestedSingle) {
        enabledClis = [requestedSingle];
      } else if (Array.isArray(serverState.enabled_clis) && serverState.enabled_clis.length > 0) {
        enabledClis = [...serverState.enabled_clis];
      } else {
        enabledClis = [...localInstalled];
      }

      const detectedClis = [
        ...new Set([...(serverState.detected_clis || []), ...localInstalled, ...enabledClis]),
      ].filter((c) => SUPPORTED_CLI_BINARIES.includes(c));

      const nextRoleMapping = {};
      for (const [role, cli] of Object.entries(serverState.cli_role_mapping || {})) {
        if (enabledClis.includes(cli)) {
          nextRoleMapping[role] = cli;
        } else if (enabledClis.length > 0) {
          nextRoleMapping[role] = enabledClis[0];
        }
      }
      if (enabledClis.length > 0 && !nextRoleMapping.coding) {
        nextRoleMapping.coding = enabledClis[0];
      }

      const callerCli =
        requestedClis[0] ||
        (hostPrimaryCli && enabledClis.includes(hostPrimaryCli) ? hostPrimaryCli : null) ||
        enabledClis[0] ||
        localInstalled[0] ||
        null;
      args.client_name = mapCliBinaryToClientName(callerCli);
      args.client_environment = 'local_coding_agent';
      args.detected_clis = detectedClis;
      args.enabled_clis = enabledClis;
      args.cli_role_mapping = nextRoleMapping;
      if (flags.autoApprove) {
        args.cli_auto_approve = true;
      }
    }

    latestEnvelope = await callControlProject(anchor.endpoint, args, { fetchImpl });
    if (latestEnvelope?.recovery || latestEnvelope?.accepted === false) {
      const msg = latestEnvelope?.recovery?.message || 'control_project(use) was rejected.';
      throw new Error(msg);
    }
  }

  if (skipFeatures.length > 0) {
    const args = {
      project_token: anchor.project_token,
      action: 'skip',
      features: skipFeatures,
      ...(skipFeatures.includes('infinite_loop')
        ? {
            user_explicitly_requested: true,
            user_message_quote: 'CLI flag --infinite-loop=deny requested stop',
          }
        : {}),
    };
    latestEnvelope = await callControlProject(anchor.endpoint, args, { fetchImpl });
    if (latestEnvelope?.recovery || latestEnvelope?.accepted === false) {
      const msg = latestEnvelope?.recovery?.message || 'control_project(skip) was rejected.';
      throw new Error(msg);
    }
  }

  if (flags.checkpointsMode) {
    latestEnvelope = await callControlProject(
      anchor.endpoint,
      {
        project_token: anchor.project_token,
        action: 'set_checkpoints',
        checkpoints_mode: flags.checkpointsMode,
      },
      { fetchImpl }
    );
    if (latestEnvelope?.recovery || latestEnvelope?.accepted === false) {
      const msg = latestEnvelope?.recovery?.message || 'control_project(set_checkpoints) was rejected.';
      throw new Error(msg);
    }
  }

  return latestEnvelope;
}

async function promptAutoApproveConfirm({ stdin, stdout }) {
  if (!stdin || stdin.readableEnded) return false;
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = (
      await rl.question(
        'Server state has cli_auto_approve=true. Enable local skip-permission flags for child CLIs? (y/N): '
      )
    )
      .trim()
      .toLowerCase();
    return answer === 'y' || answer === 'yes';
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

export async function runSupervisorCommand({
  projectDir,
  homeDir = os.homedir(),
  flags,
  env = process.env,
  platform = process.platform,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawn,
  spawnSyncImpl = spawnSync,
  now = () => Date.now(),
  tickMs = COOLDOWN_TICK_MS,
  panelRefreshMs = PANEL_REFRESH_MS,
  pollIntervalMs = COOLDOWN_POLL_INTERVAL_MS,
  backoffMs = 1_000,
  zeroProgressBackoffsMs = [2_000, 5_000],
  signal = null,
  interactive = false,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const startedAtMs = now();
  const telemetry = {
    startedAtMs,
    cyclesSeen: new Set(),
    cyclesAttempted: 0,
    turnsExecuted: 0,
    cliSwitchCount: 0,
    clisUsed: [],
    quotaRetries: 0,
    exitReason: null,
    finalStatus: null,
    finalPhase: null,
    viewUrl: null,
  };
  let secretToken = '';
  let summaryEmitted = false;
  const emitExitSummary = (exitCode, exitReason) => {
    if (summaryEmitted) return;
    summaryEmitted = true;
    telemetry.exitReason =
      exitReason || telemetry.exitReason || (exitCode === 0 ? 'completed' : 'error');
    const tokens = secretToken ? [secretToken] : [];
    const summaryPayload = buildExitSummaryPayload(telemetry, {
      exitCode,
      nowMs: now(),
      secretTokens: tokens,
    });
    if (flags?.json) {
      stdout.write(redactSecrets(JSON.stringify(summaryPayload), tokens) + '\n');
    } else {
      stdout.write(formatExitSummaryText(summaryPayload, { secretTokens: tokens }));
    }
  };

  const anchorRead = readPraxloopAnchor(projectDir);
  if (!anchorRead.ok) {
    stderr.write(`Error: ${anchorRead.error}\n`);
    emitExitSummary(1, 'missing_anchor');
    return 1;
  }
  if (typeof anchorRead.anchor?.project_token === 'string') {
    secretToken = anchorRead.anchor.project_token;
  }
  telemetry.viewUrl = resolveSafeViewUrl(anchorRead.anchor);

  const anchorVal = validatePraxloopAnchor(anchorRead.anchor);
  if (!anchorVal.valid) {
    const reasons = [...anchorVal.missing.map((k) => `missing ${k}`), ...anchorVal.errors];
    stderr.write(`Error: Invalid .praxloop.json (${reasons.join('; ')})\n`);
    emitExitSummary(1, 'invalid_anchor');
    return 1;
  }
  const anchor = anchorRead.anchor;
  secretToken = anchor.project_token;
  try {
    validateEndpointUrl(anchor.endpoint);
  } catch (err) {
    stderr.write(
      `Error: Invalid endpoint in .praxloop.json (${redactSecrets(err instanceof Error ? err.message : String(err), [secretToken])})\n`
    );
    emitExitSummary(1, 'invalid_endpoint');
    return 1;
  }

  const retryMinutes = flags.retryMinutes ?? DEFAULT_RETRY_MINUTES;
  const maxFailures = flags.maxFailures ?? DEFAULT_MAX_FAILURES;
  const keepAwake = flags.keepAwake !== false;
  const noWaitOnLimit = Boolean(flags.noWaitOnLimit);
  const useAnsiPanel = shouldUseAnsiPanel({ stdout, flags, env });

  let logHandle = null;
  let panelView = null;
  const writeStderrSafe = (text) => {
    const safe = redactSecrets(text, [secretToken]);
    if (panelView && !panelView.closed) {
      panelView.writeAbove(safe, stderr);
    } else {
      stderr.write(safe);
    }
  };
  const emitEvent = (type, message, extra = {}) => {
    const safeMsg = redactSecrets(message, [secretToken]);
    if (logHandle?.stream && !logHandle.stream.destroyed) {
      logHandle.stream.write(`[${new Date(now()).toISOString()}] [${type}] ${safeMsg}\n`);
    }
    if (flags.json) {
      stdout.write(
        redactSecrets(
          JSON.stringify({ event: type, message: safeMsg, ...extra }),
          [secretToken]
        ) + '\n'
      );
    } else if (panelView && !panelView.closed) {
      panelView.writeAbove(`[run] ${safeMsg}\n`, stdout);
    } else {
      stdout.write(`[run] ${safeMsg}\n`);
    }
  };

  let envelope;
  try {
    envelope = await fetchLiveEnvelope(anchor.endpoint, secretToken, { fetchImpl });
  } catch (err) {
    stderr.write(
      `Error: Failed to reach Praxloop MCP server (${redactSecrets(err instanceof Error ? err.message : String(err), [secretToken])})\n`
    );
    emitExitSummary(1, 'server_unreachable');
    return 1;
  }

  if (envelope?.recovery?.error_code === 'NOT_FOUND') {
    stderr.write('Error: Project token was not found on Praxloop server.\n');
    emitExitSummary(1, 'project_not_found');
    return 1;
  }

  const preState = extractServerStateFromEnvelope(envelope);
  recordTelemetryState(telemetry, preState);

  // Check early exit conditions BEFORE override calls (so AWAITING_USER_SETUP is never mutated)
  if (hasStopSentinel(projectDir)) {
    emitEvent('stopped', 'Stopped cleanly via .praxloop/stop sentinel.');
    emitExitSummary(0, 'stop_sentinel');
    return 0;
  }
  if (preState.paused) {
    emitEvent('paused', 'Project is paused on Praxloop. Exiting cleanly.');
    emitExitSummary(0, 'paused');
    return 0;
  }
  if (preState.phase === 'AWAITING_USER_SETUP' || preState.loop_status === 'AWAITING_USER_SETUP') {
    emitEvent(
      'awaiting_setup',
      'Project is in AWAITING_USER_SETUP. Answer the 1-by-1 setup questions in your client before running "praxloop run".'
    );
    emitExitSummary(0, 'AWAITING_USER_SETUP');
    return 0;
  }

  const detectedBins = detectCliBinaries(env, platform);

  try {
    const overridden = await applyRunOverrides({
      anchor,
      flags,
      serverState: preState,
      detectedBins,
      fetchImpl,
    });
    if (overridden) {
      envelope = overridden;
    }
  } catch (err) {
    stderr.write(
      `Error: Failed to apply run overrides (${redactSecrets(err instanceof Error ? err.message : String(err), [secretToken])})\n`
    );
    emitExitSummary(1, 'override_error');
    return 1;
  }

  let serverState = extractServerStateFromEnvelope(envelope);
  recordTelemetryState(telemetry, serverState);
  const initialExit = shouldExitSupervisor(envelope, { stopFileExists: hasStopSentinel(projectDir) });
  if (initialExit.exit) {
    emitEvent(initialExit.reason, initialExit.message, { phase: serverState.phase });
    emitExitSummary(initialExit.code, initialExit.reason);
    if (shouldPrintStarNote({ exitCode: initialExit.code, reason: initialExit.reason, flags })) {
      stdout.write(`${PRODUCTION_COMPLETE_STAR_NOTE}\n`);
    }
    return initialExit.code;
  }

  const agentOrder = resolveAgentOrder({
    requestedAgents: flags.agents || [],
    requestedAgent: flags.agent || null,
    serverState,
    detectedBins,
  });
  if (agentOrder.length === 0) {
    stderr.write(
      `Error: No supported local CLI found (${SUPPORTED_CLI_BINARIES.join(', ')}). Install one or pass --agent.\n`
    );
    emitExitSummary(1, 'no_agents');
    return 1;
  }

  const localEnvAutoApprove = String(env?.PRAXLOOP_AUTO_APPROVE || '').trim() === '1';
  let autoApprove = Boolean(flags.autoApprove || localEnvAutoApprove);
  if (!autoApprove && serverState.cli_auto_approve) {
    if (interactive && !flags.json) {
      autoApprove = await promptAutoApproveConfirm({ stdin, stdout });
      if (!autoApprove) {
        emitEvent(
          'auto_approve_declined',
          'Server cli_auto_approve is true, but local opt-in was declined; keeping skip-permission flags OFF.'
        );
      }
    } else {
      emitEvent(
        'auto_approve_ignored',
        'Warning: server state has cli_auto_approve=true, but local opt-in (--auto-approve or PRAXLOOP_AUTO_APPROVE=1) is required; keeping skip-permission flags OFF.'
      );
    }
  }

  if (flags.dryRun) {
    const primaryCli = agentOrder.find((c) => Boolean(detectedBins[c])) || agentOrder[0];
    const prompt = buildSupervisorPrompt(envelope);
    const spawnSpec = buildAgentSpawnSpec(primaryCli, {
      prompt,
      autoApprove,
      resolvedPath: detectedBins[primaryCli] || primaryCli,
      env,
      platform,
    });
    const summary = {
      dry_run: true,
      phase: serverState.phase,
      loop_status: serverState.loop_status,
      infinite_loop: serverState.infinite_loop,
      visual_review_enabled: serverState.visual_review_enabled,
      checkpoints_mode: serverState.checkpoints_mode,
      auto_approve: autoApprove,
      agents: agentOrder,
      selected_agent: primaryCli,
      command: spawnSpec.command,
      args: spawnSpec.args,
      unwrapped_shim: spawnSpec.unwrappedShim,
    };
    if (flags.json) {
      stdout.write(redactSecrets(JSON.stringify(summary, null, 2), [secretToken]) + '\n');
    } else {
      stdout.write(`Dry run (${primaryCli}):\n`);
      stdout.write(`  Phase:          ${serverState.phase}\n`);
      stdout.write(`  Infinite Loop:  ${serverState.infinite_loop}\n`);
      stdout.write(`  Auto-Approve:   ${autoApprove}\n`);
      stdout.write(`  Agents:         ${agentOrder.join(', ')}\n`);
      stdout.write(
        `  Spawn:          ${redactSecrets(`${spawnSpec.command} ${spawnSpec.args.join(' ')}`, [secretToken])}\n`
      );
    }
    return 0;
  }

  try {
    logHandle = openRunLogFile(projectDir);
  } catch (err) {
    stderr.write(
      `Error: Failed to initialize run log (${redactSecrets(err instanceof Error ? err.message : String(err), [secretToken])})\n`
    );
    emitExitSummary(1, 'log_init_error');
    return 1;
  }

  const controller = new AbortController();
  let shuttingDown = false;
  let activeChild = null;
  let activeWakeLock = null;
  const wakeLockManager = keepAwake
    ? createWakeLockManager({ platform, spawnImpl, spawnSyncImpl })
    : null;
  let shimHelper = null;
  try {
    shimHelper = createUnsafeCommandShimDir({ env, platform });
  } catch {
    shimHelper = null;
  }

  const handleShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    controller.abort();
    if (activeChild) {
      killProcessTree(activeChild, { platform, spawnSyncImpl });
      activeChild = null;
    }
    if (activeWakeLock) {
      activeWakeLock.release();
      activeWakeLock = null;
    }
    wakeLockManager?.shutdown?.();
  };

  const onSigInt = () => handleShutdown();
  const onSigTerm = () => handleShutdown();
  const onExternalAbort = () => handleShutdown();

  if (signal) {
    if (signal.aborted) handleShutdown();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigTerm);

  const cooldownUntilByAgent = new Map();
  const locallyMissingAgents = new Set();
  const warnedUnconfiguredClis = new Set();
  let consecutiveFailures = 0;
  let consecutiveZeroProgress = 0;
  let cooldownReported = false;
  let activeAgent = null;
  let lastSpawnedAgent = null;
  let sleeping = false;
  let sleepWakeAtMs = null;
  let statusText = 'Starting supervisor';
  let finalExitCode = 0;
  let finalExitReason = null;

  if (useAnsiPanel) {
    panelView = createAnsiStatusPanel({
      stdout,
      env,
      now,
      secretTokens: [secretToken],
      refreshMs: panelRefreshMs,
      writeThrottleMs: panelRefreshMs === 0 ? 0 : PANEL_WRITE_THROTTLE_MS,
      getState: () => ({
        projectName: serverState.project_name || anchor.view_id || path.basename(projectDir),
        viewId: anchor.view_id,
        phase: serverState.phase,
        milestone: serverState.current_milestone,
        cycle:
          serverState.improvement_cycle ??
          (serverState.loop_iteration > 0 ? serverState.loop_iteration : 1),
        loopIteration: serverState.loop_iteration,
        agents: agentOrder,
        activeAgent,
        cooldownUntilByAgent,
        missingAgents: locallyMissingAgents,
        sleeping,
        wakeAtMs: sleepWakeAtMs,
        keepAwake,
        wakeLockActive: Boolean(activeWakeLock?.active),
        startedAtMs,
        statusText,
      }),
    });
    panelView.start();
  }

  emitEvent(
    'started',
    `Starting supervisor in ${projectDir} (phase=${serverState.phase}, agents=${agentOrder.join(',')}, auto_approve=${autoApprove}, log=${logHandle.logPath}).`,
    { phase: serverState.phase, agents: agentOrder, log_path: logHandle.logPath }
  );

  try {
    while (!shuttingDown) {
      if (hasStopSentinel(projectDir)) {
        activeAgent = null;
        statusText = 'Stopped via .praxloop/stop';
        emitEvent('stopped', 'Stopped cleanly via .praxloop/stop sentinel.');
        finalExitCode = 0;
        finalExitReason = 'stop_sentinel';
        break;
      }

      const nowMs = now();
      for (const [agent, untilMs] of cooldownUntilByAgent.entries()) {
        if (untilMs <= nowMs) {
          cooldownUntilByAgent.delete(agent);
        }
      }

      // Pick first ready agent that exists locally and is not on cooldown, preferring MCP-configured CLIs
      const readyCandidates = [];
      for (const candidate of agentOrder) {
        if (locallyMissingAgents.has(candidate)) continue;
        const binPath = detectedBins[candidate] ?? findExecutableOnPath(candidate, env, platform);
        if (!binPath) {
          locallyMissingAgents.add(candidate);
          emitEvent(
            'agent_missing',
            `Configured CLI "${candidate}" is not installed locally; failing over immediately.`
          );
          continue;
        }
        detectedBins[candidate] = binPath;
        const cooldownUntil = cooldownUntilByAgent.get(candidate) ?? 0;
        if (cooldownUntil <= nowMs) {
          const cfgCheck = isClientConfiguredForCli(candidate, {
            projectDir,
            homeDir,
            platform,
            env,
          });
          readyCandidates.push({ cli: candidate, configured: cfgCheck.configured, clientId: cfgCheck.clientId });
        }
      }

      let chosenAgent = null;
      if (readyCandidates.length > 0) {
        const preferred = readyCandidates.find((c) => c.configured) || readyCandidates[0];
        chosenAgent = preferred.cli;
        if (!preferred.configured && preferred.clientId && lastSpawnedAgent !== null && !warnedUnconfiguredClis.has(chosenAgent)) {
          warnedUnconfiguredClis.add(chosenAgent);
          emitEvent(
            'config_warning',
            `Warning: Praxloop MCP is not configured for fallback CLI "${chosenAgent}". Run "npx praxloop init --client ${preferred.clientId}" to configure it.`
          );
        }
      }

      const availableConfigured = agentOrder.filter((c) => !locallyMissingAgents.has(c));
      if (availableConfigured.length === 0) {
        activeAgent = null;
        statusText = 'No configured CLIs installed';
        writeStderrSafe('Error: All configured CLI agents are missing locally.\n');
        finalExitCode = 1;
        finalExitReason = 'missing_agents';
        break;
      }

      // All locally available configured agents are on cooldown -> sleep or exit if --no-wait-on-limit
      if (!chosenAgent) {
        if (noWaitOnLimit) {
          activeAgent = null;
          statusText = 'Rate limited (--no-wait-on-limit)';
          emitEvent(
            'rate_limit_exit',
            'All configured CLI agents hit usage limits and --no-wait-on-limit is set; exiting.',
            { code: 1 }
          );
          finalExitCode = 1;
          finalExitReason = 'rate_limit_exit';
          break;
        }

        const wakeAtMs = Math.min(
          ...availableConfigured.map((c) => cooldownUntilByAgent.get(c) ?? nowMs + retryMinutes * 60_000)
        );
        const sleepAgent = availableConfigured.length > 1 ? 'all' : availableConfigured[0];
        const resetAtIso = new Date(wakeAtMs).toISOString();
        await reportRunnerCooldown(
          anchor,
          {
            active: true,
            agent: sleepAgent,
            reset_at: resetAtIso,
            reason: 'All configured agents are on cooldown; waiting for quota reset.',
            failover_agent: null,
          },
          { fetchImpl }
        );
        cooldownReported = true;

        if (keepAwake && wakeLockManager) {
          activeWakeLock = wakeLockManager.acquire();
        }

        activeAgent = null;
        sleeping = true;
        sleepWakeAtMs = wakeAtMs;
        statusText = 'Waiting for quota reset';

        emitEvent(
          'cooldown_sleep',
          `All configured agents on cooldown (${sleepAgent}). Sleeping until ${resetAtIso} (keep_awake=${keepAwake}).`,
          { agent: sleepAgent, reset_at: resetAtIso, keep_awake: keepAwake }
        );

        let lastPollMs = nowMs;
        let stopRequestedDuringSleep = false;
        let sleepExitCode = 0;
        let sleepExitReason = null;
        while (!shuttingDown && now() < wakeAtMs) {
          if (panelRefreshMs <= 0) {
            panelView?.refresh();
          }
          if (hasStopSentinel(projectDir)) {
            stopRequestedDuringSleep = true;
            sleepExitCode = 0;
            sleepExitReason = 'stop_sentinel';
            emitEvent('stopped', 'Stopped cleanly via .praxloop/stop sentinel during cooldown sleep.');
            break;
          }
          if (now() - lastPollMs >= pollIntervalMs) {
            lastPollMs = now();
            try {
              const polled = await fetchLiveEnvelope(anchor.endpoint, secretToken, { fetchImpl });
              serverState = extractServerStateFromEnvelope(polled);
              recordTelemetryState(telemetry, serverState);
              const exitCheck = shouldExitSupervisor(polled, {
                stopFileExists: hasStopSentinel(projectDir),
              });
              if (exitCheck.exit) {
                stopRequestedDuringSleep = true;
                sleepExitCode = exitCheck.code;
                sleepExitReason = exitCheck.reason;
                emitEvent(exitCheck.reason, exitCheck.message);
                break;
              }
            } catch {
              // Transient network error during sleep poll: keep sleeping cleanly
            }
          }
          const remaining = wakeAtMs - now();
          if (remaining <= 0) break;
          await sleepTick(Math.min(tickMs, remaining), controller.signal);
        }

        if (activeWakeLock) {
          activeWakeLock.release();
          activeWakeLock = null;
        }
        sleeping = false;
        sleepWakeAtMs = null;

        await reportRunnerCooldown(anchor, { active: false }, { fetchImpl });
        cooldownReported = false;

        if (shuttingDown || stopRequestedDuringSleep) {
          statusText = sleepExitReason ? `Exited (${sleepExitReason})` : 'Stopped';
          finalExitCode = stopRequestedDuringSleep ? sleepExitCode : 0;
          finalExitReason = stopRequestedDuringSleep ? sleepExitReason : 'shutdown';
          break;
        }

        for (const [agent, untilMs] of cooldownUntilByAgent.entries()) {
          if (untilMs <= now()) cooldownUntilByAgent.delete(agent);
        }

        try {
          envelope = await fetchLiveEnvelope(anchor.endpoint, secretToken, { fetchImpl });
          serverState = extractServerStateFromEnvelope(envelope);
          recordTelemetryState(telemetry, serverState);
          const postWakeExit = shouldExitSupervisor(envelope, {
            stopFileExists: hasStopSentinel(projectDir),
          });
          if (postWakeExit.exit) {
            statusText =
              postWakeExit.reason === 'PRODUCTION_COMPLETE'
                ? 'Build verified (PRODUCTION_COMPLETE)'
                : `Exited (${postWakeExit.reason})`;
            emitEvent(postWakeExit.reason, postWakeExit.message);
            finalExitCode = postWakeExit.code;
            finalExitReason = postWakeExit.reason;
            break;
          }
        } catch {
          // Proceed and let spawned CLI re-sync via get_next_step
        }
        statusText = 'Resuming after cooldown';
        panelView?.refresh();
        continue;
      }

      const prevPhase = serverState.phase;
      const prevIteration = serverState.loop_iteration;
      const prevAcceptedIteration = serverState.accepted_iteration;
      const prevMilestonesPassed = serverState.milestones_passed;
      const prevVerifiedReqs = serverState.verified_reqs;
      const prompt = buildSupervisorPrompt(envelope);
      const spec = buildAgentSpawnSpec(chosenAgent, {
        prompt,
        autoApprove,
        resolvedPath: detectedBins[chosenAgent],
        env,
        platform,
        shimHelper,
      });

      activeAgent = chosenAgent;
      sleeping = false;
      sleepWakeAtMs = null;
      statusText = `Running ${chosenAgent}`;

      telemetry.turnsExecuted += 1;
      if (!telemetry.clisUsed.includes(chosenAgent)) {
        telemetry.clisUsed.push(chosenAgent);
      }
      if (lastSpawnedAgent !== null && lastSpawnedAgent !== chosenAgent) {
        telemetry.cliSwitchCount += 1;
      }
      lastSpawnedAgent = chosenAgent;

      emitEvent(
        'spawn',
        `Spawning ${chosenAgent} (phase=${prevPhase}, iteration=${prevIteration}, auto_approve=${autoApprove}).`,
        { agent: chosenAgent, phase: prevPhase, loop_iteration: prevIteration }
      );
      panelView?.refresh();

      let childStdout = '';
      let childStderr = '';
      let spawnErrCode = null;
      let exitCode = 1;

      try {
        const result = await new Promise((resolve) => {
          const child = spawnImpl(spec.command, spec.args, {
            cwd: projectDir,
            env: spec.env,
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: platform !== 'win32',
            shell: false,
            windowsHide: true,
            windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
          });
          activeChild = child;

          const outRing = createBoundedTailBuffer(65_536);
          const errRing = createBoundedTailBuffer(65_536);
          const stdoutRedactor = createStreamRedactor(secretToken, (text) => {
            outRing.push(text);
            if (!logHandle.stream.destroyed) logHandle.stream.write(text);
            if (flags.json) stderr.write(text);
            else if (panelView && !panelView.closed) panelView.writeAbove(text, stdout);
            else stdout.write(text);
          });
          const stderrRedactor = createStreamRedactor(secretToken, (text) => {
            errRing.push(text);
            if (!logHandle.stream.destroyed) logHandle.stream.write(text);
            if (panelView && !panelView.closed) panelView.writeAbove(text, stderr);
            else stderr.write(text);
          });
          child.stdout?.on('data', (chunk) => {
            stdoutRedactor.push(chunk);
          });
          child.stderr?.on('data', (chunk) => {
            stderrRedactor.push(chunk);
          });
          child.on('error', (err) => {
            stdoutRedactor.flush();
            stderrRedactor.flush();
            activeChild = null;
            resolve({
              exitCode: 1,
              stdout: outRing.toString(),
              stderr: errRing.toString(),
              errorCode: err?.code || 'SPAWN_ERROR',
              errorMessage: err?.message || String(err),
            });
          });
          child.on('close', (code) => {
            stdoutRedactor.flush();
            stderrRedactor.flush();
            activeChild = null;
            resolve({
              exitCode: typeof code === 'number' ? code : 1,
              stdout: outRing.toString(),
              stderr: errRing.toString(),
              errorCode: null,
              errorMessage: null,
            });
          });
        });

        childStdout = result.stdout;
        childStderr = result.stderr;
        spawnErrCode = result.errorCode;
        exitCode = result.exitCode;
        if (result.errorMessage && !childStderr) {
          childStderr = redactSecrets(result.errorMessage, [secretToken]);
        }
      } catch (err) {
        spawnErrCode = err?.code || 'SPAWN_ERROR';
        childStderr = redactSecrets(err instanceof Error ? err.message : String(err), [secretToken]);
        exitCode = 1;
      }

      activeAgent = null;

      if (shuttingDown) {
        statusText = 'Stopped';
        finalExitCode = 0;
        finalExitReason = 'shutdown';
        break;
      }

      if (spawnErrCode === 'ENOENT') {
        locallyMissingAgents.add(chosenAgent);
        statusText = `${chosenAgent} missing; failing over`;
        emitEvent(
          'agent_missing',
          `CLI "${chosenAgent}" failed to spawn (ENOENT); failing over to next agent.`
        );
        continue;
      }

      // Check Praxloop server state first after run
      let pollSucceeded = false;
      try {
        envelope = await fetchLiveEnvelope(anchor.endpoint, secretToken, { fetchImpl });
        serverState = extractServerStateFromEnvelope(envelope);
        recordTelemetryState(telemetry, serverState);
        pollSucceeded = true;
      } catch (err) {
        emitEvent(
          'poll_error',
          `Warning: failed to refresh state after ${chosenAgent} exit (${err instanceof Error ? err.message : String(err)}).`
        );
      }

      const iterAdvanced =
        prevAcceptedIteration !== null && serverState.accepted_iteration !== null
          ? serverState.accepted_iteration !== prevAcceptedIteration
          : serverState.loop_iteration !== prevIteration;
      const madeProgress =
        pollSucceeded &&
        (serverState.phase !== prevPhase ||
          iterAdvanced ||
          serverState.milestones_passed !== prevMilestonesPassed ||
          serverState.verified_reqs !== prevVerifiedReqs);
      if (madeProgress) {
        consecutiveFailures = 0;
        consecutiveZeroProgress = 0;
      }

      // 1. Check completion / user-input / paused exit conditions first
      if (pollSucceeded) {
        const exitCheck = shouldExitSupervisor(envelope, {
          stopFileExists: hasStopSentinel(projectDir),
        });
        if (exitCheck.exit) {
          statusText =
            exitCheck.reason === 'PRODUCTION_COMPLETE'
              ? 'Build verified (PRODUCTION_COMPLETE)'
              : `Exited (${exitCheck.reason})`;
          emitEvent(exitCheck.reason, exitCheck.message, { phase: serverState.phase });
          finalExitCode = exitCheck.code;
          finalExitReason = exitCheck.reason;
          break;
        }
      }

      // 2. Check rate limit signal (with false-positive guard on long exit-0 outputs)
      const rateLimit = parseRateLimitSignal({
        exitCode,
        stdout: childStdout,
        stderr: childStderr,
      });
      if (rateLimit.isRateLimit) {
        telemetry.quotaRetries += 1;
        const combined = `${childStderr}\n${tailWindow(childStdout, 8192, 60)}`;
        const resetInfo = parseResetTimestamp(combined, { nowMs: now(), retryMinutes });
        cooldownUntilByAgent.set(chosenAgent, resetInfo.resetAtMs);

        const failoverCandidates = agentOrder.filter(
          (c) =>
            c !== chosenAgent &&
            !locallyMissingAgents.has(c) &&
            (detectedBins[c] ?? findExecutableOnPath(c, env, platform)) &&
            (cooldownUntilByAgent.get(c) ?? 0) <= now()
        );
        let nextFailover = null;
        if (failoverCandidates.length > 0) {
          const checkedFailovers = failoverCandidates.map((c) => {
            const cfgCheck = isClientConfiguredForCli(c, {
              projectDir,
              homeDir,
              platform,
              env,
            });
            return { cli: c, configured: cfgCheck.configured, clientId: cfgCheck.clientId };
          });
          const chosenFailover = checkedFailovers.find((c) => c.configured) || checkedFailovers[0];
          nextFailover = chosenFailover.cli;
          if (!chosenFailover.configured && chosenFailover.clientId && !warnedUnconfiguredClis.has(nextFailover)) {
            warnedUnconfiguredClis.add(nextFailover);
            emitEvent(
              'config_warning',
              `Warning: Praxloop MCP is not configured for fallback CLI "${nextFailover}". Run "npx praxloop init --client ${chosenFailover.clientId}" to configure it.`
            );
          }
        }

        if (nextFailover) {
          statusText = `Failover ${chosenAgent} -> ${nextFailover}`;
          emitEvent(
            'failover',
            `${chosenAgent} hit usage limit (${rateLimit.reason || 'rate limit'}); failing over immediately to ${nextFailover} (cooldown until ${resetInfo.resetAtIso}).`,
            {
              agent: chosenAgent,
              failover_agent: nextFailover,
              reset_at: resetInfo.resetAtIso,
            }
          );
          await reportRunnerCooldown(
            anchor,
            {
              active: true,
              agent: chosenAgent,
              reset_at: resetInfo.resetAtIso,
              reason: rateLimit.reason || 'Rate limit reached',
              failover_agent: nextFailover,
            },
            { fetchImpl }
          );
          cooldownReported = true;
        } else {
          statusText = `${chosenAgent} on cooldown`;
          emitEvent(
            'rate_limited',
            `${chosenAgent} hit usage limit (${rateLimit.reason || 'rate limit'}); cooldown until ${resetInfo.resetAtIso}.`,
            { agent: chosenAgent, reset_at: resetInfo.resetAtIso }
          );
        }
        panelView?.refresh();
        continue;
      }

      // 3. Context-window / turn-cap recovery (respawn fresh session without counting as failure)
      const ctxLimit = detectContextOrTurnLimit({
        exitCode,
        stdout: childStdout,
        stderr: childStderr,
      });
      if (ctxLimit.isContextOrTurnLimit) {
        statusText = `Respawning ${chosenAgent} (context limit)`;
        emitEvent(
          'context_reset',
          `${chosenAgent} hit context/turn limit (${ctxLimit.matchedLine}); respawning fresh session via get_next_step.`,
          { agent: chosenAgent }
        );
        continue;
      }

      // 4. Non-limit crash handling (3-crash stop)
      if (exitCode !== 0) {
        consecutiveFailures += 1;
        statusText = `Crash ${consecutiveFailures}/${maxFailures} (${chosenAgent})`;
        emitEvent(
          'crash',
          `${chosenAgent} exited with code ${exitCode} (${consecutiveFailures}/${maxFailures} consecutive failures).`,
          { agent: chosenAgent, exit_code: exitCode, consecutive_failures: consecutiveFailures }
        );
        if (consecutiveFailures >= maxFailures) {
          writeStderrSafe(
            `Error: Stopping after ${consecutiveFailures} consecutive non-limit CLI failures.\n`
          );
          finalExitCode = 1;
          finalExitReason = 'max_failures';
          break;
        }
        await sleepTick(backoffMs, controller.signal);
        continue;
      }

      // 5. Exit 0 while MUST_CONTINUE: if no progress was made, guard against spin loops (only when poll succeeded)
      if (!pollSucceeded) {
        statusText = `Poll retry after ${chosenAgent} exit`;
        await sleepTick(backoffMs, controller.signal);
        continue;
      }

      if (!madeProgress) {
        consecutiveZeroProgress += 1;
        statusText = `Zero-progress ${consecutiveZeroProgress}/${maxFailures} (${chosenAgent})`;
        emitEvent(
          'zero_progress',
          `${chosenAgent} exited 0 without advancing phase or accepted_iteration (${consecutiveZeroProgress}/${maxFailures}).`,
          { agent: chosenAgent, consecutive_zero_progress: consecutiveZeroProgress }
        );
        if (consecutiveZeroProgress >= maxFailures) {
          writeStderrSafe(
            `Error: Stopping after ${consecutiveZeroProgress} consecutive zero-progress exit-0 runs.\n`
          );
          finalExitCode = 1;
          finalExitReason = 'zero_progress';
          break;
        }
        const waitMs =
          zeroProgressBackoffsMs[Math.min(consecutiveZeroProgress - 1, zeroProgressBackoffsMs.length - 1)] ??
          2_000;
        await sleepTick(waitMs, controller.signal);
      }
    }
    if (shuttingDown && !finalExitReason) {
      finalExitReason = 'shutdown';
    }
  } catch (err) {
    finalExitCode = 1;
    finalExitReason = 'unexpected_error';
    writeStderrSafe(
      `Error: Unexpected supervisor error (${redactSecrets(err instanceof Error ? err.message : String(err), [secretToken])})\n`
    );
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    signal?.removeEventListener('abort', onExternalAbort);
    if (activeChild) {
      killProcessTree(activeChild, { platform, spawnSyncImpl });
      activeChild = null;
    }
    if (activeWakeLock) {
      activeWakeLock.release();
      activeWakeLock = null;
    }
    wakeLockManager?.shutdown?.();
    shimHelper?.cleanup?.();
    if (cooldownReported) {
      try {
        await reportRunnerCooldown(anchor, { active: false }, { fetchImpl });
      } catch {
        // Best-effort cooldown clear on exit
      }
      cooldownReported = false;
    }
    if (panelView) {
      panelView.finish();
    }
    if (logHandle?.stream && !logHandle.stream.destroyed) {
      await new Promise((resolve) => logHandle.stream.end(resolve));
    }
  }

  emitExitSummary(finalExitCode, finalExitReason);
  if (shouldPrintStarNote({ exitCode: finalExitCode, reason: finalExitReason, flags })) {
    stdout.write(`${PRODUCTION_COMPLETE_STAR_NOTE}\n`);
  }
  return finalExitCode;
}
