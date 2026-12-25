import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  backupFile,
  callMcpJsonRpc,
  extractLoopEnvelopeFromMcpResult,
  readPraxloopAnchor,
  redactSecrets,
  safeJsonParse,
  validateEndpointUrl,
} from './config.mjs';

export const STOP_HOOK_FILENAME = 'praxloop-stop.mjs';
export const STOP_HOOK_TIMEOUT_MS = 5000;

export function isPraxloopStopHookCommand(command) {
  if (typeof command !== 'string') return false;
  return command.includes(STOP_HOOK_FILENAME) || command.includes('praxloop hook-stop');
}

export function evaluateStopHookEnvelope(envelope, { stopFileExists = false } = {}) {
  if (stopFileExists) {
    return { block: false, allowedReason: 'stop_sentinel' };
  }
  if (!envelope || typeof envelope !== 'object') {
    return { block: false, allowedReason: 'missing_envelope' };
  }

  const infiniteLoop = Boolean(envelope?.state_snapshot?.infinite_loop);
  const loopStatus = typeof envelope.loop_status === 'string' ? envelope.loop_status : '';
  const phase = typeof envelope.phase === 'string' && envelope.phase ? envelope.phase : 'UNKNOWN';
  const nextTool =
    typeof envelope.next_required_tool === 'string' && envelope.next_required_tool
      ? envelope.next_required_tool
      : 'get_next_step';
  const stopForbiddenReason =
    typeof envelope.stop_forbidden_reason === 'string' ? envelope.stop_forbidden_reason : '';
  const hasExplicitPaused = typeof envelope?.state_snapshot?.paused === 'boolean';
  const paused = hasExplicitPaused
    ? envelope.state_snapshot.paused
    : loopStatus === 'MUST_CONTINUE' && /paused/i.test(stopForbiddenReason);
  const cycle =
    envelope?.state_snapshot?.improvement_cycle ??
    envelope?.state_snapshot?.loop_iteration ??
    1;
  const pct = typeof envelope.completion_percent === 'number' ? envelope.completion_percent : 0;

  if (paused) {
    return { block: false, allowedReason: 'paused' };
  }
  if (loopStatus === 'AWAITING_USER_SETUP' || loopStatus === 'AWAITING_CREDENTIALS') {
    return { block: false, allowedReason: loopStatus };
  }

  if (infiniteLoop) {
    return {
      block: true,
      reason: `Praxloop Infinite Loop is active (phase: ${phase}, cycle: ${cycle}, next_required_tool: ${nextTool}). Do not stop or summarize; continue immediately unless the user explicitly pauses, stops Infinite Loop, or creates .praxloop/stop.`,
    };
  }

  if (loopStatus === 'MUST_CONTINUE') {
    return {
      block: true,
      reason: `Praxloop build is in progress (phase: ${phase}, completion: ${pct}%, next_required_tool: ${nextTool}). Complete the build or pause the project before stopping.`,
    };
  }

  if (
    loopStatus === 'PRODUCTION_COMPLETE' ||
    loopStatus === 'AWAITING_BLUEPRINT_APPROVAL' ||
    loopStatus === 'AWAITING_USER_ACCEPTANCE'
  ) {
    return { block: false, allowedReason: loopStatus };
  }

  return { block: false, allowedReason: loopStatus || 'unknown' };
}

