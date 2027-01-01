import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import { authPersistenceReady, firebaseAuth, googleProvider, stageFirestore } from '../firebase';
import { OwnerVaultAccessError, resolveOwnerVault } from '../owner-vault';
import { chooseNewerEnvelope, omitUndefinedDeep, type VaultRecordEnvelope, type VaultSyncStatus } from '../vaultSync';
import { markSession } from './session';

export interface StageCloud {
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  pushRecord: (store: string, record: VaultRecordEnvelope<Record<string, unknown>>) => Promise<void>;
  dispose: () => void;
}

export interface ConnectOptions {
  getLocalMap: (store: string) => Map<string, VaultRecordEnvelope<Record<string, unknown>>>;
  applyRemoteRecords: (store: string, incoming: VaultRecordEnvelope<Record<string, unknown>>[]) => void;
  reportStatus: (state: { status: VaultSyncStatus; signedIn: boolean; message?: string }) => void;
}

const STORES = ['scripts', 'sessions', 'meta'] as const;

export function connectStageCloud(opts: ConnectOptions): StageCloud {
  let active = true;
  let unsubs: Unsubscribe[] = [];
  let vaultId: string | undefined;

  const pushRecord = async (store: string, record: VaultRecordEnvelope<Record<string, unknown>>) => {
    if (!vaultId) return;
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
      await setDoc(doc(stageFirestore, 'stage_users', vaultId, store, record.id), clean);
      opts.reportStatus({ status: 'synced', signedIn: true });
    } catch (err) {
      opts.reportStatus({
        status: navigator.onLine ? 'action-needed' : 'offline',
        signedIn: true,
        message: err instanceof Error ? err.message : 'Sync write failed.',
      });
    }
  };

  const unsubAuth = onAuthStateChanged(firebaseAuth, async (nextUser) => {
    unsubs.forEach((u) => u());
    unsubs = [];
    vaultId = undefined;
    if (!active) return;
    if (!nextUser) {
      markSession(false);
      opts.reportStatus({ status: 'signed-out', signedIn: false });
      return;
    }
    markSession(true);
    opts.reportStatus({ status: 'syncing', signedIn: true });
    try {
      await authPersistenceReady;
      const membership = await resolveOwnerVault(stageFirestore, nextUser);
      if (!active) return;
      vaultId = membership.vaultId;
      const seeded = new Set<string>();

      for (const storeName of STORES) {
        const colRef = collection(stageFirestore, 'stage_users', membership.vaultId, storeName);
        const unsub = onSnapshot(
          colRef,
          (snap) => {
            if (!active) return;
            const localMap = opts.getLocalMap(storeName);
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
              if (
                winner === remote
                && (!local || local.updatedAtMs !== remote.updatedAtMs || local.clientId !== remote.clientId || local.deleted !== remote.deleted)
              ) {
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

            if (toApply.length > 0) opts.applyRemoteRecords(storeName, toApply);
            for (const item of toPush) void pushRecord(storeName, item);
            opts.reportStatus({ status: navigator.onLine ? 'synced' : 'offline', signedIn: true });
          },
          (err) => {
            if (!active) return;
            opts.reportStatus({
              status: navigator.onLine ? 'action-needed' : 'offline',
              signedIn: true,
              message: err.message || 'Could not read owner vault.',
            });
          },
        );
        unsubs.push(unsub);
      }
    } catch (err) {
      if (!active) return;
      opts.reportStatus({
        status: 'action-needed',
        signedIn: true,
        message: err instanceof OwnerVaultAccessError ? err.message : err instanceof Error ? err.message : 'Sign-in failed.',
      });
    }
  });

  return {
    pushRecord,
    signIn: async () => {
      opts.reportStatus({ status: 'syncing', signedIn: false });
      try {
        await authPersistenceReady;
        await signInWithPopup(firebaseAuth, googleProvider);
      } catch (err) {
        opts.reportStatus({
          status: 'action-needed',
          signedIn: false,
          message: err instanceof Error ? err.message : 'Sign-in cancelled.',
        });
      }
    },
    signOut: async () => {
      await firebaseSignOut(firebaseAuth);
      vaultId = undefined;
      markSession(false);
      opts.reportStatus({ status: 'signed-out', signedIn: false });
    },
    dispose: () => {
      active = false;
      unsubs.forEach((u) => u());
      unsubAuth();
    },
  };
}
