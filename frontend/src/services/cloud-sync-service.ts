import { doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { getFirebaseAuthClient, getFirebaseFirestoreDb } from './firebase-client';
import { ActiveWorkspace, AppStorage } from './app-storage';

const DEVICE_ID = `dev_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
const MAX_FIRESTORE_PAYLOAD_BYTES = 880_000;

export interface WorkspaceCloudPayload {
  uid: string;
  env: ActiveWorkspace;
  updatedAt: string;
  updatedAtMs: number;
  updatedByDevice: string;
  perfil?: any;
  clientes?: any[];
  anuncios?: any[];
  metas?: any;
  biblioteca?: any[];
  equipe?: any[];
  leads?: any[];
}

function buildSafeCloudPayload(uid: string, env: ActiveWorkspace): WorkspaceCloudPayload {
  const now = Date.now();
  const base: WorkspaceCloudPayload = {
    uid,
    env,
    updatedAt: new Date(now).toISOString(),
    updatedAtMs: now,
    updatedByDevice: DEVICE_ID,
    perfil: AppStorage.getProfile(env),
    clientes: AppStorage.getClients(env),
    anuncios: AppStorage.getAds(env),
    metas: AppStorage.getMetas(env),
    biblioteca: AppStorage.getDocuments(env),
    ...(env === 'empresa'
      ? {
          equipe: AppStorage.getTeamMembers(),
          leads: AppStorage.getLeads(),
        }
      : {}),
  };

  // Ensure total serialized JSON stays safely below Firestore's 1 MiB document limit
  const serializedSize = () => {
    try {
      return new Blob([JSON.stringify(base)]).size;
    } catch {
      return JSON.stringify(base).length;
    }
  };

  if (serializedSize() > MAX_FIRESTORE_PAYLOAD_BYTES && Array.isArray(base.biblioteca)) {
    base.biblioteca = base.biblioteca.map((d) => ({
      ...d,
      contentDataUrl:
        typeof d?.contentDataUrl === 'string' && d.contentDataUrl.length > 40_000
          ? undefined
          : d?.contentDataUrl,
    }));
  }

  if (serializedSize() > MAX_FIRESTORE_PAYLOAD_BYTES && Array.isArray(base.anuncios)) {
    base.anuncios = base.anuncios.map((a) => ({
      ...a,
      imageUrl:
        typeof a?.imageUrl === 'string' && a.imageUrl.length > 40_000 ? undefined : a?.imageUrl,
    }));
  }

  return base;
}

class CloudSyncManager {
  private pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private activeUid: string | null = null;
  private unsubscribers: Array<() => void> = [];

  private isSyncableUid(uid?: string | null): uid is string {
    if (!uid || uid === 'anon' || uid.includes('@')) return false;
    const authUid = getFirebaseAuthClient()?.currentUser?.uid;
    return Boolean(authUid && authUid === uid);
  }

  public schedulePush(uid: string, env: ActiveWorkspace, immediate = false): void {
    if (!this.isSyncableUid(uid)) return;
    const key = `${uid}:${env}`;
    const existing = this.pushTimers.get(key);
    if (existing) clearTimeout(existing);

    const delay = immediate ? 30 : 280;
    const timer = setTimeout(() => {
      this.pushTimers.delete(key);
      void this.pushWorkspaceNow(uid, env);
    }, delay);
    this.pushTimers.set(key, timer);
  }

  public async pushCurrentWorkspaceNow(scope: 'PERSONAL' | 'CORPORATE'): Promise<boolean> {
    const authUid = getFirebaseAuthClient()?.currentUser?.uid;
    if (!authUid) return false;
    AppStorage.setActiveUserUid(authUid);
    const env: ActiveWorkspace = scope === 'CORPORATE' ? 'empresa' : 'individual';
    return this.pushWorkspaceNow(authUid, env);
  }

  public async pushWorkspaceNow(uid: string, env: ActiveWorkspace): Promise<boolean> {
    if (!this.isSyncableUid(uid)) return false;
    const db = getFirebaseFirestoreDb();
    if (!db) return false;

    try {
      const payload = buildSafeCloudPayload(uid, env);
      const ref = doc(db, 'users', uid, 'workspaces', env);
      await setDoc(ref, payload, { merge: true });
      return true;
    } catch (err) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('opensketch:cloud-sync-error', {
            detail: {
              env,
              message: 'Não foi possível sincronizar agora com a nuvem. Tentaremos novamente ao reconectar.',
              error: (err as Error)?.message || 'SYNC_FAILED',
            },
          })
        );
      }
      return false;
    }
  }

  public async pullWorkspaceFromCloud(uid: string, env: ActiveWorkspace): Promise<boolean> {
    if (!this.isSyncableUid(uid)) return false;
    const db = getFirebaseFirestoreDb();
    if (!db) return false;

    try {
      const ref = doc(db, 'users', uid, 'workspaces', env);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        // First time this user uses cloud sync: push any existing local workspace data up if meaningful
        return false;
      }
      const data = snap.data() as WorkspaceCloudPayload;
      AppStorage.hydrateWorkspaceFromCloud(uid, env, data);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('opensketch:cloud-synced', {
            detail: { uid, env, source: 'pull', updatedAtMs: data.updatedAtMs || Date.now() },
          })
        );
      }
      return true;
    } catch {
      return false;
    }
  }

  public async pullAllWorkspaces(uid: string): Promise<void> {
    if (!this.isSyncableUid(uid)) return;
    await Promise.all([
      this.pullWorkspaceFromCloud(uid, 'individual'),
      this.pullWorkspaceFromCloud(uid, 'empresa'),
    ]);
  }

  public startRealtimeSync(uid: string): () => void {
    this.stopRealtimeSync();
    if (!this.isSyncableUid(uid)) return () => {};
    const db = getFirebaseFirestoreDb();
    if (!db) return () => {};

    this.activeUid = uid;
    const envs: ActiveWorkspace[] = ['individual', 'empresa'];

    for (const env of envs) {
      const ref = doc(db, 'users', uid, 'workspaces', env);
      const unsub = onSnapshot(
        ref,
        (snap) => {
          if (!snap.exists()) return;
          const data = snap.data() as WorkspaceCloudPayload;
          if (data.updatedByDevice === DEVICE_ID) return;
          AppStorage.hydrateWorkspaceFromCloud(uid, env, data);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('opensketch:cloud-synced', {
                detail: { uid, env, source: 'snapshot', updatedAtMs: data.updatedAtMs || Date.now() },
              })
            );
          }
        },
        () => {
          // Ignore transient offline snapshot errors
        }
      );
      this.unsubscribers.push(unsub);
    }

    // Revalidate on window focus / tab visibility change (PC <-> mobile/tablet sync)
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const handleVisibilityOrFocus = () => {
        if (document.visibilityState === 'visible' && this.activeUid === uid) {
          void this.pullAllWorkspaces(uid);
        }
      };
      window.addEventListener('focus', handleVisibilityOrFocus);
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);
      this.unsubscribers.push(() => {
        window.removeEventListener('focus', handleVisibilityOrFocus);
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      });
    }

    return () => this.stopRealtimeSync();
  }

  public stopRealtimeSync(): void {
    this.activeUid = null;
    while (this.unsubscribers.length > 0) {
      const fn = this.unsubscribers.pop();
      try {
        fn?.();
      } catch {}
    }
  }
}

export const CloudSyncService = new CloudSyncManager();