async function readStreamText(stream) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    return '';
  }
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function runStopHook({
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  cwd = process.cwd(),
  fetchImpl = globalThis.fetch,
  timeoutMs = STOP_HOOK_TIMEOUT_MS,
} = {}) {
  const onSigInt = () => {
    process.exit(0);
  };
  process.on('SIGINT', onSigInt);

  try {
    const rawInput = await readStreamText(stdin);
    let payload = {};
    if (rawInput.trim().length > 0) {
      try {
        const parsed = safeJsonParse(rawInput);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed;
        }
      } catch {
        // Tolerate invalid stdin JSON
      }
    }

    const targetCwd =
      typeof payload.cwd === 'string' && payload.cwd.trim().length > 0
        ? payload.cwd.trim()
        : cwd;

    const stopSentinelPath = path.join(targetCwd, '.praxloop', 'stop');
    if (fs.existsSync(stopSentinelPath)) {
      return 0;
    }

    const anchorRead = readPraxloopAnchor(targetCwd);
    if (!anchorRead.ok) {
      return 0;
    }

    const projectToken =
      typeof anchorRead.anchor.project_token === 'string'
        ? anchorRead.anchor.project_token.trim()
        : '';
    const endpoint =
      typeof anchorRead.anchor.endpoint === 'string'
        ? anchorRead.anchor.endpoint.trim()
        : '';

    if (!projectToken || !endpoint) {
      return 0;
    }

    let validatedEndpoint;
    try {
      validatedEndpoint = validateEndpointUrl(endpoint).toString();
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), [projectToken]);
      stderr.write(`[praxloop stop hook] Fail-open: ${msg}\n`);
      return 0;
    }

    let envelope;
    try {
      const rpcRes = await callMcpJsonRpc(
        validatedEndpoint,
        {
          jsonrpc: '2.0',
          id: 'praxloop-stop-hook',
          method: 'tools/call',
          params: {
            name: 'get_next_step',
            arguments: { project_token: projectToken, summary_only: true },
          },
        },
        { fetchImpl, timeoutMs }
      );
      envelope = extractLoopEnvelopeFromMcpResult(rpcRes);
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), [projectToken]);
      stderr.write(`[praxloop stop hook] Fail-open: ${msg}\n`);
      return 0;
    }

    const decision = evaluateStopHookEnvelope(envelope, { stopFileExists: false });
    if (decision.block) {
      const safeReason = redactSecrets(decision.reason, [projectToken]);
      stdout.write(JSON.stringify({ decision: 'block', reason: safeReason }) + '\n');
    }
    return 0;
  } finally {
    process.removeListener('SIGINT', onSigInt);
  }
}

