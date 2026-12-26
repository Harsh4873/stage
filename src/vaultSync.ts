import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import { authPersistenceReady, firebaseAuth, googleProvider, stageFirestore } from './firebase';
import { OwnerVaultAccessError, resolveOwnerVault } from './owner-vault';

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

export function useStageSync(
  getLocalMap: (store: string) => Map<string, VaultRecordEnvelope<Record<string, unknown>>>,
  applyRemoteRecords: (store: string, incoming: VaultRecordEnvelope<Record<string, unknown>>[]) => void,
) {
  const stores = ['scripts', 'sessions', 'meta'] as const;
  const [status, setStatus] = useState<VaultSyncStatus>('signed-out');
  const [user, setUser] = useState<User | null>(null);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const vaultIdRef = useRef<string | undefined>(undefined);
  const getLocalRef = useRef(getLocalMap);
  const applyRemoteRef = useRef(applyRemoteRecords);
  getLocalRef.current = getLocalMap;
  applyRemoteRef.current = applyRemoteRecords;

  const pushRecord = useCallback(async (store: string, record: VaultRecordEnvelope<Record<string, unknown>>) => {
    const vid = vaultIdRef.current;
    if (!vid) return;
    try {
      const clean = omitUndefinedDeep(
        record.deleted
          ? {
              schemaVersion: 1,
              id: record.id,
              updatedAtMs: Math.round(record.updatedAtMs),
              clientId: record.clientId,
              deleted: true,
            }
          : {
              schemaVersion: 1,
              id: record.id,
              updatedAtMs: Math.round(record.updatedAtMs),
              clientId: record.clientId,
              deleted: false,
              data: record.data ?? {},
            },
      );
      await setDoc(doc(stageFirestore, 'stage_users', vid, store, record.id), clean);
      setStatus('synced');
      setMessage(undefined);
    } catch (err) {
      setStatus(navigator.onLine ? 'action-needed' : 'offline');
      setMessage(err instanceof Error ? err.message : 'Sync write failed.');
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubs: Unsubscribe[] = [];

    const unsubAuth = onAuthStateChanged(firebaseAuth, async (nextUser) => {
      unsubs.forEach((u) => u());
      unsubs = [];
      vaultIdRef.current = undefined;
      if (!active) return;
      setUser(nextUser);
      if (!nextUser) {
        setStatus('signed-out');
        setMessage(undefined);
        return;
      }
      setStatus('syncing');
      try {
        await authPersistenceReady;
        const membership = await resolveOwnerVault(stageFirestore, nextUser);
        if (!active) return;
        vaultIdRef.current = membership.vaultId;
        const seeded = new Set<string>();

        for (const storeName of stores) {
          const colRef = collection(stageFirestore, 'stage_users', membership.vaultId, storeName);
          const unsub = onSnapshot(
            colRef,
            (snap) => {
              if (!active) return;
              const localMap = getLocalRef.current(storeName);
              const remoteIds = new Set<string>();
              const toApply: VaultRecordEnvelope<Record<string, unknown>>[] = [];
              const toPush: VaultRecordEnvelope<Record<string, unknown>>[] = [];

              for (const docSnap of snap.docs) {
                const raw = docSnap.data() as Record<string, unknown>;
                if (
                  raw.schemaVersion !== 1
                  || typeof raw.id !== 'string'
                  || typeof raw.updatedAtMs !== 'number'
                  || typeof raw.clientId !== 'string'
                  || typeof raw.deleted !== 'boolean'
                ) {
                  continue;
                }
                const remote: VaultRecordEnvelope<Record<string, unknown>> = {
                  schemaVersion: 1,
                  id: raw.id,
                  updatedAtMs: raw.updatedAtMs,
                  clientId: raw.clientId,
                  deleted: raw.deleted,
                  data: raw.deleted ? undefined : (raw.data as Record<string, unknown> | undefined),
                };
                remoteIds.add(remote.id);
                const local = localMap.get(remote.id);
                const winner = chooseNewerEnvelope(local, remote);
                if (winner === remote && (!local || local.updatedAtMs !== remote.updatedAtMs || local.clientId !== remote.clientId || local.deleted !== remote.deleted)) {
                  toApply.push(remote);
                } else if (local && winner === local && (local.updatedAtMs !== remote.updatedAtMs || local.clientId !== remote.clientId)) {
                  toPush.push(local);
                }
              }

              if (!seeded.has(storeName)) {
                seeded.add(storeName);
                for (const [id, local] of localMap.entries()) {
                  if (!remoteIds.has(id)) toPush.push(local);
                }
              }

              if (toApply.length > 0) applyRemoteRef.current(storeName, toApply);
              for (const item of toPush) void pushRecord(storeName, item);
              setStatus(navigator.onLine ? 'synced' : 'offline');
              setMessage(undefined);
            },
            (err) => {
              if (!active) return;
              setStatus(navigator.onLine ? 'action-needed' : 'offline');
              setMessage(err.message || 'Could not read owner vault.');
            },
          );
          unsubs.push(unsub);
        }
      } catch (err) {
        if (!active) return;
        setStatus('action-needed');
        setMessage(err instanceof OwnerVaultAccessError ? err.message : err instanceof Error ? err.message : 'Sign-in failed.');
      }
    });

    return () => {
      active = false;
      unsubs.forEach((u) => u());
      unsubAuth();
    };
  }, [pushRecord]);

  const signIn = useCallback(async () => {
    setStatus('syncing');
    try {
      await authPersistenceReady;
      await signInWithPopup(firebaseAuth, googleProvider);
    } catch (err) {
      setStatus('action-needed');
      setMessage(err instanceof Error ? err.message : 'Sign-in cancelled.');
    }
  }, []);

  const signOut = useCallback(async () => {
    await firebaseSignOut(firebaseAuth);
    vaultIdRef.current = undefined;
    setStatus('signed-out');
    setMessage(undefined);
  }, []);

  return useMemo(
    () => ({ status, user, message, signIn, signOut, pushRecord }),
    [status, user, message, signIn, signOut, pushRecord],
  );
}
