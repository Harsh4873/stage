import type { VaultRecordEnvelope } from '../vaultSync';

export type StageStore = Record<'scripts' | 'sessions' | 'meta', Record<string, VaultRecordEnvelope<Record<string, unknown>>>>;

export interface ParsedStageBackup {
  store: StageStore;
  scripts: number;
  sessions: number;
  skipped: number;
}

function isEnvelope(value: unknown): value is VaultRecordEnvelope<Record<string, unknown>> {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.schemaVersion === 1
    && typeof v.id === 'string'
    && typeof v.updatedAtMs === 'number'
    && typeof v.clientId === 'string'
    && typeof v.deleted === 'boolean'
  );
}

export function parseStageBackup(jsonText: string): ParsedStageBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('That file does not look like a Stage backup.');
  }
  const raw = parsed as Record<string, unknown>;
  if (!raw.scripts || typeof raw.scripts !== 'object') {
    throw new Error('No scripts were found in that backup.');
  }

  const store: StageStore = { scripts: {}, sessions: {}, meta: {} };
  let skipped = 0;

  for (const key of ['scripts', 'sessions', 'meta'] as const) {
    const col = raw[key];
    if (!col || typeof col !== 'object') continue;
    for (const [id, entry] of Object.entries(col as Record<string, unknown>)) {
      if (isEnvelope(entry)) {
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

export function mergeStageBackup(current: StageStore, incoming: StageStore, mode: 'add' | 'replace'): StageStore {
  if (mode === 'replace') {
    return {
      scripts: { ...incoming.scripts },
      sessions: { ...incoming.sessions },
      meta: { ...incoming.meta },
    };
  }
  const out: StageStore = {
    scripts: { ...current.scripts },
    sessions: { ...current.sessions },
    meta: { ...current.meta },
  };
  for (const key of ['scripts', 'sessions', 'meta'] as const) {
    for (const [id, env] of Object.entries(incoming[key])) {
      const existing = out[key][id];
      if (!existing || env.updatedAtMs > existing.updatedAtMs) {
        out[key][id] = env;
      }
    }
  }
  return out;
}