export function renderClaudeStopHookScript() {
  return `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const TIMEOUT_MS = 5000;

process.on('SIGINT', () => {
  process.exit(0);
});

function safeJsonParse(raw) {
  return JSON.parse(raw, (key, value) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return undefined;
    }
    return value;
  });
}

function validateEndpointUrl(rawUrl) {
  const url = new URL(String(rawUrl ?? '').trim());
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (url.protocol === 'http:') {
    if (!isLoopback) {
      throw new Error('Insecure http endpoint rejected for non-loopback host.');
    }
  } else if (url.protocol !== 'https:') {
    throw new Error('Unsupported endpoint protocol.');
  }
  if (
    host === '0.0.0.0' ||
    host === '::' ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host.startsWith('::ffff:169.254.') ||
    host === '::ffff:0.0.0.0'
  ) {
    throw new Error('Rejected restricted or link-local endpoint host.');
  }
  return url;
}

function redact(text, token) {
  let out = typeof text === 'string' ? text : String(text ?? '');
  if (token) {
    out = out.split(token).join('pxl_***');
  }
  return out.replace(/pxl_[A-Za-z0-9_-]{6,}/g, 'pxl_***');
}

function parseSseJsonRpc(text, expectedId) {
  const blocks = text.split(/\\r?\\n\\r?\\n/);
  const messages = [];
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split(/\\r?\\n/)) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\\n').trim();
    if (!payload) continue;
    try {
      const obj = JSON.parse(payload);
      if (obj && typeof obj === 'object') messages.push(obj);
    } catch {
      // Ignore non-JSON frames
    }
  }
  if (expectedId !== undefined) {
    const match = messages.find((m) => m.id === expectedId);
    if (match) return match;
  }
  return messages[messages.length - 1] ?? null;
}

function extractEnvelope(rpcResponse) {
  if (!rpcResponse || typeof rpcResponse !== 'object') {
    throw new Error('Empty MCP response');
  }
  if (rpcResponse.error) {
    throw new Error(String(rpcResponse.error.message || 'MCP error'));
  }
  const result = rpcResponse.result;
  if (!result || typeof result !== 'object') {
    throw new Error('Missing MCP result');
  }
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  if (Array.isArray(result.content)) {
    const item = result.content.find((c) => c && c.type === 'text' && typeof c.text === 'string');
    if (item) return JSON.parse(item.text);
  }
  throw new Error('Missing envelope payload');
}

function evaluateEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') return { block: false };
  const infiniteLoop = Boolean(envelope?.state_snapshot?.infinite_loop);
  const loopStatus = typeof envelope.loop_status === 'string' ? envelope.loop_status : '';
  const phase = typeof envelope.phase === 'string' && envelope.phase ? envelope.phase : 'UNKNOWN';
  const nextTool =
    typeof envelope.next_required_tool === 'string' && envelope.next_required_tool
      ? envelope.next_required_tool
      : 'get_next_step';
  const stopReason =
    typeof envelope.stop_forbidden_reason === 'string' ? envelope.stop_forbidden_reason : '';
  const hasExplicitPaused = typeof envelope?.state_snapshot?.paused === 'boolean';
  const paused = hasExplicitPaused
    ? envelope.state_snapshot.paused
    : loopStatus === 'MUST_CONTINUE' && /paused/i.test(stopReason);
  const cycle =
    envelope?.state_snapshot?.improvement_cycle ??
    envelope?.state_snapshot?.loop_iteration ??
    1;
  const pct = typeof envelope.completion_percent === 'number' ? envelope.completion_percent : 0;

  if (paused) return { block: false };
  if (loopStatus === 'AWAITING_USER_SETUP' || loopStatus === 'AWAITING_CREDENTIALS') {
    return { block: false };
  }
  if (infiniteLoop) {
    return {
      block: true,
      reason: \`Praxloop Infinite Loop is active (phase: \${phase}, cycle: \${cycle}, next_required_tool: \${nextTool}). Do not stop or summarize; continue immediately unless the user explicitly pauses, stops Infinite Loop, or creates .praxloop/stop.\`,
    };
  }
  if (loopStatus === 'MUST_CONTINUE') {
    return {
      block: true,
      reason: \`Praxloop build is in progress (phase: \${phase}, completion: \${pct}%, next_required_tool: \${nextTool}). Complete the build or pause the project before stopping.\`,
    };
  }
  return { block: false };
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  if (raw.trim().length > 0) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed;
      }
    } catch {
      // Tolerate invalid stdin JSON
    }
  }

  const targetCwd =
    typeof payload.cwd === 'string' && payload.cwd.trim().length > 0
      ? payload.cwd.trim()
      : process.cwd();

  if (fs.existsSync(path.join(targetCwd, '.praxloop', 'stop'))) {
    return 0;
  }

  const anchorPath = path.join(targetCwd, '.praxloop.json');
  let anchorStat;
  try {
    anchorStat = fs.lstatSync(anchorPath);
  } catch {
    return 0;
  }
  if (anchorStat.isSymbolicLink() || !anchorStat.isFile()) {
    return 0;
  }

  let anchor;
  try {
    anchor = safeJsonParse(fs.readFileSync(anchorPath, 'utf8'));
  } catch {
    return 0;
  }

  const token = typeof anchor?.project_token === 'string' ? anchor.project_token.trim() : '';
  const endpoint = typeof anchor?.endpoint === 'string' ? anchor.endpoint.trim() : '';
  if (!token || !endpoint) {
    return 0;
  }

  let url;
  try {
    url = validateEndpointUrl(endpoint);
  } catch (err) {
    const msg = redact(err instanceof Error ? err.message : String(err), token);
    process.stderr.write(\`[praxloop stop hook] Fail-open: \${msg}\\n\`);
    return 0;
  }

  let envelope;
  try {
    const res = await fetch(url.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'praxloop-stop-hook',
        method: 'tools/call',
        params: {
          name: 'get_next_step',
          arguments: { project_token: token, summary_only: true },
        },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(\`HTTP \${res.status}\`);
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rpc = contentType.includes('text/event-stream')
      ? parseSseJsonRpc(text, 'praxloop-stop-hook')
      : JSON.parse(text);
    envelope = extractEnvelope(rpc);
  } catch (err) {
    const msg = redact(err instanceof Error ? err.message : String(err), token);
    process.stderr.write(\`[praxloop stop hook] Fail-open: \${msg}\\n\`);
    return 0;
  }

  const decision = evaluateEnvelope(envelope);
  if (decision.block) {
    const safeReason = redact(decision.reason, token);
    process.stdout.write(JSON.stringify({ decision: 'block', reason: safeReason }) + '\\n');
  }
  return 0;
}

const code = await main();
process.exit(code);
`;
}

