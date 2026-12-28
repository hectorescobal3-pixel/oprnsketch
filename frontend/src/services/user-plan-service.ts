import { deleteDoc, doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { fetchWithAuthRetry, getCurrentFirebaseIdToken, getFirebaseAuthClient, getFirebaseFirestoreDb, signOutFirebase } from './firebase-client';
import { clearByokGeminiKey } from './byok-key-store';
import { logClientWarning, toFriendlyNetworkErrorMessage } from '../utils/safe-log';

const inFlightPlanInit = new Map<string, Promise<UserPlanDocument>>();
const recentPlanInitCache = new Map<string, { ts: number; doc: UserPlanDocument }>();
const PLAN_INIT_DEDUP_MS = 5000;

export type SubscriptionPlan = 'free' | 'essential_monthly' | 'pro_lifetime';
export type PlanStatus = 'active' | 'pending' | 'canceled';

export interface UserPlanDocument {
  uid: string;
  email?: string;
  name?: string;

  role?: 'owner' | 'user';
  isOwner?: boolean;
  plan: SubscriptionPlan;
  planStatus: PlanStatus;
  lifetimeAccess?: boolean;
  unlimitedQuota?: boolean;
  hasCpfBound?: boolean;
  cpfLast4?: string;
  updatedAt?: string;
}

function getFirestoreDb() {
  return getFirebaseFirestoreDb();
}

const OWNER_STATE_STORAGE_KEY = 'opensketch_owner_state';
const USER_PLAN_CACHE_PREFIX = 'opensketch_user_plan_';

export function getApiBaseUrl(): string {
  try {
    const env = typeof import.meta !== 'undefined' ? (import.meta as { env?: Record<string, string | undefined> }).env : undefined;
    const raw = env?.VITE_API_BASE_URL || env?.VITE_API_URL || '';
    return String(raw).trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getCachedPlanForUid(uid?: string | null): SubscriptionPlan | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(`${USER_PLAN_CACHE_PREFIX}${uid}`);
    if (raw === 'essential_monthly' || raw === 'pro_lifetime' || raw === 'free') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCachedPlanForUid(uid: string | undefined, plan: SubscriptionPlan): void {
  if (!uid || uid === 'owner') return;
  try {
    localStorage.setItem(`${USER_PLAN_CACHE_PREFIX}${uid}`, plan);
  } catch (err: unknown) {
      logClientWarning('userPlan.op_2248', err);
    }
}

export function clearCachedPlanForUid(uid?: string | null): void {
  if (!uid) return;
  try {
    localStorage.removeItem(`${USER_PLAN_CACHE_PREFIX}${uid}`);
  } catch (err: unknown) {
      logClientWarning('userPlan.op_2430', err);
    }
}

let activeRuntimePlan: SubscriptionPlan = 'free';
let activeIsOwner = false;
const runtimeListeners = new Set<(doc: UserPlanDocument) => void>();

export function getActiveRuntimePlan(): SubscriptionPlan {
  return activeRuntimePlan;
}

export function setActiveRuntimePlan(plan: SubscriptionPlan): void {
  activeRuntimePlan = plan;
}

export function isActiveOwner(): boolean {
  return activeIsOwner;
}

export function getCachedOwnerUnlockState(): boolean {
  try {
    const raw = localStorage.getItem(OWNER_STATE_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(
      (parsed?.isOwner === true || parsed?.role === 'owner') &&
        parsed?.lifetimeAccess === true &&
        parsed?.plan === 'pro_lifetime'
    );
  } catch {
    return false;
  }
}

export function clearCachedOwnerState(): void {
  activeIsOwner = false;
  activeRuntimePlan = 'free';
  inFlightPlanInit.clear();
  recentPlanInitCache.clear();
  clearByokGeminiKey();
  try {
    localStorage.removeItem(OWNER_STATE_STORAGE_KEY);
  } catch (err: unknown) {
      logClientWarning('userPlan.op_3544', err);
    }
}

/**
 * Aplica imediatamente o estado de permissão retornado por qualquer endpoint autenticado do backend
 * (ex: /api/users/me/init, /api/users/me, /api/ai/quota, /api/ai/chat) no estado em memória e localStorage.
 */
export function applyAuthenticatedPlanState(data: Partial<UserPlanDocument> & { uid?: string }): UserPlanDocument {
  const isOwner = Boolean(data?.isOwner === true || data?.role === 'owner');
  const rawPlan = normalizeSubscriptionPlan(data?.plan);
  const planStatus: PlanStatus =
    data?.planStatus === 'pending' || data?.planStatus === 'canceled' ? data.planStatus : 'active';
  const isActiveStatus = planStatus === 'active';
  const lifetimeAccess = isOwner || Boolean(data?.lifetimeAccess) || rawPlan === 'pro_lifetime';
  const resolvedPlan: SubscriptionPlan = isOwner
    ? 'pro_lifetime'
    : !isActiveStatus
    ? 'free'
    : lifetimeAccess
    ? 'pro_lifetime'
    : rawPlan;
  const unlimitedQuota = isOwner || Boolean(data?.unlimitedQuota);

  activeIsOwner = isOwner;
  activeRuntimePlan = resolvedPlan;

  const normalizedDoc: UserPlanDocument = {
    uid: String(data?.uid || 'owner'),
    email: data?.email,
    name: data?.name,
    role: isOwner ? 'owner' : (data?.role || 'user'),
    isOwner,
    plan: resolvedPlan,
    planStatus,
    lifetimeAccess,
    unlimitedQuota,
    updatedAt: data?.updatedAt || new Date().toISOString(),
  };

  if (normalizedDoc.uid && normalizedDoc.uid !== 'owner') {
    recentPlanInitCache.set(normalizedDoc.uid, { ts: Date.now(), doc: normalizedDoc });
  }

  try {
    if (isOwner) {
      localStorage.setItem(
        OWNER_STATE_STORAGE_KEY,
        JSON.stringify({
          plan: 'pro_lifetime',
          isOwner: true,
          role: 'owner',
          lifetimeAccess: true,
          unlimitedQuota: true,
        })
      );
    } else {
      localStorage.removeItem(OWNER_STATE_STORAGE_KEY);
    }
    if (normalizedDoc.uid && normalizedDoc.uid !== 'owner') {
      saveCachedPlanForUid(normalizedDoc.uid, resolvedPlan);
    }
  } catch (err: unknown) {
      logClientWarning('userPlan.op_5500', err);
    }

  runtimeListeners.forEach((cb) => {
    try {
      cb(normalizedDoc);
    } catch (err: unknown) {
      logClientWarning('userPlan.op_5593', err);
    }
  });

  return normalizedDoc;
}

export function normalizeSubscriptionPlan(raw?: string | null): SubscriptionPlan {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'essential_monthly' || v === 'essencial') return 'essential_monthly';
  if (v === 'pro_lifetime' || v === 'vitalicio') return 'pro_lifetime';
  return 'free';
}

export async function fetchCurrentUserPlanFromBackend(): Promise<UserPlanDocument | null> {
  try {
    const uid = getFirebaseAuthClient()?.currentUser?.uid || '';
    const idToken = await getCurrentFirebaseIdToken();
    const res = await fetch(`${getApiBaseUrl()}/api/users/me`, {
      method: 'GET',
      headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as UserPlanDocument;
    return applyAuthenticatedPlanState({ ...data, uid: data.uid || uid || 'user' });
  } catch {
    return null;
  }
}

export async function initDefaultFreeUserPlan(user: {
  uid?: string;
  email: string;
  name: string;
}): Promise<UserPlanDocument> {
  const uid = getFirebaseAuthClient()?.currentUser?.uid || user.uid;
  if (!uid) {
    throw new Error('UID_REQUIRED: Não é permitido inicializar perfil apenas por e-mail.');
  }

  const cachedRecent = recentPlanInitCache.get(uid);
  if (cachedRecent && Date.now() - cachedRecent.ts < PLAN_INIT_DEDUP_MS) {
    return cachedRecent.doc;
  }

  const existingFlight = inFlightPlanInit.get(uid);
  if (existingFlight) {
    return existingFlight;
  }

  const runInit = async (): Promise<UserPlanDocument> => {
    let backendConfirmedDoc: UserPlanDocument | null = null;
    // 1. Consulta sempre o backend autenticado primeiro (valida JWT do Firebase e OWNER_MASTER_EMAIL no servidor)
    try {
      const idToken = await getCurrentFirebaseIdToken();
      const res = await fetch(`${getApiBaseUrl()}/api/users/me/init`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({ email: user.email, name: user.name }),
      });
      if (res.ok) {
        const data = (await res.json()) as UserPlanDocument;
        const applied = applyAuthenticatedPlanState({ ...data, uid: data.uid || uid });
        backendConfirmedDoc = applied;
        if (applied.plan !== 'free' || applied.isOwner) {
          return applied;
        }
      }
    } catch (err: unknown) {
      logClientWarning('userPlan.fallback_8094', err);
    }

  const db = getFirestoreDb();
  if (db) {
    try {
      const ref = doc(db, 'users', uid);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const normalizedEmail = user.email.trim().toLowerCase();
        interface RawFirestorePlanDoc {
          uid?: string;
          email?: string;
          name?: string;
          role?: 'user' | 'owner';
          isOwner?: boolean;
          plan?: string;
          planStatus?: PlanStatus;
          lifetimeAccess?: boolean;
          unlimitedQuota?: boolean;
          updatedAt?: string;
          planStartedAt?: string | null;
          planExpiresAt?: string | null;
          nextBillingDate?: string | null;
        }
        let pendingPlanData: RawFirestorePlanDoc | null = null;
        try {
          const pendingRef = doc(db, 'pending_subscriptions', normalizedEmail);
          const pendingSnap = await getDoc(pendingRef);
          if (pendingSnap.exists()) {
            pendingPlanData = pendingSnap.data() as RawFirestorePlanDoc;
          }
        } catch (err: unknown) {
      logClientWarning('userPlan.fallback_8756', err);
    }

        const resolvedPendingPlan = normalizeSubscriptionPlan(pendingPlanData?.plan);
        const initial: UserPlanDocument = {
          uid,
          email: user.email,
          name: user.name,
          role: 'user',
          isOwner: false,
          plan: pendingPlanData ? resolvedPendingPlan : 'free',
          planStatus: 'active',
          lifetimeAccess: pendingPlanData ? Boolean(pendingPlanData?.lifetimeAccess) || resolvedPendingPlan === 'pro_lifetime' : false,
          unlimitedQuota: false,
          updatedAt: new Date().toISOString(),
        };
        await setDoc(ref, initial);
        return applyAuthenticatedPlanState(initial);
      } else {
        const data = snap.data() as Partial<UserPlanDocument> | undefined;
        const isOwner = Boolean(data?.isOwner || data?.role === 'owner');
        const rawPlan = normalizeSubscriptionPlan(data?.plan);
        const lifetimeAccess = isOwner || Boolean(data?.lifetimeAccess) || rawPlan === 'pro_lifetime';
        const isActiveStatus = (data?.planStatus || 'active') === 'active';
        const resolvedPlan: SubscriptionPlan =
          isOwner || (lifetimeAccess && isActiveStatus) ? 'pro_lifetime' : rawPlan;
        return applyAuthenticatedPlanState({
          uid,
          email: data?.email || user.email,
          name: data?.name || user.name,
          role: data?.role || 'user',
          isOwner,
          plan: resolvedPlan,
          planStatus: data?.planStatus || 'active',
          lifetimeAccess,
          unlimitedQuota: Boolean(data?.unlimitedQuota),
          updatedAt: data?.updatedAt,
        });
      }
    } catch (err: unknown) {
      logClientWarning('userPlan.fallback_10491', err);
    }
  }

  if (backendConfirmedDoc) {
    return backendConfirmedDoc;
  }

  const cachedPlan = getCachedPlanForUid(uid);
  if (cachedPlan && cachedPlan !== 'free') {
    activeIsOwner = false;
    setActiveRuntimePlan(cachedPlan);
    return {
      uid,
      email: user.email,
      name: user.name,
      role: 'user',
      isOwner: false,
      plan: cachedPlan,
      planStatus: 'active',
      lifetimeAccess: cachedPlan === 'pro_lifetime',
      unlimitedQuota: false,
      updatedAt: new Date().toISOString(),
    };
  }

    activeIsOwner = false;
    setActiveRuntimePlan('free');
    return {
      uid,
      email: user.email,
      name: user.name,
      role: 'user',
      isOwner: false,
      plan: 'free',
      planStatus: 'active',
      lifetimeAccess: false,
      unlimitedQuota: false,
      updatedAt: new Date().toISOString(),
    };
  };

  const promise = runInit()
    .then((result) => {
      recentPlanInitCache.set(uid, { ts: Date.now(), doc: result });
      return result;
    })
    .finally(() => {
      inFlightPlanInit.delete(uid);
    });

  inFlightPlanInit.set(uid, promise);
  return promise;
}

/**
 * Conecta listener em tempo real (`onSnapshot` no Firestore quando configurado + SSE `/api/users/me/stream`)
 * para destravar módulos automaticamente assim que o webhook do PagBank ou o backend confirmar.
 */
export function subscribeUserPlanRealtime(
  uid: string,
  onUpdate: (docData: UserPlanDocument) => void,
  emailHint?: string
): () => void {
  const cleanups: Array<() => void> = [];
  runtimeListeners.add(onUpdate);
  cleanups.push(() => runtimeListeners.delete(onUpdate));

  const resolvedUid = getFirebaseAuthClient()?.currentUser?.uid || uid;
  const resolvedEmail = (
    getFirebaseAuthClient()?.currentUser?.email ||
    emailHint ||
    (uid.includes('@') ? uid : '')
  )
    .trim()
    .toLowerCase();

  // Consulta imediata autenticada com Bearer token (/api/users/me)
  getCurrentFirebaseIdToken()
    .then((idToken) =>
      fetch(`${getApiBaseUrl()}/api/users/me`, {
        method: 'GET',
        headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
        credentials: 'include',
      })
    )
    .then(async (res) => {
      if (res.ok) {
        const data = (await res.json()) as UserPlanDocument;
        applyAuthenticatedPlanState({ ...data, uid: data.uid || resolvedUid });
      }
    })
    .catch((err: unknown) => logClientWarning('userPlan.migratePending', err));

  const db = getFirestoreDb();
  let isMigratingPending = false;

  const migratePendingToUserDoc = async (pendingData: {
    plan?: string;
    name?: string;
    lifetimeAccess?: boolean;
    planStartedAt?: string | null;
    planExpiresAt?: string | null;
    nextBillingDate?: string | null;
  }, pendingEmail: string) => {
    if (!db || !resolvedUid || !pendingData?.plan || pendingData.plan === 'free' || isMigratingPending) return;

    const currentAuthUser = getFirebaseAuthClient()?.currentUser;
    if (!currentAuthUser || currentAuthUser.emailVerified !== true) {
      return;
    }

    const currentActivePlan = getActiveRuntimePlan();
    if (isActiveOwner() || currentActivePlan === 'pro_lifetime' || currentActivePlan === 'essential_monthly') {
      isMigratingPending = true;
      try {
        await deleteDoc(doc(db, 'pending_subscriptions', pendingEmail));
      } catch (err: unknown) {
        logClientWarning('userPlan.cleanupPending', err);
      } finally {
        isMigratingPending = false;
      }
      return;
    }

    isMigratingPending = true;
    const plan = normalizeSubscriptionPlan(pendingData.plan);
    const nowIso = new Date().toISOString();
    const migratedDoc: UserPlanDocument & {
      planStartedAt?: string | null;
      planExpiresAt?: string | null;
      nextBillingDate?: string | null;
    } = {
      uid: resolvedUid,
      email: pendingEmail,
      name: pendingData.name || currentAuthUser.displayName || '',
      role: 'user',
      isOwner: false,
      plan,
      planStatus: 'active',
      lifetimeAccess: Boolean(pendingData.lifetimeAccess) || plan === 'pro_lifetime',
      unlimitedQuota: false,
      planStartedAt: pendingData.planStartedAt || nowIso,
      planExpiresAt: pendingData.planExpiresAt ?? null,
      nextBillingDate: pendingData.nextBillingDate ?? null,
      updatedAt: nowIso,
    };

    applyAuthenticatedPlanState(migratedDoc);
    try {
      await setDoc(doc(db, 'users', resolvedUid), migratedDoc, { merge: true });
      await deleteDoc(doc(db, 'pending_subscriptions', pendingEmail));
    } catch (err: unknown) {
      logClientWarning('userPlan.fallback_14352', err);
    } finally {
      isMigratingPending = false;
    }
  };

  if (db && resolvedUid) {
    try {
      const ref = doc(db, 'users', resolvedUid);
      const unsubUser = onSnapshot(ref, async (snap) => {
        if (snap.exists()) {
          const data = snap.data() as Partial<UserPlanDocument> | undefined;
          if (normalizeSubscriptionPlan(data?.plan) === 'free' && (data?.email || resolvedEmail)) {
            const targetEmail = String(data?.email || resolvedEmail).trim().toLowerCase();
            try {
              const pendingSnap = await getDoc(doc(db, 'pending_subscriptions', targetEmail));
              if (pendingSnap.exists()) {
                await migratePendingToUserDoc(pendingSnap.data(), targetEmail);
                return;
              }
            } catch (err: unknown) {
      logClientWarning('userPlan.op_15204', err);
    }
          }
          applyAuthenticatedPlanState({ ...data, uid: resolvedUid });
        }
      });
      cleanups.push(unsubUser);
    } catch (err: unknown) {
      logClientWarning('userPlan.fallback_15351', err);
    }
  }

  // Listener paralelo em tempo real para pending_subscriptions/{emailNormalizado}
  if (db && resolvedEmail) {
    try {
      const pendingRef = doc(db, 'pending_subscriptions', resolvedEmail);
      const unsubPending = onSnapshot(pendingRef, async (pendingSnap) => {
        if (pendingSnap.exists()) {
          await migratePendingToUserDoc(pendingSnap.data(), resolvedEmail);
        }
      });
      cleanups.push(unsubPending);
    } catch (err: unknown) {
      logClientWarning('userPlan.fallback_15858', err);
    }
  }

  if (typeof window !== 'undefined' && typeof fetch !== 'undefined') {
    const apiBase = getApiBaseUrl();
    const streamAbort = new AbortController();
    cleanups.push(() => streamAbort.abort());
    void (async () => {
      try {
        const idToken = await getCurrentFirebaseIdToken();
        const res = await fetch(`${apiBase}/api/users/me/stream`, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          credentials: 'include',
          signal: streamAbort.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        while (!streamAbort.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr) continue;
            try {
              const parsed = JSON.parse(jsonStr) as UserPlanDocument;
              if (parsed && parsed.plan) {
                applyAuthenticatedPlanState({ ...parsed, uid: parsed.uid || resolvedUid });
              }
            } catch (err: unknown) {
              logClientWarning('userPlan.fallback_17531', err);
            }
          }
        }
      } catch (err: unknown) {
        logClientWarning('userPlan.fallback_17642', err);
      }
    })();
  }

  return () => {
    cleanups.forEach((fn) => fn());
  };
}

export interface PagBankPaymentOptions {
  email?: string;
  name?: string;
  cpf?: string;
  paymentMethod?: 'PIX' | 'CREDIT_CARD';
  encryptedCard?: string;
  cardHolderName?: string;
  installments?: number;
}

export async function createPagBankCheckout(
  plan: 'essential_monthly' | 'pro_lifetime',
  name?: string,
  options?: PagBankPaymentOptions
): Promise<{
  mode: string;
  checkoutId: string;
  referenceId: string;
  plan: 'essential_monthly' | 'pro_lifetime';

  amountCents: number;
  checkoutUrl: string | null;
  orderId?: string;
  chargeId?: string | null;
  chargeStatus?: string | null;
  activated?: boolean;
  userPlan?: UserPlanDocument;
  pixCopyPaste?: string | null;
  pixQrCodeUrl?: string | null;
  pixExpiresAt?: string | null;
  pollSecret?: string | null;
  message?: string;
}> {
  const authUser = getFirebaseAuthClient()?.currentUser;
  const idToken = await getCurrentFirebaseIdToken();
  const apiBase = getApiBaseUrl();
  const cleanCpf = options?.cpf ? options.cpf.replace(/\D/g, '') : undefined;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let res: Response;
  try {
    res = await fetch(`${apiBase}/api/payments/create-checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      credentials: 'include',
      signal: controller.signal,
      body: JSON.stringify({
        plan,
        name: name || options?.name || authUser?.displayName || undefined,
        uid: authUser?.uid || undefined,
        email: options?.email || authUser?.email || undefined,
        cpf: cleanCpf || undefined,
        paymentMethod: options?.paymentMethod || 'PIX',
        ...(options?.paymentMethod === 'CREDIT_CARD'
          ? {
              encryptedCard: options.encryptedCard,
              cardHolderName: options.cardHolderName,
              installments: options.installments || 1,
            }
          : {}),
      }),
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Tempo esgotado ao conectar com o servidor de pagamentos. Tente novamente.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    let errMsg = 'Não foi possível iniciar o checkout PagBank.';
    try {
      const errJson = await res.json();
      if (errJson?.message) errMsg = String(errJson.message);
    } catch (err: unknown) {
      logClientWarning('userPlan.op_19734', err);
    }
    throw new Error(errMsg);
  }

  const data = (await res.json()) as {
    mode: string;
    checkoutId: string;
    referenceId: string;
    plan: 'essential_monthly' | 'pro_lifetime';
    amountCents: number;
    checkoutUrl: string | null;
    orderId?: string;
    chargeId?: string | null;
    chargeStatus?: string | null;
    activated?: boolean;
    userPlan?: UserPlanDocument;
    pixCopyPaste?: string | null;
    pixQrCodeUrl?: string | null;
    pixExpiresAt?: string | null;
    message?: string;
  };
  if (data?.activated && data?.userPlan) {
    applyAuthenticatedPlanState({
      ...data.userPlan,
      uid: data.userPlan.uid || authUser?.uid || 'user',
    });
  }
  return data;
}

export async function createAnonymousPagBankCheckout(
  plan: 'essential_monthly' | 'pro_lifetime',
  options?: PagBankPaymentOptions
): Promise<{
  mode: string;
  checkoutId: string;
  referenceId: string;
  plan: 'essential_monthly' | 'pro_lifetime';

  amountCents: number;
  checkoutUrl: string | null;
  orderId?: string;
  chargeId?: string | null;
  chargeStatus?: string | null;
  pixCopyPaste?: string | null;
  pixQrCodeUrl?: string | null;
  pixExpiresAt?: string | null;
  pollSecret?: string | null;
  message?: string;
}> {
  const apiBase = getApiBaseUrl();
  const cleanCpf = options?.cpf ? options.cpf.replace(/\D/g, '') : undefined;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let res: Response;
  try {
    res = await fetch(`${apiBase}/api/payments/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        plan,
        email: options?.email?.trim().toLowerCase() || undefined,
        name: options?.name?.trim() || undefined,
        cpf: cleanCpf || undefined,
        paymentMethod: options?.paymentMethod || 'PIX',
        ...(options?.paymentMethod === 'CREDIT_CARD'
          ? {
              encryptedCard: options.encryptedCard,
              cardHolderName: options.cardHolderName,
              installments: options.installments || 1,
            }
          : {}),
      }),
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Tempo esgotado ao conectar com o PagBank. Tente novamente em instantes.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    let errMsg = 'Não foi possível iniciar o checkout PagBank.';
    try {
      const errJson = await res.json();
      if (errJson?.message) errMsg = String(errJson.message);
    } catch (err: unknown) {
      logClientWarning('userPlan.op_21083', err);
    }
    throw new Error(errMsg);
  }

  return res.json();
}

export async function startUnifiedPagBankCheckout(
  plan: 'essential_monthly' | 'pro_lifetime',
  options?: PagBankPaymentOptions
): Promise<{
  mode: string;
  checkoutId: string;
  referenceId: string;
  plan: 'essential_monthly' | 'pro_lifetime';
  amountCents: number;
  checkoutUrl: string | null;
  orderId?: string;
  chargeId?: string | null;
  chargeStatus?: string | null;
  activated?: boolean;
  activationToken?: string;
  userPlan?: UserPlanDocument;
  pixCopyPaste?: string | null;
  pixQrCodeUrl?: string | null;
  pixExpiresAt?: string | null;
  pollSecret?: string | null;
  message?: string;
  isAnonymous: boolean;
}> {
  const idToken = await getCurrentFirebaseIdToken();
  const authUser = getFirebaseAuthClient()?.currentUser;
  if (authUser && idToken) {
    const res = await createPagBankCheckout(plan, options?.name, options);
    return { ...res, isAnonymous: false };
  }
  const res = await createAnonymousPagBankCheckout(plan, options);
  return { ...res, isAnonymous: true };
}

export async function validatePaidActivation(params: {
  token?: string | null;
  ref?: string | null;
  pollSecret?: string | null;
}): Promise<{
  valid: boolean;
  status?: 'pending_signup' | 'completed' | 'not_found';
  maskedEmail?: string;
  activationToken?: string;
  referenceId?: string;
  email?: string;
  name?: string;

  plan?: 'essential_monthly' | 'pro_lifetime';
  message?: string;
}> {
  if (!params.token?.trim() && !params.ref?.trim()) {
    return {
      valid: false,
      status: 'not_found',
      message: 'Token ou referência de ativação não informada.',
    };
  }
  const apiBase = getApiBaseUrl();
  const qs = new URLSearchParams();
  if (params.token) qs.set('token', params.token.trim());
  if (params.ref) qs.set('ref', params.ref.trim());
  if (params.pollSecret) qs.set('pollSecret', params.pollSecret.trim());
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${apiBase}/api/payments/activation-status?${qs.toString()}`, {
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        valid: false,
        status: data?.status,
        message: data?.message || 'Link de ativação inválido ou expirado.',
      };
    }
    return data;
  } catch (err: unknown) {
    logClientWarning('userPlan.validatePaidActivation', err);
    return {
      valid: false,
      status: 'not_found',
      message: 'Não foi possível consultar o status da ativação agora. Tente novamente.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function completePaidActivation(params: {
  token?: string | null;
  ref?: string | null;
  uid?: string | null;
  email?: string | null;
}): Promise<UserPlanDocument> {
  const apiBase = getApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  const res = await fetch(`${apiBase}/api/payments/complete-activation`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    },
    credentials: 'include',
    body: JSON.stringify({
      token: params.token || undefined,
      ref: params.ref || undefined,
      uid: params.uid || undefined,
      email: params.email || undefined,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.userPlan) {
    throw new Error(data?.message || 'Não foi possível vincular seu plano pago à nova conta.');
  }
  return applyAuthenticatedPlanState(data.userPlan);
}

export async function bindCurrentUserCpf(cpf: string): Promise<UserPlanDocument> {
  const apiBase = getApiBaseUrl();
  try {
    const res = await fetchWithAuthRetry(`${apiBase}/api/users/me/bind-cpf`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({ cpf }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.userPlan) {
      throw new Error(data?.message || 'Não foi possível vincular o CPF à sua conta.');
    }
    return applyAuthenticatedPlanState(data.userPlan);
  } catch (err: unknown) {
    throw new Error(
      toFriendlyNetworkErrorMessage(err, 'Não foi possível vincular o CPF à sua conta.')
    );
  }
}

export interface AccountTerminationResult {
  ok: boolean;
  errorCode?: string;
  message?: string;
}

/**
 * Encerra apenas um ambiente ('personal' ou 'corporate') no backend (limpando sensitive_clients,
 * chatState, chatThreads do escopo e revogando códigos de equipe quando corporativo).
 */
export async function closeWorkspaceOnServer(
  scope: 'personal' | 'corporate'
): Promise<{ ok: boolean; message?: string }> {
  try {
    const idToken = await getCurrentFirebaseIdToken();
    const res = await fetch(`${getApiBaseUrl()}/api/workspaces/close`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      credentials: 'include',
      body: JSON.stringify({ scope }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      return { ok: false, message: data.message || `Erro ao encerrar ambiente no servidor (HTTP ${res.status}).` };
    }
    return { ok: true };
  } catch (err: unknown) {
    logClientWarning('userPlan.closeWorkspaceOnServer', err);
    return { ok: false, message: 'Sem conexão com o servidor para encerrar o ambiente.' };
  }
}

/**
 * Encerra e exclui definitivamente a conta autenticada no backend (Postgres + Firestore + Firebase Auth)
 * e limpa o estado local/sessão Firebase somente após confirmação HTTP 200 do servidor.
 */
export async function terminateCurrentUserAccount(
  uid?: string | null,
  confirmText = 'ENCERRAR'
): Promise<AccountTerminationResult> {
  const resolvedUid = uid || getFirebaseAuthClient()?.currentUser?.uid || null;
  try {
    const idToken = await getCurrentFirebaseIdToken();
    const res = await fetch(`${getApiBaseUrl()}/api/users/me`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'X-Confirm-Delete': confirmText,
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      credentials: 'include',
      body: JSON.stringify({ confirmText }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string; deleted?: boolean };
    if (!res.ok) {
      logClientWarning('userPlan.terminateAccountHttp', `HTTP ${res.status}`);
      return {
        ok: false,
        errorCode: data.error || `HTTP_${res.status}`,
        message:
          data.message ||
          'Não foi possível concluir a exclusão da conta no servidor. Tente novamente.',
      };
    }
  } catch (err: unknown) {
    logClientWarning('userPlan.terminateCurrentUserAccount', err);
    return {
      ok: false,
      errorCode: 'NETWORK_ERROR',
      message: 'Falha de conexão ao tentar excluir a conta no servidor. Verifique sua internet e tente novamente.',
    };
  }
  clearCachedOwnerState();
  clearCachedPlanForUid(resolvedUid);
  await signOutFirebase().catch((err: unknown) => logClientWarning('userPlan.terminateSignOut', err));
  return { ok: true };
}
