export type VaultSyncStatus = 'signed-out' | 'syncing' | 'synced' | 'offline' | 'action-needed';

export interface VaultRecordEnvelope<T = Record<string, unknown>> {
  schemaVersion: 1;
  id: string;
  updatedAtMs: number;
  clientId: string;
  deleted: boolean;
  data?: T;
}

export function omitUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => omitUndefinedDeep(item)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = omitUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

export function getOrCreateClientId(storageKey: string): string {
  try {
    const existing = localStorage.getItem(storageKey);
    if (existing && /^[A-Za-z0-9_-]{8,128}$/.test(existing)) return existing;
    const generated = `cli_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
    localStorage.setItem(storageKey, generated);
    return generated;
  } catch {
    return `cli_mem_${Date.now().toString(36)}`;
  }
}

export function chooseNewerEnvelope<T>(
  local: VaultRecordEnvelope<T> | undefined,
  remote: VaultRecordEnvelope<T>,
): VaultRecordEnvelope<T> {
  if (!local) return remote;
  if (remote.updatedAtMs !== local.updatedAtMs) {
    return remote.updatedAtMs > local.updatedAtMs ? remote : local;
  }
  return remote.clientId >= local.clientId ? remote : local;
}