export function mergeClaudeStopHookSettings(existingText, hookCommand) {
  const trimmed = typeof existingText === 'string' ? existingText.trim() : '';
  let root = {};
  if (trimmed.length > 0) {
    const parsed = safeJsonParse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Existing Claude settings.json must be a JSON object.');
    }
    root = parsed;
  }

  const existingHooks =
    root.hooks && typeof root.hooks === 'object' && !Array.isArray(root.hooks) ? root.hooks : {};
  const existingStopList = Array.isArray(existingHooks.Stop) ? existingHooks.Stop : [];

  const cleanedStopList = [];
  for (const matcherGroup of existingStopList) {
    if (!matcherGroup || typeof matcherGroup !== 'object') continue;
    const innerHooks = Array.isArray(matcherGroup.hooks) ? matcherGroup.hooks : [];
    const remainingHooks = innerHooks.filter(
      (h) => !(h && typeof h === 'object' && isPraxloopStopHookCommand(h.command))
    );
    if (remainingHooks.length > 0) {
      cleanedStopList.push({
        ...matcherGroup,
        hooks: remainingHooks,
      });
    }
  }

  cleanedStopList.push({
    matcher: '*',
    hooks: [
      {
        type: 'command',
        command: hookCommand,
      },
    ],
  });

  const next = {
    ...root,
    hooks: {
      ...existingHooks,
      Stop: cleanedStopList,
    },
  };

  return JSON.stringify(next, null, 2) + '\n';
}

export function installClaudeStopHook({
  projectDir,
  homeDir = os.homedir(),
  globalHook = false,
}) {
  const claudeDir = globalHook ? path.join(homeDir, '.claude') : path.join(projectDir, '.claude');
  const hooksDir = path.join(claudeDir, 'hooks');
  const hookPath = path.join(hooksDir, STOP_HOOK_FILENAME);
  const settingsPath = path.join(claudeDir, 'settings.json');

  fs.mkdirSync(hooksDir, { recursive: true });
  const hookBackupPath = backupFile(hookPath);
  fs.writeFileSync(hookPath, renderClaudeStopHookScript(), { encoding: 'utf8', mode: 0o755 });

  const hookCommand = globalHook
    ? `node "${hookPath}"`
    : 'node ".claude/hooks/praxloop-stop.mjs"';

  const existingSettings = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : '';
  const settingsBackupPath = backupFile(settingsPath);
  const nextSettings = mergeClaudeStopHookSettings(existingSettings, hookCommand);
  fs.writeFileSync(settingsPath, nextSettings, 'utf8');

  return {
    scope: globalHook ? 'global' : 'local',
    hookPath,
    hookBackupPath,
    settingsPath,
    settingsBackupPath,
    command: hookCommand,
  };
}

function inspectClaudeSettingsStopHook(settingsPath) {
  if (!fs.existsSync(settingsPath)) {
    return { exists: false, configured: false, command: null, error: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const stopList = Array.isArray(parsed?.hooks?.Stop) ? parsed.hooks.Stop : [];
    for (const group of stopList) {
      const inner = Array.isArray(group?.hooks) ? group.hooks : [];
      for (const h of inner) {
        if (h && typeof h === 'object' && isPraxloopStopHookCommand(h.command)) {
          return { exists: true, configured: true, command: h.command, error: null };
        }
      }
    }
    return { exists: true, configured: false, command: null, error: null };
  } catch (err) {
    return {
      exists: true,
      configured: false,
      command: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function detectClaudeStopHook({ projectDir, homeDir = os.homedir() }) {
  const localSettingsPath = path.join(projectDir, '.claude', 'settings.json');
  const localScriptPath = path.join(projectDir, '.claude', 'hooks', STOP_HOOK_FILENAME);
  const globalSettingsPath = path.join(homeDir, '.claude', 'settings.json');
  const globalScriptPath = path.join(homeDir, '.claude', 'hooks', STOP_HOOK_FILENAME);

  const localSettings = inspectClaudeSettingsStopHook(localSettingsPath);
  const globalSettings = inspectClaudeSettingsStopHook(globalSettingsPath);

  return {
    local: {
      settingsPath: localSettingsPath,
      scriptPath: localScriptPath,
      scriptExists: fs.existsSync(localScriptPath),
      ...localSettings,
    },
    global: {
      settingsPath: globalSettingsPath,
      scriptPath: globalScriptPath,
      scriptExists: fs.existsSync(globalScriptPath),
      ...globalSettings,
    },
    configured: Boolean(
      (localSettings.configured && fs.existsSync(localScriptPath)) ||
        (globalSettings.configured && fs.existsSync(globalScriptPath))
    ),
  };
}
