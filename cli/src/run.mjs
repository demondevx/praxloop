import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertNotSymlink,
  callMcpJsonRpc,
  detectCliBinaries,
  extractLoopEnvelopeFromMcpResult,
  findExecutableOnPath,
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
    phase: typeof envelope?.phase === 'string' ? envelope.phase : null,
    loop_status: typeof envelope?.loop_status === 'string' ? envelope.loop_status : null,
    loop_iteration: typeof snap.loop_iteration === 'number' ? snap.loop_iteration : 0,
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
    .replace(/%/g, '^%')
    .replace(/!/g, '^!')
    .replace(/(\\+)$/, '$1$1');
  return `"${clean}"`;
}

function buildCmdExeCommandLine(cmdPath, args) {
  const safeCmd = String(cmdPath ?? '').replace(/[\r\n"]/g, '');
  const quotedCmd = `"${safeCmd}"`;
  const quotedArgs = args.map((a) => quoteCmdExeArg(a));
  const inner = [quotedCmd, ...quotedArgs].join(' ');
  return `"${inner}"`;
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
  { prompt, autoApprove = false, resolvedPath = null, env = process.env, platform = process.platform } = {}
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
      cliArgs = ['exec', ...(autoApprove ? ['--full-auto'] : []), safePrompt];
      break;
    case 'cursor-agent':
      cliArgs = [
        '--force',
        '--approve-mcps',
        ...(autoApprove ? ['--trust'] : []),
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
    default:
      throw new Error(`Unsupported CLI agent "${cli}".`);
  }

  const targetPath = resolvedPath || findExecutableOnPath(cli, env, platform) || cli;
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(targetPath)) {
    const unwrapped = unwrapWindowsCmdShim(targetPath, env);
    if (!unwrapped.unwrapped) {
      return {
        cli,
        command: unwrapped.command,
        args: ['/d', '/s', '/c', buildCmdExeCommandLine(targetPath, cliArgs)],
        unwrappedShim: false,
        shell: false,
        windowsVerbatimArguments: true,
        env: { ...env, PRAXLOOP_SUPERVISOR_UNSAFE_BLOCK: '1' },
      };
    }
    return {
      cli,
      command: unwrapped.command,
      args: [...unwrapped.argsPrefix, ...cliArgs],
      unwrappedShim: true,
      shell: false,
      windowsVerbatimArguments: false,
      env: { ...env, PRAXLOOP_SUPERVISOR_UNSAFE_BLOCK: '1' },
    };
  }

  return {
    cli,
    command: targetPath,
    args: cliArgs,
    unwrappedShim: false,
    shell: false,
    windowsVerbatimArguments: false,
    env: { ...env, PRAXLOOP_SUPERVISOR_UNSAFE_BLOCK: '1' },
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
          arguments: { project_token: projectToken },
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
          arguments: { project_token: projectToken },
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

export function acquireWakeLock({ platform = process.platform, spawnImpl = spawn } = {}) {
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
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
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

async function applyRunOverrides({ anchor, flags, serverState, detectedBins, fetchImpl }) {
  const requestedClis =
    Array.isArray(flags.agents) && flags.agents.length > 0
      ? [...new Set(flags.agents)]
      : flags.agent
        ? [flags.agent]
        : [];
  const hasCliOverride = requestedClis.length > 0 || Boolean(flags.autoApprove);
  const useFeatures = [];
  const skipFeatures = [];

  if (flags.visualReview === 'allow') useFeatures.push('visual_review');
  else if (flags.visualReview === 'deny') skipFeatures.push('visual_review');

  if (flags.infiniteLoop === 'allow') useFeatures.push('infinite_loop');
  else if (flags.infiniteLoop === 'deny') skipFeatures.push('infinite_loop');

  let latestEnvelope = null;

  if (hasCliOverride || useFeatures.length > 0) {
    const args = {
      project_token: anchor.project_token,
      action: 'use',
    };
    if (useFeatures.length > 0) {
      args.features = useFeatures;
    }
    if (hasCliOverride) {
      const localInstalled = SUPPORTED_CLI_BINARIES.filter((c) => Boolean(detectedBins[c]));
      const enabledClis =
        requestedClis.length > 0
          ? requestedClis
          : serverState.enabled_clis.length > 0
            ? [...serverState.enabled_clis]
            : localInstalled;
      const detectedClis = [
        ...new Set([...serverState.detected_clis, ...localInstalled, ...enabledClis]),
      ].filter((c) => SUPPORTED_CLI_BINARIES.includes(c));

      const nextRoleMapping = {};
      for (const [role, cli] of Object.entries(serverState.cli_role_mapping || {})) {
        if (enabledClis.includes(cli)) {
          nextRoleMapping[role] = cli;
        } else if (enabledClis.length > 0) {
          nextRoleMapping[role] = enabledClis[0];
        }
      }
      if (requestedClis.length > 0 && enabledClis.length > 0 && !nextRoleMapping.coding) {
        nextRoleMapping.coding = enabledClis[0];
      }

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

export async function runSupervisorCommand({
  projectDir,
  flags,
  env = process.env,
  platform = process.platform,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawn,
  spawnSyncImpl = spawnSync,
  now = () => Date.now(),
  tickMs = COOLDOWN_TICK_MS,
  pollIntervalMs = COOLDOWN_POLL_INTERVAL_MS,
  backoffMs = 1_000,
  zeroProgressBackoffsMs = [2_000, 5_000],
  signal = null,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const anchorRead = readPraxloopAnchor(projectDir);
  if (!anchorRead.ok) {
    stderr.write(`Error: ${anchorRead.error}\n`);
    return 1;
  }
  const anchorVal = validatePraxloopAnchor(anchorRead.anchor);
  if (!anchorVal.valid) {
    const reasons = [...anchorVal.missing.map((k) => `missing ${k}`), ...anchorVal.errors];
    stderr.write(`Error: Invalid .praxloop.json (${reasons.join('; ')})\n`);
    return 1;
  }
  const anchor = anchorRead.anchor;
  const secretToken = anchor.project_token;
  try {
    validateEndpointUrl(anchor.endpoint);
  } catch (err) {
    stderr.write(
      `Error: Invalid endpoint in .praxloop.json (${redactSecrets(err instanceof Error ? err.message : String(err), [secretToken])})\n`
    );
    return 1;
  }

  const retryMinutes = flags.retryMinutes ?? DEFAULT_RETRY_MINUTES;
  const maxFailures = flags.maxFailures ?? DEFAULT_MAX_FAILURES;
  const keepAwake = flags.keepAwake !== false;
  const noWaitOnLimit = Boolean(flags.noWaitOnLimit);

  let logHandle = null;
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
    return 1;
  }

  if (envelope?.recovery?.error_code === 'NOT_FOUND') {
    stderr.write('Error: Project token was not found on Praxloop server.\n');
    return 1;
  }

  // Check early exit conditions BEFORE override calls (so AWAITING_USER_SETUP is never mutated)
  if (hasStopSentinel(projectDir)) {
    emitEvent('stopped', 'Stopped cleanly via .praxloop/stop sentinel.');
    return 0;
  }
  const preState = extractServerStateFromEnvelope(envelope);
  if (preState.paused) {
    emitEvent('paused', 'Project is paused on Praxloop. Exiting cleanly.');
    return 0;
  }
  if (preState.phase === 'AWAITING_USER_SETUP' || preState.loop_status === 'AWAITING_USER_SETUP') {
    emitEvent(
      'awaiting_setup',
      'Project is in AWAITING_USER_SETUP. Answer the 1-by-1 setup questions in your client before running "praxloop run".'
    );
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
    return 1;
  }

  let serverState = extractServerStateFromEnvelope(envelope);
  const initialExit = shouldExitSupervisor(envelope, { stopFileExists: hasStopSentinel(projectDir) });
  if (initialExit.exit) {
    emitEvent(initialExit.reason, initialExit.message, { phase: serverState.phase });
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
    return 1;
  }

  const autoApprove = flags.autoApprove ? true : Boolean(serverState.cli_auto_approve);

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
    return 1;
  }

  const controller = new AbortController();
  let shuttingDown = false;
  let activeChild = null;
  let activeWakeLock = null;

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
  let consecutiveFailures = 0;
  let consecutiveZeroProgress = 0;
  let cooldownReported = false;

  emitEvent(
    'started',
    `Starting supervisor in ${projectDir} (phase=${serverState.phase}, agents=${agentOrder.join(',')}, auto_approve=${autoApprove}, log=${logHandle.logPath}).`,
    { phase: serverState.phase, agents: agentOrder, log_path: logHandle.logPath }
  );

  try {
    while (!shuttingDown) {
      if (hasStopSentinel(projectDir)) {
        if (cooldownReported) {
          await reportRunnerCooldown(anchor, { active: false }, { fetchImpl });
          cooldownReported = false;
        }
        emitEvent('stopped', 'Stopped cleanly via .praxloop/stop sentinel.');
        return 0;
      }

      const nowMs = now();
      for (const [agent, untilMs] of cooldownUntilByAgent.entries()) {
        if (untilMs <= nowMs) {
          cooldownUntilByAgent.delete(agent);
        }
      }

      // Pick first configured agent that exists locally and is not on cooldown
      let chosenAgent = null;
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
          chosenAgent = candidate;
          break;
        }
      }

      const availableConfigured = agentOrder.filter((c) => !locallyMissingAgents.has(c));
      if (availableConfigured.length === 0) {
        stderr.write('Error: All configured CLI agents are missing locally.\n');
        return 1;
      }

      // All locally available configured agents are on cooldown -> sleep or exit if --no-wait-on-limit
      if (!chosenAgent) {
        if (noWaitOnLimit) {
          emitEvent(
            'rate_limit_exit',
            'All configured CLI agents hit usage limits and --no-wait-on-limit is set; exiting.',
            { code: 1 }
          );
          return 1;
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

        emitEvent(
          'cooldown_sleep',
          `All configured agents on cooldown (${sleepAgent}). Sleeping until ${resetAtIso} (keep_awake=${keepAwake}).`,
          { agent: sleepAgent, reset_at: resetAtIso, keep_awake: keepAwake }
        );

        if (keepAwake) {
          activeWakeLock = acquireWakeLock({ platform, spawnImpl });
        }

        let lastPollMs = now();
        let stopRequestedDuringSleep = false;
        while (!shuttingDown && now() < wakeAtMs) {
          if (hasStopSentinel(projectDir)) {
            stopRequestedDuringSleep = true;
            emitEvent('stopped', 'Stopped cleanly via .praxloop/stop sentinel during cooldown sleep.');
            break;
          }
          if (now() - lastPollMs >= pollIntervalMs) {
            lastPollMs = now();
            try {
              const polled = await fetchLiveEnvelope(anchor.endpoint, secretToken, { fetchImpl });
              const exitCheck = shouldExitSupervisor(polled, {
                stopFileExists: hasStopSentinel(projectDir),
              });
              if (exitCheck.exit) {
                stopRequestedDuringSleep = true;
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

        await reportRunnerCooldown(anchor, { active: false }, { fetchImpl });
        cooldownReported = false;

        if (shuttingDown || stopRequestedDuringSleep) {
          return 0;
        }

        for (const [agent, untilMs] of cooldownUntilByAgent.entries()) {
          if (untilMs <= now()) cooldownUntilByAgent.delete(agent);
        }

        try {
          envelope = await fetchLiveEnvelope(anchor.endpoint, secretToken, { fetchImpl });
          serverState = extractServerStateFromEnvelope(envelope);
          const postWakeExit = shouldExitSupervisor(envelope, {
            stopFileExists: hasStopSentinel(projectDir),
          });
          if (postWakeExit.exit) {
            emitEvent(postWakeExit.reason, postWakeExit.message);
            return postWakeExit.code;
          }
        } catch {
          // Proceed and let spawned CLI re-sync via get_next_step
        }
        continue;
      }

      const prevPhase = serverState.phase;
      const prevIteration = serverState.loop_iteration;
      const prompt = buildSupervisorPrompt(envelope);
      const spec = buildAgentSpawnSpec(chosenAgent, {
        prompt,
        autoApprove,
        resolvedPath: detectedBins[chosenAgent],
        env,
        platform,
      });

      emitEvent(
        'spawn',
        `Spawning ${chosenAgent} (phase=${prevPhase}, iteration=${prevIteration}, auto_approve=${autoApprove}).`,
        { agent: chosenAgent, phase: prevPhase, loop_iteration: prevIteration }
      );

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

          let outBuf = '';
          let errBuf = '';
          const stdoutRedactor = createStreamRedactor(secretToken, (text) => {
            outBuf += text;
            if (outBuf.length > 65_536) outBuf = outBuf.slice(-65_536);
            if (!logHandle.stream.destroyed) logHandle.stream.write(text);
            if (flags.json) stderr.write(text);
            else stdout.write(text);
          });
          const stderrRedactor = createStreamRedactor(secretToken, (text) => {
            errBuf += text;
            if (errBuf.length > 65_536) errBuf = errBuf.slice(-65_536);
            if (!logHandle.stream.destroyed) logHandle.stream.write(text);
            stderr.write(text);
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
              stdout: outBuf,
              stderr: errBuf,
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
              stdout: outBuf,
              stderr: errBuf,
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

      if (shuttingDown) {
        if (cooldownReported) {
          await reportRunnerCooldown(anchor, { active: false }, { fetchImpl });
          cooldownReported = false;
        }
        return 0;
      }

      if (spawnErrCode === 'ENOENT') {
        locallyMissingAgents.add(chosenAgent);
        emitEvent(
          'agent_missing',
          `CLI "${chosenAgent}" failed to spawn (ENOENT); failing over to next agent.`
        );
        continue;
      }

      // Check Praxloop server state first after run
      try {
        envelope = await fetchLiveEnvelope(anchor.endpoint, secretToken, { fetchImpl });
        serverState = extractServerStateFromEnvelope(envelope);
      } catch (err) {
        emitEvent(
          'poll_error',
          `Warning: failed to refresh state after ${chosenAgent} exit (${err instanceof Error ? err.message : String(err)}).`
        );
      }

      const madeProgress =
        serverState.phase !== prevPhase || serverState.loop_iteration !== prevIteration;
      if (madeProgress) {
        consecutiveFailures = 0;
        consecutiveZeroProgress = 0;
      }

      // 1. Check completion / user-input / paused exit conditions first
      const exitCheck = shouldExitSupervisor(envelope, {
        stopFileExists: hasStopSentinel(projectDir),
      });
      if (exitCheck.exit) {
        if (cooldownReported) {
          await reportRunnerCooldown(anchor, { active: false }, { fetchImpl });
          cooldownReported = false;
        }
        emitEvent(exitCheck.reason, exitCheck.message, { phase: serverState.phase });
        return exitCheck.code;
      }

      // 2. Check rate limit signal (with false-positive guard on long exit-0 outputs)
      const rateLimit = parseRateLimitSignal({
        exitCode,
        stdout: childStdout,
        stderr: childStderr,
      });
      if (rateLimit.isRateLimit) {
        const combined = `${childStderr}\n${tailWindow(childStdout, 8192, 60)}`;
        const resetInfo = parseResetTimestamp(combined, { nowMs: now(), retryMinutes });
        cooldownUntilByAgent.set(chosenAgent, resetInfo.resetAtMs);

        const nextFailover = agentOrder.find(
          (c) =>
            c !== chosenAgent &&
            !locallyMissingAgents.has(c) &&
            (detectedBins[c] ?? findExecutableOnPath(c, env, platform)) &&
            (cooldownUntilByAgent.get(c) ?? 0) <= now()
        );

        if (nextFailover) {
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
          emitEvent(
            'rate_limited',
            `${chosenAgent} hit usage limit (${rateLimit.reason || 'rate limit'}); cooldown until ${resetInfo.resetAtIso}.`,
            { agent: chosenAgent, reset_at: resetInfo.resetAtIso }
          );
        }
        continue;
      }

      // 3. Context-window / turn-cap recovery (respawn fresh session without counting as failure)
      const ctxLimit = detectContextOrTurnLimit({
        exitCode,
        stdout: childStdout,
        stderr: childStderr,
      });
      if (ctxLimit.isContextOrTurnLimit) {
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
        emitEvent(
          'crash',
          `${chosenAgent} exited with code ${exitCode} (${consecutiveFailures}/${maxFailures} consecutive failures).`,
          { agent: chosenAgent, exit_code: exitCode, consecutive_failures: consecutiveFailures }
        );
        if (consecutiveFailures >= maxFailures) {
          stderr.write(
            `Error: Stopping after ${consecutiveFailures} consecutive non-limit CLI failures.\n`
          );
          return 1;
        }
        await sleepTick(backoffMs, controller.signal);
        continue;
      }

      // 5. Exit 0 while MUST_CONTINUE: if no progress was made, guard against spin loops
      if (!madeProgress) {
        consecutiveZeroProgress += 1;
        emitEvent(
          'zero_progress',
          `${chosenAgent} exited 0 without advancing phase or loop_iteration (${consecutiveZeroProgress}/${maxFailures}).`,
          { agent: chosenAgent, consecutive_zero_progress: consecutiveZeroProgress }
        );
        if (consecutiveZeroProgress >= maxFailures) {
          stderr.write(
            `Error: Stopping after ${consecutiveZeroProgress} consecutive zero-progress exit-0 runs.\n`
          );
          return 1;
        }
        const waitMs =
          zeroProgressBackoffsMs[Math.min(consecutiveZeroProgress - 1, zeroProgressBackoffsMs.length - 1)] ??
          2_000;
        await sleepTick(waitMs, controller.signal);
      }
    }

    return 0;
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
    if (logHandle?.stream && !logHandle.stream.destroyed) {
      await new Promise((resolve) => logHandle.stream.end(resolve));
    }
  }
}
