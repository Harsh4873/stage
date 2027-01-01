import { chooseNewerEnvelope, type VaultRecordEnvelope } from '../vaultSync';

export type StageStore = Record<'scripts' | 'sessions' | 'meta', Record<string, VaultRecordEnvelope<Record<string, unknown>>>>;

export interface ParsedStageBackup {
  store: StageStore;
  scripts: number;
  sessions: number;
  skipped: number;
}

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidPayload(storeKey: keyof StageStore, data: Record<string, unknown>): boolean {
  if (storeKey === 'scripts') {
    return typeof data.title === 'string' && typeof data.content === 'string';
  }
  if (storeKey === 'sessions') {
    return typeof data.dateIso === 'string' && typeof data.scriptTitle === 'string' && typeof data.durationSec === 'number';
  }
  return true;
}

function isEnvelope(value: unknown, expectedId: string, storeKey: keyof StageStore): value is VaultRecordEnvelope<Record<string, unknown>> {
  if (!isPlainObject(value)) return false;
  if (
    value.schemaVersion !== 1
    || value.id !== expectedId
    || typeof value.updatedAtMs !== 'number'
    || !Number.isFinite(value.updatedAtMs)
    || value.updatedAtMs < 0
    || typeof value.clientId !== 'string'
    || !CLIENT_ID_RE.test(value.clientId)
    || typeof value.deleted !== 'boolean'
  ) {
    return false;
  }
  if (!value.deleted) {
    if (!isPlainObject(value.data)) return false;
    if (!isValidPayload(storeKey, value.data)) return false;
  }
  return true;
}

export function parseStageBackup(jsonText: string): ParsedStageBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('That file does not look like a Stage backup.');
  }
  if (!isPlainObject(parsed.scripts)) {
    throw new Error('No scripts were found in that backup.');
  }

  const store: StageStore = { scripts: {}, sessions: {}, meta: {} };
  let skipped = 0;

  for (const key of ['scripts', 'sessions', 'meta'] as const) {
    const col = parsed[key];
    if (!isPlainObject(col)) continue;
    for (const [id, entry] of Object.entries(col)) {
      if (isEnvelope(entry, id, key)) {
        store[key][id] = entry;
      } else {
        skipped += 1;
      }
    }
  }

  const scripts = Object.values(store.scripts).filter((env) => !env.deleted).length;
  const sessions = Object.values(store.sessions).filter((env) => !env.deleted).length;
  return { store, scripts, sessions, skipped };
}

export function mergeStageBackup(
  current: StageStore,
  incoming: StageStore,
  mode: 'add' | 'replace',
  clientId = 'cli_backup00',
  nowMs = Date.now(),
): { next: StageStore; changed: Array<{ store: keyof StageStore; env: VaultRecordEnvelope<Record<string, unknown>> }> } {
  const out: StageStore = { scripts: {}, sessions: {}, meta: {} };
  const changed: Array<{ store: keyof StageStore; env: VaultRecordEnvelope<Record<string, unknown>> }> = [];

  if (mode === 'replace') {
    for (const key of ['scripts', 'sessions', 'meta'] as const) {
      for (const [id, env] of Object.entries(incoming[key])) {
        const existing = current[key][id];
        const stamped = existing && env.updatedAtMs <= existing.updatedAtMs
          ? { ...env, updatedAtMs: existing.updatedAtMs + 1, clientId }
          : env;
        out[key][id] = stamped;
        changed.push({ store: key, env: stamped });
      }
      // Write tombstones for records removed by replace so cloud sync does not resurrect them.
      for (const [id, existing] of Object.entries(current[key])) {
        if (!(id in incoming[key]) && !existing.deleted) {
          const tomb: VaultRecordEnvelope<Record<string, unknown>> = {
            schemaVersion: 1,
            id,
            updatedAtMs: Math.max(nowMs, existing.updatedAtMs + 1),
            clientId,
            deleted: true,
          };
          out[key][id] = tomb;
          changed.push({ store: key, env: tomb });
        }
      }
    }
    return { next: out, changed };
  }

  for (const key of ['scripts', 'sessions', 'meta'] as const) {
    out[key] = { ...current[key] };
    for (const [id, env] of Object.entries(incoming[key])) {
      const existing = out[key][id];
      const winner = chooseNewerEnvelope(existing, env);
      if (winner === env && (!existing || existing.updatedAtMs !== env.updatedAtMs || existing.clientId !== env.clientId || existing.deleted !== env.deleted)) {
        out[key][id] = env;
        changed.push({ store: key, env });
      }
    }
  }
  return { next: out, changed };
}
