import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertNotSymlink } from './config.mjs';

export const PREFS_FILENAME = '.praxloop-prefs.json';

export const VALID_DECISIONS = new Set(['always_allow', 'always_deny']);
export const VALID_SKILLS_MODES = new Set(['none', 'installed_only', 'github_and_installed']);
export const VALID_RESEARCH_DEPTHS = new Set(['none', 'standard', 'deep']);
export const VALID_CHECKPOINTS_MODES = new Set(['none', 'uat', 'blueprint_and_uat']);

export const BOOLEAN_PREF_KEYS = new Set([
  'multi_cli',
  'plan_review',
  'require_reasoning',
  'load_repo_rules',
  'infinite_loop',
  'user_rules_confirmed',
  'cli_roles_confirmed',
  'cli_auto_approve',
]);

export const ARRAY_PREF_KEYS = new Set(['detected_clis', 'enabled_clis']);
export const RECORD_PREF_KEYS = new Set(['decisions', 'cli_role_mapping', 'model_routing']);

export const ALLOWED_PREF_KEYS = new Set([
  'version',
  'decisions',
  'skills_mode',
  'research_depth',
  'checkpoints_mode',
  ...BOOLEAN_PREF_KEYS,
  ...ARRAY_PREF_KEYS,
  'cli_role_mapping',
  'model_routing',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_MODEL_NAME_REGEX = /^[A-Za-z0-9._:/-]{1,64}$/;

function isSafeKey(value, maxLen = 128) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value) &&
    !FORBIDDEN_KEYS.has(value) &&
    !/^__/i.test(value.trim())
  );
}

function isSafeIdentifier(value) {
  return isSafeKey(value, 64);
}

function isSafeModelName(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    SAFE_MODEL_NAME_REGEX.test(trimmed) &&
    !FORBIDDEN_KEYS.has(trimmed) &&
    !/^__/i.test(trimmed) &&
    !trimmed.startsWith('-')
  );
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function getPrefsPath(homeDir = os.homedir()) {
  return path.join(homeDir, PREFS_FILENAME);
}

