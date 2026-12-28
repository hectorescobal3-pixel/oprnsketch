import { deleteDoc, doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import {
  fetchWithAuthRetry,
  getFirebaseAuthClient,
  getFirebaseFirestoreDb,
} from './firebase-client';
import { getApiBaseUrl } from './user-plan-service';
import {
  ActiveWorkspace,
  AdItem,
  AppStorage,
  B2BLead,
  ClientRecord,
  LibraryDocument,
  MetasData,
  TeamMemberRecord,
  UserProfileData,
} from './app-storage';
import { logClientWarning } from '../utils/safe-log';

const DEVICE_ID = `dev_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
const MAX_FIRESTORE_PAYLOAD_BYTES = 880_000;

export type WorkspaceStatusValue = 'active' | 'closed';

export interface WorkspacesStatusMap {
  personal: WorkspaceStatusValue;
  corporate: WorkspaceStatusValue;
}

export interface WorkspaceCloudPayload {
  uid: string;
  env: ActiveWorkspace;
  updatedAt: string;
  updatedAtMs: number;
  updatedByDevice: string;
  perfil?: UserProfileData;
  clientes?: Array<Omit<ClientRecord, 'documentTaxId' | 'rg'> & { documentTaxId?: string; rg?: string }>;
  anuncios?: AdItem[];
  metas?: MetasData;
  financeSim?: Record<string, string>;
  biblioteca?: LibraryDocument[];
  equipe?: TeamMemberRecord[];
  leads?: B2BLead[];
}

function scopeToStatusKey(scope: 'PERSONAL' | 'CORPORATE' | ActiveWorkspace): keyof WorkspacesStatusMap {
  return scope === 'CORPORATE' || scope === 'empresa' ? 'corporate' : 'personal';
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
    clientes: AppStorage.getClients(env).map(({ documentTaxId: _tax, rg: _rg, ...rest }) => rest),
    // Anúncios sincronizam apenas metadados de texto (mídia é efêmera na sessão para manter plano Spark gratuito)
    anuncios: AppStorage.getAds(env).map(({ imageUrl: _img, videoUrl: _vid, ...rest }) => rest),
    metas: AppStorage.getMetas(env),
    financeSim: AppStorage.getFinancialSim(env),
    biblioteca: AppStorage.getDocuments(env),
    ...(env === 'empresa'
      ? {
          equipe: AppStorage.getTeamMembers(),
          leads: AppStorage.getLeads(),
        }
      : {}),
  };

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
    base.anuncios = base.anuncios.map(({ imageUrl: _img, videoUrl: _vid, ...rest }) => rest);
  }

  // Evita duplicação de base64 no Firestore (mantém apenas coverImage e profilePhoto)
  if (base.perfil) {
    const singleCover = base.perfil.coverImage || base.perfil.coverUrl || null;
    const singleAvatar = base.perfil.profilePhoto || base.perfil.avatarUrl || null;
    base.perfil = {
      ...base.perfil,
      coverImage: singleCover,
      coverUrl: null,
      profilePhoto: singleAvatar,
      avatarUrl: null,
    };
  }

  if (serializedSize() > MAX_FIRESTORE_PAYLOAD_BYTES && base.perfil) {
    let strippedProfileImage = false;
    const nextCover =
      typeof base.perfil.coverImage === 'string' && base.perfil.coverImage.length > 150_000
        ? ((strippedProfileImage = true), null)
        : base.perfil.coverImage;
    const nextAvatar =
      typeof base.perfil.profilePhoto === 'string' && base.perfil.profilePhoto.length > 150_000
        ? ((strippedProfileImage = true), null)
        : base.perfil.profilePhoto;
    base.perfil = {
      ...base.perfil,
      coverImage: nextCover,
      coverUrl: null,
      profilePhoto: nextAvatar,
      avatarUrl: null,
    };
    if (strippedProfileImage && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('opensketch:cloud-sync-error', {
          detail: {
            message:
              'A foto/capa ultrapassou o limite de sincronização na nuvem (150 KB após compressão) e foi mantida apenas localmente. Escolha uma imagem menor para sincronizar entre dispositivos.',
          },
        })
      );
    }
  }

  // Strip undefined recursively so Firestore setDoc never rejects optional fields
  return JSON.parse(JSON.stringify(base)) as WorkspaceCloudPayload;
}

class CloudSyncManager {
  private pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastSyncedAtMs = new Map<string, number>();
  private hasPulledEnv = new Set<string>();
  private inFlightPulls = new Map<string, Promise<boolean>>();
  private activeUid: string | null = null;
  private unsubscribers: Array<() => void> = [];

  private isSyncableUid(uid?: string | null): uid is string {
    if (!uid || uid === 'anon' || uid.includes('@')) return false;
    const authUid = getFirebaseAuthClient()?.currentUser?.uid;
    return Boolean(authUid && authUid === uid);
  }

  public getWorkspacesStatusLocal(uid?: string | null): WorkspacesStatusMap {
    const cleanUid = (uid || getFirebaseAuthClient()?.currentUser?.uid || '').trim();
    if (!cleanUid) return { personal: 'active', corporate: 'active' };
    try {
      const raw = localStorage.getItem(`opensketch_${cleanUid}_workspaces_status`);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          personal: parsed?.personal === 'closed' ? 'closed' : 'active',
          corporate: parsed?.corporate === 'closed' ? 'closed' : 'active',
        };
      }
    } catch (err: unknown) {
      logClientWarning('CloudSyncService.op_3709', err);
    }
    return { personal: 'active', corporate: 'active' };
  }

  public setWorkspacesStatusLocal(uid: string, status: WorkspacesStatusMap): void {
    if (!uid) return;
    try {
      localStorage.setItem(`opensketch_${uid}_workspaces_status`, JSON.stringify(status));
    } catch (err: unknown) {
      logClientWarning('CloudSyncService.op_3992', err);
    }
  }

  public isWorkspaceClosed(
    uid: string | undefined | null,
    scope: 'PERSONAL' | 'CORPORATE' | ActiveWorkspace
  ): boolean {
    const key = scopeToStatusKey(scope);
    return this.getWorkspacesStatusLocal(uid)[key] === 'closed';
  }

  public async fetchWorkspacesStatus(uid: string): Promise<WorkspacesStatusMap> {
    const fallback = this.getWorkspacesStatusLocal(uid);
    if (!this.isSyncableUid(uid)) return fallback;
    const db = getFirebaseFirestoreDb();
    if (!db) return fallback;

    try {
      const snap = await getDoc(doc(db, 'users', uid));
      if (!snap.exists()) return fallback;
      const ws = (snap.data() as { workspacesStatus?: Partial<Record<'personal' | 'corporate', WorkspaceStatusValue>> } | undefined)?.workspacesStatus;
      if (ws && typeof ws === 'object') {
        const resolved: WorkspacesStatusMap = {
          personal: ws.personal === 'closed' ? 'closed' : 'active',
          corporate: ws.corporate === 'closed' ? 'closed' : 'active',
        };
        this.setWorkspacesStatusLocal(uid, resolved);
        return resolved;
      }
    } catch (err: unknown) {
      logClientWarning('CloudSyncService.op_5105', err);
    }
    return fallback;
  }

  public async updateWorkspaceStatus(
    uid: string | undefined | null,
    scope: 'PERSONAL' | 'CORPORATE',
    status: WorkspaceStatusValue
  ): Promise<WorkspacesStatusMap> {
    const targetUid = (uid || getFirebaseAuthClient()?.currentUser?.uid || '').trim();
    const current = this.getWorkspacesStatusLocal(targetUid);
    const key = scopeToStatusKey(scope);
    const next: WorkspacesStatusMap = { ...current, [key]: status };
    if (targetUid) {
      this.setWorkspacesStatusLocal(targetUid, next);
    }
    if (this.isSyncableUid(targetUid)) {
      const db = getFirebaseFirestoreDb();
      if (db) {
        try {
          await setDoc(
            doc(db, 'users', targetUid),
            {
              workspacesStatus: next,
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );
        } catch (err: unknown) {
      logClientWarning('CloudSyncService.op_6008', err);
    }
      }
    }
    return next;
  }

  public async deleteWorkspaceFromCloud(
    uid: string | undefined | null,
    scope: 'PERSONAL' | 'CORPORATE'
  ): Promise<void> {
    const targetUid = (uid || getFirebaseAuthClient()?.currentUser?.uid || '').trim();
    const env: ActiveWorkspace = scope === 'CORPORATE' ? 'empresa' : 'individual';
    if (targetUid) {
      const key = `${targetUid}:${env}`;
      const existing = this.pushTimers.get(key);
      if (existing) {
        clearTimeout(existing);
        this.pushTimers.delete(key);
      }
    }
    await this.updateWorkspaceStatus(targetUid, scope, 'closed');
    if (this.isSyncableUid(targetUid)) {
      const db = getFirebaseFirestoreDb();
      if (db) {
        try {
          await deleteDoc(doc(db, 'users', targetUid, 'workspaces', env));
        } catch (err: unknown) {
      logClientWarning('CloudSyncService.op_6838', err);
    }
      }
    }
  }

  public schedulePush(uid: string, env: ActiveWorkspace, immediate = false): void {
    if (!this.isSyncableUid(uid)) return;
    if (this.isWorkspaceClosed(uid, env)) return;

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

  private sensitiveFieldsLoadedByEnv = new Set<string>();

  public hasSensitiveFieldsLoaded(scope: 'PERSONAL' | 'CORPORATE' | ActiveWorkspace): boolean {
    const authUid = getFirebaseAuthClient()?.currentUser?.uid;
    if (!authUid) return false;
    const env: ActiveWorkspace =
      scope === 'CORPORATE' || scope === 'empresa' ? 'empresa' : 'individual';
    return this.sensitiveFieldsLoadedByEnv.has(`${authUid}:${env}`);
  }

  public async refreshClientsFromCloud(
    scope: 'PERSONAL' | 'CORPORATE'
  ): Promise<{ ok: boolean; sensitiveLoaded: boolean; error?: string }> {
    const authUid = getFirebaseAuthClient()?.currentUser?.uid;
    const env: ActiveWorkspace = scope === 'CORPORATE' ? 'empresa' : 'individual';
    if (!authUid) {
      return { ok: true, sensitiveLoaded: false };
    }
    const db = getFirebaseFirestoreDb();
    if (!db) {
      return { ok: false, sensitiveLoaded: false, error: 'Serviço de nuvem indisponível no momento.' };
    }
    try {
      const ref = doc(db, 'users', authUid, 'workspaces', env);
      const snap = await getDoc(ref);
      const sensitiveMap = await this.pullEncryptedClientSensitiveFields(env);
      const sensitiveLoaded = sensitiveMap !== undefined;
      if (snap.exists()) {
        const data = snap.data() as WorkspaceCloudPayload;
        AppStorage.hydrateWorkspaceFromCloud(authUid, env, data, sensitiveMap);
      }
      if (!sensitiveLoaded) {
        return {
          ok: false,
          sensitiveLoaded: false,
          error: 'Não foi possível carregar CPF/CNPJ e RG criptografados do servidor. Tente novamente.',
        };
      }
      return { ok: true, sensitiveLoaded: true };
    } catch (err: unknown) {
      logClientWarning('CloudSyncService.refreshClientsFromCloud', err);
      return {
        ok: false,
        sensitiveLoaded: false,
        error: 'Falha de conexão ao sincronizar seus clientes na nuvem.',
      };
    }
  }

  private async pushEncryptedClientSensitiveFields(env: ActiveWorkspace): Promise<void> {
    try {
      const apiBase = getApiBaseUrl();
      const authUid = getFirebaseAuthClient()?.currentUser?.uid;
      if (!apiBase || !authUid) return;
      const syncKey = `${authUid}:${env}`;
      const allClients = AppStorage.getClients(env);
      const hasAnyMaskedClient = allClients.some(
        (c) => AppStorage.isMaskedSensitiveValue(c.documentTaxId) || AppStorage.isMaskedSensitiveValue(c.rg)
      );
      // Nunca sobrescreve os campos criptografados no servidor se o pull inicial falhou e ainda há valores mascarados
      if (!this.sensitiveFieldsLoadedByEnv.has(syncKey) && hasAnyMaskedClient) {
        return;
      }

      const records = allClients
        .map((c) => {
          const rawTax = c.documentTaxId?.trim() || '';
          const rawRg = c.rg?.trim() || '';
          const safeTax =
            rawTax && rawTax !== 'Não informado' && !AppStorage.isMaskedSensitiveValue(rawTax)
              ? rawTax
              : '';
          const safeRg = rawRg && !AppStorage.isMaskedSensitiveValue(rawRg) ? rawRg : '';
          return {
            id: c.id,
            ...(safeTax ? { documentTaxId: safeTax } : {}),
            ...(safeRg ? { rg: safeRg } : {}),
          };
        })
        .filter((r) => Boolean(r.documentTaxId || r.rg));

      await fetchWithAuthRetry(`${apiBase}/api/clients/sensitive-fields`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ env, records }),
      });
    } catch (err: unknown) {
      logClientWarning('CloudSyncService.pushSensitiveClientFields', err);
    }
  }

  private async pullEncryptedClientSensitiveFields(
    env: ActiveWorkspace
  ): Promise<Record<string, { documentTaxId?: string; rg?: string }> | undefined> {
    try {
      const apiBase = getApiBaseUrl();
      const authUid = getFirebaseAuthClient()?.currentUser?.uid;
      if (!apiBase || !authUid) return undefined;
      const res = await fetchWithAuthRetry(`${apiBase}/api/clients/sensitive-fields?env=${encodeURIComponent(env)}`);
      if (!res.ok) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('opensketch:clients-sync-error', {
              detail: {
                env,
                message: `Não foi possível carregar dados sensíveis (CPF/RG) do servidor (HTTP ${res.status}).`,
              },
            })
          );
        }
        return undefined;
      }
      const json = (await res.json()) as {
        ok?: boolean;
        records?: Record<string, { documentTaxId?: string; rg?: string }>;
      };
      this.sensitiveFieldsLoadedByEnv.add(`${authUid}:${env}`);
      return json?.records || {};
    } catch (err: unknown) {
      logClientWarning('CloudSyncService.pullSensitiveClientFields', err);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('opensketch:clients-sync-error', {
            detail: {
              env,
              message: 'Sem conexão para carregar CPF/CNPJ e RG criptografados do servidor.',
            },
          })
        );
      }
      return undefined;
    }
  }

  public async pushWorkspaceNow(uid: string, env: ActiveWorkspace): Promise<boolean> {
    if (!this.isSyncableUid(uid)) return false;
    if (this.isWorkspaceClosed(uid, env)) return false;
    const db = getFirebaseFirestoreDb();
    if (!db) return false;

    const syncKey = `${uid}:${env}`;
    const localProfile = AppStorage.getProfile(env);
    const localProfileIsEmpty = !localProfile.fullName?.trim() && !localProfile.profession?.trim();
    const localHasNoData =
      localProfileIsEmpty &&
      AppStorage.getClients(env).length === 0 &&
      AppStorage.getAds(env).length === 0 &&
      AppStorage.getDocuments(env).length === 0;

    // Nunca sobrescrever a nuvem com um perfil/workspace vazio antes de concluir o primeiro pull
    if (!this.hasPulledEnv.has(syncKey) && localHasNoData) {
      return false;
    }

    try {
      const payload = buildSafeCloudPayload(uid, env);
      const ref = doc(db, 'users', uid, 'workspaces', env);
      await setDoc(ref, payload, { merge: true });
      void this.pushEncryptedClientSensitiveFields(env);
      this.lastSyncedAtMs.set(syncKey, payload.updatedAtMs);
      this.hasPulledEnv.add(syncKey);
      return true;
    } catch (err) {
      logClientWarning('CloudSyncService.pushWorkspaceNow', err);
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

  public async ensureWorkspaceHydrated(
    scope: 'PERSONAL' | 'CORPORATE' | 'individual' | 'empresa'
  ): Promise<void> {
    const authUid = getFirebaseAuthClient()?.currentUser?.uid || this.activeUid;
    if (!this.isSyncableUid(authUid)) return;
    const env: ActiveWorkspace =
      scope === 'CORPORATE' || scope === 'empresa' ? 'empresa' : 'individual';
    const syncKey = `${authUid}:${env}`;
    if (this.hasPulledEnv.has(syncKey)) return;
    await this.pullWorkspaceFromCloud(authUid, env);
  }

  public async pullWorkspaceFromCloud(uid: string, env: ActiveWorkspace): Promise<boolean> {
    if (!this.isSyncableUid(uid)) return false;
    if (this.isWorkspaceClosed(uid, env)) return false;
    const db = getFirebaseFirestoreDb();
    if (!db) return false;

    const syncKey = `${uid}:${env}`;
    const existingPull = this.inFlightPulls.get(syncKey);
    if (existingPull) {
      return existingPull;
    }

    const pullPromise = (async (): Promise<boolean> => {
      try {
        const ref = doc(db, 'users', uid, 'workspaces', env);
        const snap = await getDoc(ref);
        this.hasPulledEnv.add(syncKey);
        if (!snap.exists()) return false;
        const data = snap.data() as WorkspaceCloudPayload;
        const remoteMs = Number(data.updatedAtMs || 0);
        const lastMs = this.lastSyncedAtMs.get(syncKey) || 0;
        if (data.updatedByDevice === DEVICE_ID) {
          if (remoteMs > lastMs) this.lastSyncedAtMs.set(syncKey, remoteMs);
          return false;
        }
        if (remoteMs > 0 && remoteMs <= lastMs) {
          return false;
        }
        this.lastSyncedAtMs.set(syncKey, remoteMs || Date.now());
        const sensitiveMap = await this.pullEncryptedClientSensitiveFields(env);
        AppStorage.hydrateWorkspaceFromCloud(uid, env, data, sensitiveMap);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('opensketch:cloud-synced', {
              detail: { uid, env, source: 'pull', updatedAtMs: data.updatedAtMs || Date.now() },
            })
          );
          window.dispatchEvent(new CustomEvent('opensketch:profile-updated'));
        }
        return true;
      } catch (err: unknown) {
        logClientWarning('CloudSyncService.pullWorkspaceFromCloud', err);
        return false;
      } finally {
        this.inFlightPulls.delete(syncKey);
      }
    })();

    this.inFlightPulls.set(syncKey, pullPromise);
    return pullPromise;
  }

  public async pullAllWorkspaces(uid: string): Promise<void> {
    if (!this.isSyncableUid(uid)) return;
    const status = await this.fetchWorkspacesStatus(uid);
    const tasks: Array<Promise<boolean>> = [];
    if (status.personal !== 'closed') {
      tasks.push(this.pullWorkspaceFromCloud(uid, 'individual'));
    }
    if (status.corporate !== 'closed') {
      tasks.push(this.pullWorkspaceFromCloud(uid, 'empresa'));
    }
    await Promise.all(tasks);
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
          if (this.isWorkspaceClosed(uid, env)) return;
          const data = snap.data() as WorkspaceCloudPayload;
          if (data.updatedByDevice === DEVICE_ID) return;
          const syncKey = `${uid}:${env}`;
          this.hasPulledEnv.add(syncKey);
          const remoteMs = Number(data.updatedAtMs || 0);
          const lastMs = this.lastSyncedAtMs.get(syncKey) || 0;
          if (remoteMs > 0 && remoteMs <= lastMs) return;
          this.lastSyncedAtMs.set(syncKey, remoteMs || Date.now());
          void this.pullEncryptedClientSensitiveFields(env).then((sensitiveMap) => {
            AppStorage.hydrateWorkspaceFromCloud(uid, env, data, sensitiveMap);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('opensketch:cloud-synced', {
                  detail: { uid, env, source: 'snapshot', updatedAtMs: data.updatedAtMs || Date.now() },
                })
              );
              window.dispatchEvent(new CustomEvent('opensketch:profile-updated'));
            }
          });
        },
        (err: unknown) => logClientWarning('CloudSyncService.onSnapshot_1', err)
      );
      this.unsubscribers.push(unsub);
    }

    // Listen to users/{uid} workspacesStatus for remote close/reopen across devices
    const userUnsub = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (!snap.exists()) return;
        const ws = (snap.data() as { workspacesStatus?: Partial<Record<'personal' | 'corporate', WorkspaceStatusValue>> } | undefined)?.workspacesStatus;
        if (!ws || typeof ws !== 'object') return;
        const nextStatus: WorkspacesStatusMap = {
          personal: ws.personal === 'closed' ? 'closed' : 'active',
          corporate: ws.corporate === 'closed' ? 'closed' : 'active',
        };
        const prevStatus = this.getWorkspacesStatusLocal(uid);
        if (
          prevStatus.personal !== nextStatus.personal ||
          prevStatus.corporate !== nextStatus.corporate
        ) {
          this.setWorkspacesStatusLocal(uid, nextStatus);
          if (nextStatus.personal === 'closed') {
            AppStorage.clearEnvironmentData('PERSONAL');
          }
          if (nextStatus.corporate === 'closed') {
            AppStorage.clearEnvironmentData('CORPORATE');
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('opensketch:workspaces-status-changed', {
                detail: { uid, status: nextStatus },
              })
            );
          }
        }
      },
        (err: unknown) => logClientWarning('CloudSyncService.onSnapshot_2', err)
      );
    this.unsubscribers.push(userUnsub);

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
    this.lastSyncedAtMs.clear();
    this.inFlightPulls.clear();
    for (const timer of this.pushTimers.values()) {
      clearTimeout(timer);
    }
    this.pushTimers.clear();
    while (this.unsubscribers.length > 0) {
      const fn = this.unsubscribers.pop();
      try {
        fn?.();
      } catch (err: unknown) {
        logClientWarning('CloudSyncService.op_14184', err);
      }
    }
  }
}

export const CloudSyncService = new CloudSyncManager();