export function validateSavedPreferences(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { valid: false, errors: ['Preferences must be a plain JSON object.'] };
  }

  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push(`Forbidden key "${key}".`);
      continue;
    }
    if (!ALLOWED_PREF_KEYS.has(key)) {
      errors.push(`Unknown preference key "${key}".`);
      continue;
    }

    const val = input[key];
    if (val === undefined) continue;

    if (key === 'version') {
      if (val !== 1) {
        errors.push('version must be 1.');
      }
    } else if (key === 'skills_mode') {
      if (typeof val !== 'string' || !VALID_SKILLS_MODES.has(val)) {
        errors.push(`skills_mode must be one of: ${[...VALID_SKILLS_MODES].join(', ')}.`);
      }
    } else if (key === 'research_depth') {
      if (typeof val !== 'string' || !VALID_RESEARCH_DEPTHS.has(val)) {
        errors.push(`research_depth must be one of: ${[...VALID_RESEARCH_DEPTHS].join(', ')}.`);
      }
    } else if (key === 'checkpoints_mode') {
      if (typeof val !== 'string' || !VALID_CHECKPOINTS_MODES.has(val)) {
        errors.push(`checkpoints_mode must be one of: ${[...VALID_CHECKPOINTS_MODES].join(', ')}.`);
      }
    } else if (BOOLEAN_PREF_KEYS.has(key)) {
      if (typeof val !== 'boolean') {
        errors.push(`${key} must be a boolean.`);
      }
    } else if (ARRAY_PREF_KEYS.has(key)) {
      if (!Array.isArray(val) || val.length > 20 || !val.every(isSafeIdentifier)) {
        errors.push(`${key} must be an array of at most 20 safe string identifiers.`);
      }
    } else if (key === 'decisions') {
      if (!isPlainObject(val)) {
        errors.push('decisions must be an object.');
      } else {
        const entries = Object.entries(val);
        if (entries.length > 50) {
          errors.push('decisions may contain at most 50 entries.');
        }
        for (const [qId, decision] of entries) {
          if (!isSafeKey(qId)) {
            errors.push(`Invalid decisions key "${qId}".`);
          }
          if (typeof decision !== 'string' || !VALID_DECISIONS.has(decision)) {
            errors.push(`decisions.${qId} must be "always_allow" or "always_deny".`);
          }
        }
      }
    } else if (key === 'cli_role_mapping') {
      if (!isPlainObject(val)) {
        errors.push('cli_role_mapping must be an object.');
      } else {
        const entries = Object.entries(val);
        if (entries.length > 20) {
          errors.push('cli_role_mapping may contain at most 20 keys.');
        }
        for (const [roleKey, cliVal] of entries) {
          if (!isSafeKey(roleKey)) {
            errors.push(`Invalid cli_role_mapping key "${roleKey}".`);
          }
          if (!isSafeIdentifier(cliVal)) {
            errors.push(`cli_role_mapping.${roleKey} must be a valid identifier.`);
          }
        }
      }
    } else if (key === 'model_routing') {
      if (!isPlainObject(val)) {
        errors.push('model_routing must be an object.');
      } else {
        const entries = Object.entries(val);
        if (entries.length > 20) {
          errors.push('model_routing may contain at most 20 keys.');
        }
        for (const [roleKey, modelVal] of entries) {
          if (!isSafeKey(roleKey)) {
            errors.push(`Invalid model_routing key "${roleKey}".`);
          }
          if (!isSafeModelName(modelVal)) {
            errors.push(`model_routing.${roleKey} must be a valid model name.`);
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function readSavedPreferences(homeDir = os.homedir()) {
  const prefsPath = getPrefsPath(homeDir);
  try {
    assertNotSymlink(prefsPath);
  } catch (err) {
    return {
      exists: true,
      valid: false,
      prefsPath,
      prefs: null,
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
  if (!fs.existsSync(prefsPath)) {
    return {
      exists: false,
      valid: true,
      prefsPath,
      prefs: null,
      errors: [],
    };
  }
  let raw;
  try {
    raw = fs.readFileSync(prefsPath, 'utf8');
  } catch (err) {
    return {
      exists: true,
      valid: false,
      prefsPath,
      prefs: null,
      errors: [`Failed to read ${prefsPath}: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      exists: true,
      valid: false,
      prefsPath,
      prefs: null,
      errors: [`Invalid JSON in ${prefsPath}: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
  const check = validateSavedPreferences(parsed);
  return {
    exists: true,
    valid: check.valid,
    prefsPath,
    prefs: parsed,
    errors: check.errors,
  };
}

export function writeSavedPreferences(homeDir, prefs) {
  const normalized = { version: 1, ...prefs };
  const check = validateSavedPreferences(normalized);
  if (!check.valid) {
    throw new Error(check.errors.join(' '));
  }
  const prefsPath = getPrefsPath(homeDir);
  assertNotSymlink(prefsPath);
  fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
  let backupPath = null;
  if (fs.existsSync(prefsPath)) {
    backupPath = `${prefsPath}.bak`;
    assertNotSymlink(backupPath);
    fs.copyFileSync(prefsPath, backupPath);
    try {
      fs.chmodSync(backupPath, 0o600);
    } catch {
      // Best-effort on Windows
    }
  }
  const tmpPath = `${prefsPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
  const serialized = JSON.stringify(normalized, null, 2) + '\n';
  fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  try {
    const roundTrip = validateSavedPreferences(JSON.parse(fs.readFileSync(tmpPath, 'utf8')));
    if (!roundTrip.valid) {
      throw new Error(roundTrip.errors.join(' '));
    }
    fs.renameSync(tmpPath, prefsPath);
    try {
      fs.chmodSync(prefsPath, 0o600);
    } catch {
      // Best-effort on Windows
    }
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
  return { prefsPath, backupPath, prefs: normalized };
}

function parseBooleanValue(rawValue, key) {
  if (typeof rawValue === 'boolean') return rawValue;
  if (typeof rawValue === 'string') {
    const lower = rawValue.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  throw new Error(`${key} must be "true" or "false".`);
}

function parseArrayValue(rawValue, key) {
  if (Array.isArray(rawValue)) return rawValue;
  const trimmed = String(rawValue ?? '').trim();
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new Error(`${key} must be a JSON array.`);
    }
    return parsed.map((v) => String(v).trim()).filter(Boolean);
  }
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseObjectValue(rawValue, key) {
  if (isPlainObject(rawValue)) return rawValue;
  try {
    const parsed = JSON.parse(String(rawValue ?? ''));
    if (!isPlainObject(parsed)) {
      throw new Error(`${key} must be a JSON object.`);
    }
    return parsed;
  } catch (err) {
    throw new Error(`Invalid JSON object for ${key}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function setSavedPreference(homeDir, key, rawValue) {
  if (!key || typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) {
    throw new Error(`Invalid preference key "${String(key)}".`);
  }

  const currentRead = readSavedPreferences(homeDir);
  if (currentRead.exists && !currentRead.valid) {
    throw new Error(`Existing ${currentRead.prefsPath} is invalid: ${currentRead.errors.join(' ')}`);
  }
  const next = currentRead.prefs && isPlainObject(currentRead.prefs) ? { ...currentRead.prefs } : { version: 1 };

  if (key.startsWith('decisions.')) {
    const questionId = key.slice('decisions.'.length).trim();
    if (!isSafeKey(questionId)) {
      throw new Error(`Invalid decisions key "${questionId}".`);
    }
    const decisionVal = String(rawValue ?? '').trim();
    if (!VALID_DECISIONS.has(decisionVal)) {
      throw new Error(`decisions.${questionId} must be "always_allow" or "always_deny".`);
    }
    const existingDecisions = isPlainObject(next.decisions) ? { ...next.decisions } : {};
    existingDecisions[questionId] = decisionVal;
    next.decisions = existingDecisions;
    return writeSavedPreferences(homeDir, next);
  }

  if (!ALLOWED_PREF_KEYS.has(key)) {
    throw new Error(`Unknown preference key "${key}". Allowed: ${[...ALLOWED_PREF_KEYS].join(', ')}, decisions.<id>`);
  }

  if (key === 'version') {
    const num = Number(rawValue);
    if (num !== 1) throw new Error('version must be 1.');
    next.version = 1;
  } else if (BOOLEAN_PREF_KEYS.has(key)) {
    next[key] = parseBooleanValue(rawValue, key);
  } else if (ARRAY_PREF_KEYS.has(key)) {
    next[key] = parseArrayValue(rawValue, key);
  } else if (RECORD_PREF_KEYS.has(key)) {
    next[key] = parseObjectValue(rawValue, key);
  } else {
    next[key] = String(rawValue ?? '').trim();
  }

  return writeSavedPreferences(homeDir, next);
}

export function clearSavedPreferences(homeDir = os.homedir()) {
  const prefsPath = getPrefsPath(homeDir);
  assertNotSymlink(prefsPath);
  if (!fs.existsSync(prefsPath)) {
    return { existed: false, prefsPath, backupPath: null };
  }
  const backupPath = `${prefsPath}.bak`;
  assertNotSymlink(backupPath);
  fs.copyFileSync(prefsPath, backupPath);
  try {
    fs.chmodSync(backupPath, 0o600);
  } catch {
    // Best-effort on Windows
  }
  fs.unlinkSync(prefsPath);
  return { existed: true, prefsPath, backupPath };
}
