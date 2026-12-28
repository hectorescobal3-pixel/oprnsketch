import crypto from 'crypto';
import {
  hashTokenSha256,
  isValidCpfDigits,
  isValidCpfOrCnpjDigits,
  prepareBoundCpfFields,
} from './crypto-utils';
import { fetchWithTimeout } from './fetch-with-timeout';
import {
  buildFirestoreDocumentUrl,
  buildFirestoreRunQueryUrl,
  getFirestoreDocumentsBaseUrl,
  getFirestoreProjectId,
} from './firestore-rest-client';
import { EventEmitter } from 'events';
import { SecretsVault } from './secrets-vault';
import { createFirestoreGoogleAuth } from './google-auth-helper';
import { logNonFatalError } from './safe-log';

interface FirestoreField {
  stringValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
  integerValue?: string | number;
  nullValue?: null;
}

interface FirestoreDoc<TFields = Record<string, FirestoreField>> {
  name?: string;
  fields?: TFields;
}

interface PagBankLink {
  rel?: string;
  href?: string;
  media?: string;
  type?: string;
}

interface PagBankPixQrCodeData {
  text?: string;
  emv?: string;
  expiration_date?: string;
  links?: PagBankLink[];
}

interface PagBankPixMethodData {
  emv?: string;
  text?: string;
  expiration_date?: string;
  qr_code?: PagBankPixQrCodeData;
  links?: PagBankLink[];
}

interface PagBankChargePaymentMethod {
  type?: string;
  pix?: PagBankPixMethodData;
  emv?: string;
  text?: string;
  expiration_date?: string;
  links?: PagBankLink[];
}

interface PagBankChargeResponse {
  id?: string;
  status?: string;
  payment_method?: PagBankChargePaymentMethod;
  qr_code?: PagBankPixQrCodeData;
  links?: PagBankLink[];
}

interface PagBankErrorMessage {
  code?: string;
  description?: string;
  parameter_name?: string;
}

interface PagBankOrderResponse {
  id?: string;
  charges?: PagBankChargeResponse[];
  qr_codes?: PagBankPixQrCodeData[];
  links?: PagBankLink[];
  error_messages?: PagBankErrorMessage[];
}

export type SubscriptionPlan = 'free' | 'essential_monthly' | 'pro_lifetime';
export type PaidPlanId = 'essential_monthly' | 'pro_lifetime';

export interface PaidActivationRecord {
  activationToken: string;
  tokenDocId?: string;
  referenceId: string;
  email: string;
  name: string;
  plan: PaidPlanId;
  status: 'pending_signup' | 'completed' | 'revoked';
  paidAt: string;
  updateTime?: string;
  completedUid?: string;
  completedAt?: string;
  cpfHash?: string;
  cpfEncrypted?: string;
  cpfLast4?: string;
}

const PAID_ACTIVATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function isPaidActivationExpired(paidAt?: string): boolean {
  const ts = Date.parse(String(paidAt || ''));
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts > PAID_ACTIVATION_TTL_MS;
}

export interface UserPlanRecord {
  uid: string;
  email?: string;
  name?: string;
  role: 'owner' | 'user';
  isOwner: boolean;
  plan: SubscriptionPlan;
  planStatus: 'active' | 'pending' | 'canceled';
  lifetimeAccess: boolean;
  unlimitedQuota: boolean;
  hasCpfBound?: boolean;
  cpfLast4?: string;
  cpfHash?: string;
  cpfEncrypted?: string;
  planStartedAt?: string | null;
  planExpiresAt?: string | null;
  nextBillingDate?: string | null;
  updatedAt: string;
}

export const PAGBANK_PLAN_CATALOG: Record<
  PaidPlanId,
  {
    id: PaidPlanId;
    name: string;
    description: string;
    amountCents: number;
    cardAmountCents: number;
    billingCycle: 'MONTHLY' | 'ONE_TIME';
  }
> = {
  essential_monthly: {
    id: 'essential_monthly',
    name: 'opensketch Plano Essencial (Mensal)',
    description: 'Desbloqueia 100% do ambiente Meu Trabalho incluindo Prospecção B2B e Biblioteca & Playbooks.',
    amountCents: 3990,
    cardAmountCents: 4290,
    billingCycle: 'MONTHLY',
  },
  pro_lifetime: {
    id: 'pro_lifetime',
    name: 'opensketch Plano Completo Vitalício',
    description: 'Desbloqueia Meu Trabalho + Minha Empresa + Centro de Inteligência Financeira & Margem + atualizações.',
    amountCents: 11990,
    cardAmountCents: 12990,
    billingCycle: 'ONE_TIME',
  },
};

export class PagBankBillingService {
  private static readonly MAX_MEMORY_CACHE_ENTRIES = 5000;
  private readonly usersStore = new Map<string, UserPlanRecord>();
  private readonly paidActivationsStore = new Map<string, PaidActivationRecord>();
  private readonly cpfRegistryStore = new Map<string, string>();
  private readonly deletedCpfQuotaStore = new Map<string, { count: number; resetMonth: string }>();
  private readonly pendingAnonCheckoutCpfStore = new Map<
    string,
    { cpfHash: string; cpfEncrypted: string; cpfLast4: string }
  >();
  private readonly processedWebhookRefs = new Set<string>();
  private readonly emitter = new EventEmitter();
  private readonly googleAuth = createFirestoreGoogleAuth();

  private setPendingAnonCheckoutCpf(
    referenceId: string,
    preparedCpf: { cpfHash: string; cpfEncrypted: string; cpfLast4: string }
  ): void {
    if (
      this.pendingAnonCheckoutCpfStore.size >= PagBankBillingService.MAX_MEMORY_CACHE_ENTRIES &&
      !this.pendingAnonCheckoutCpfStore.has(referenceId)
    ) {
      const oldestKey = this.pendingAnonCheckoutCpfStore.keys().next().value;
      if (oldestKey !== undefined) this.pendingAnonCheckoutCpfStore.delete(oldestKey);
    }
    this.pendingAnonCheckoutCpfStore.set(referenceId, preparedCpf);
  }

  private setUserStore(uid: string, record: UserPlanRecord): void {
    if (this.usersStore.size >= PagBankBillingService.MAX_MEMORY_CACHE_ENTRIES && !this.usersStore.has(uid)) {
      const oldestKey = this.usersStore.keys().next().value;
      if (oldestKey !== undefined) this.usersStore.delete(oldestKey);
    }
    this.usersStore.set(uid, record);
  }

  private setPaidActivationStore(key: string, record: PaidActivationRecord): void {
    if (this.paidActivationsStore.size >= PagBankBillingService.MAX_MEMORY_CACHE_ENTRIES && !this.paidActivationsStore.has(key)) {
      const oldestKey = this.paidActivationsStore.keys().next().value;
      if (oldestKey !== undefined) this.paidActivationsStore.delete(oldestKey);
    }
    this.paidActivationsStore.set(key, record);
  }

  private recordMemoryWebhookRef(referenceId: string): void {
    if (this.processedWebhookRefs.size >= 5000) {
      const oldest = this.processedWebhookRefs.values().next().value;
      if (oldest !== undefined) this.processedWebhookRefs.delete(oldest);
    }
    this.processedWebhookRefs.add(referenceId);
  }

  /**
   * Reivindica de forma idempotente o processamento de um referenceId de pagamento/webhook
   * (usando Firestore `processed_webhooks/{sha256}` com pré-condição `exists=false` quando configurado,
   * evitando replay em cold starts ou múltiplas instâncias).
   */
  public async claimWebhookReference(referenceId: string): Promise<boolean> {
    const cleanRef = referenceId.trim();
    if (!cleanRef) return false;
    if (this.processedWebhookRefs.has(cleanRef)) {
      return false;
    }

    const projectId = getFirestoreProjectId();
    if (projectId) {
      try {
        const client = await this.googleAuth.getClient();
        const token = (await client.getAccessToken())?.token;
        if (token) {
          const refHash = hashTokenSha256(cleanRef);
          const url = buildFirestoreDocumentUrl(
            projectId,
            `processed_webhooks/${encodeURIComponent(refHash)}`,
            'currentDocument.exists=false'
          );
          const res = await fetchWithTimeout(
            url,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                fields: {
                  referenceId: { stringValue: cleanRef },
                  processedAt: { timestampValue: new Date().toISOString() },
                },
              }),
            },
            6000
          );
          if (res.status === 409 || res.status === 412) {
            this.recordMemoryWebhookRef(cleanRef);
            return false;
          }
          if (res.ok) {
            this.recordMemoryWebhookRef(cleanRef);
            return true;
          }
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.claimWebhookReference', err);
      }
    }

    this.recordMemoryWebhookRef(cleanRef);
    return true;
  }

  private async getFirestoreUser(uid: string): Promise<UserPlanRecord | null> {
    const projectId = getFirestoreProjectId();
    if (!projectId) return null;

    try {
      const client = await this.googleAuth.getClient();
      const token = (await client.getAccessToken())?.token;
      if (!token) return null;

      const url = buildFirestoreDocumentUrl(projectId, `users/${encodeURIComponent(uid)}`);
      const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${token}` } }, 6000);
      if (!res.ok) return null;

      const doc = (await res.json()) as FirestoreDoc;
      const f = doc?.fields || {};
      const planRaw = String(f?.plan?.stringValue || 'free');
      const plan: SubscriptionPlan =
        planRaw === 'essential_monthly' || planRaw === 'pro_lifetime' ? planRaw : 'free';
      const statusRaw = String(f?.planStatus?.stringValue || 'active');
      const planStatus: UserPlanRecord['planStatus'] =
        statusRaw === 'pending' || statusRaw === 'canceled' ? statusRaw : 'active';

      const roleRaw = String(f?.role?.stringValue || 'user');
      const role: 'owner' | 'user' = roleRaw === 'owner' ? 'owner' : 'user';
      const isOwner = Boolean(f?.isOwner?.booleanValue) || role === 'owner';
      const lifetimeAccess = Boolean(f?.lifetimeAccess?.booleanValue) || plan === 'pro_lifetime' || isOwner;
      const unlimitedQuota = Boolean(f?.unlimitedQuota?.booleanValue) || isOwner;

      const cpfHash = f?.cpfHash?.stringValue || undefined;
      const cpfEncrypted = f?.cpfEncrypted?.stringValue || undefined;
      const cpfLast4 = f?.cpfLast4?.stringValue || undefined;
      const hasCpfBound = Boolean(f?.hasCpfBound?.booleanValue) || Boolean(cpfHash);

      return {
        uid,
        email: f?.email?.stringValue || undefined,
        name: f?.name?.stringValue || undefined,
        role,
        isOwner,
        plan: isOwner ? 'pro_lifetime' : plan,
        planStatus,
        lifetimeAccess,
        unlimitedQuota,
        hasCpfBound,
        cpfLast4,
        cpfHash,
        cpfEncrypted,
        planStartedAt: f?.planStartedAt?.timestampValue || f?.planStartedAt?.stringValue || null,
        planExpiresAt: f?.planExpiresAt?.timestampValue || f?.planExpiresAt?.stringValue || null,
        nextBillingDate: f?.nextBillingDate?.timestampValue || f?.nextBillingDate?.stringValue || null,
        updatedAt: f?.updatedAt?.timestampValue || new Date().toISOString(),
      };
    } catch (err: unknown) {
      logNonFatalError('PagBankBillingService.getFirestoreUser', err);
      return null;
    }
  }

  private async persistFirestoreUser(record: UserPlanRecord): Promise<void> {
    const projectId = getFirestoreProjectId();
    if (!projectId) return;

    try {
      const client = await this.googleAuth.getClient();
      const token = (await client.getAccessToken())?.token;
      if (!token) return;

      const maskPaths = [
        'plan',
        'planStatus',
        'subscriptionStatus',
        'role',
        'isOwner',
        'lifetimeAccess',
        'unlimitedQuota',
        'planStartedAt',
        'planExpiresAt',
        'nextBillingDate',
        'updatedAt',
      ];
      const toNullableTimestampField = (iso?: string | null) =>
        iso ? { timestampValue: iso } : { nullValue: null };

      const fields: Record<string, unknown> = {
        plan: { stringValue: record.plan },
        planStatus: { stringValue: record.planStatus },
        subscriptionStatus: { stringValue: record.planStatus },
        role: { stringValue: record.role },
        isOwner: { booleanValue: record.isOwner },
        lifetimeAccess: { booleanValue: record.lifetimeAccess },
        unlimitedQuota: { booleanValue: record.unlimitedQuota },
        planStartedAt: toNullableTimestampField(record.planStartedAt),
        planExpiresAt: toNullableTimestampField(record.planExpiresAt),
        nextBillingDate: toNullableTimestampField(record.nextBillingDate),
        updatedAt: { timestampValue: record.updatedAt },
      };

      if (record.email?.trim()) {
        maskPaths.push('email');
        fields.email = { stringValue: record.email.trim() };
      }
      if (record.name?.trim()) {
        maskPaths.push('name');
        fields.name = { stringValue: record.name.trim() };
      }
      if (record.hasCpfBound && record.cpfHash && record.cpfEncrypted) {
        maskPaths.push('hasCpfBound', 'cpfHash', 'cpfEncrypted');
        fields.hasCpfBound = { booleanValue: true };
        fields.cpfHash = { stringValue: record.cpfHash };
        fields.cpfEncrypted = { stringValue: record.cpfEncrypted };
        if (record.cpfLast4) {
          maskPaths.push('cpfLast4');
          fields.cpfLast4 = { stringValue: record.cpfLast4 };
        }
      }

      const maskQuery = maskPaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join('&');
      const url = buildFirestoreDocumentUrl(
        projectId,
        `users/${encodeURIComponent(record.uid)}`,
        maskQuery
      );

      await fetchWithTimeout(url, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields }),
      }, 6000);
    } catch (err: unknown) {
      logNonFatalError('PagBankBillingService.persistFirestoreUser', err);
    }
  }

  public async getOrInitUserPlan(
    uid: string,
    profile?: { email?: string; emailVerified?: boolean; name?: string; isOwner?: boolean }
  ): Promise<UserPlanRecord> {
    if (profile?.isOwner) {
      const ownerRecord: UserPlanRecord = {
        uid,
        email: profile?.email,
        name: profile?.name,
        role: 'owner',
        isOwner: true,
        plan: 'pro_lifetime',
        planStatus: 'active',
        lifetimeAccess: true,
        unlimitedQuota: true,
        updatedAt: new Date().toISOString(),
      };
      this.setUserStore(uid, ownerRecord);
      await this.persistFirestoreUser(ownerRecord);
      return ownerRecord;
    }

    const fromFirestore = await this.getFirestoreUser(uid);
    const existing = fromFirestore || this.usersStore.get(uid) || null;
    if (existing && existing.plan !== 'free') {
      // Verifica expiração real do plano mensal (30 dias) e rebaixa automaticamente para 'free'
      if (
        !existing.isOwner &&
        existing.plan === 'essential_monthly' &&
        existing.planStatus === 'active' &&
        existing.planExpiresAt
      ) {
        const expiresMs = Date.parse(existing.planExpiresAt);
        if (Number.isFinite(expiresMs) && expiresMs < Date.now()) {
          const downgraded: UserPlanRecord = {
            ...existing,
            email: existing.email || profile?.email || undefined,
            name: existing.name || profile?.name || undefined,
            plan: 'free',
            planStatus: 'canceled',
            lifetimeAccess: false,
            updatedAt: new Date().toISOString(),
          };
          this.setUserStore(uid, downgraded);
          await this.persistFirestoreUser(downgraded);
          this.emitter.emit(`user:${uid}`, downgraded);
          return downgraded;
        }
      }

      const mergedEmail = existing.email || profile?.email || undefined;
      const mergedName = existing.name || profile?.name || undefined;
      if (mergedEmail !== existing.email || mergedName !== existing.name) {
        const enriched: UserPlanRecord = {
          ...existing,
          email: mergedEmail,
          name: mergedName,
          updatedAt: new Date().toISOString(),
        };
        this.setUserStore(uid, enriched);
        await this.persistFirestoreUser(enriched);
        return enriched;
      }
      this.setUserStore(uid, existing);
      return existing;
    }

    // Só vincula ativação pendente por e-mail se o provedor tiver verificado o e-mail
    const normalizedEmail = (profile?.email || existing?.email || '').trim().toLowerCase();
    if (normalizedEmail && profile?.emailVerified === true) {
      const pendingAct = await this.findPendingPaidActivationByEmail(normalizedEmail);
      if (pendingAct) {
        const now = new Date();
        const nowIso = now.toISOString();
        const thirtyDaysAheadIso = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
        const isEssentialMonthly = pendingAct.plan === 'essential_monthly';
        const isProLifetime = pendingAct.plan === 'pro_lifetime';

        const activatedRecord: UserPlanRecord = {
          uid,
          email: existing?.email || profile?.email || pendingAct.email,
          name: existing?.name || profile?.name || pendingAct.name,
          role: existing?.role || 'user',
          isOwner: Boolean(existing?.isOwner),
          plan: existing?.isOwner ? 'pro_lifetime' : pendingAct.plan,
          planStatus: 'active',
          lifetimeAccess: Boolean(existing?.isOwner) || isProLifetime,
          unlimitedQuota: Boolean(existing?.unlimitedQuota),
          hasCpfBound: existing?.hasCpfBound,
          cpfLast4: existing?.cpfLast4,
          cpfHash: existing?.cpfHash,
          cpfEncrypted: existing?.cpfEncrypted,
          planStartedAt: nowIso,
          planExpiresAt: isEssentialMonthly ? thirtyDaysAheadIso : null,
          nextBillingDate: isEssentialMonthly ? thirtyDaysAheadIso : null,
          updatedAt: nowIso,
        };
        this.setUserStore(uid, activatedRecord);
        await this.persistFirestoreUser(activatedRecord);
        this.emitter.emit(`user:${uid}`, activatedRecord);
        await this.completePaidActivation(pendingAct.tokenDocId || pendingAct.activationToken, uid).catch(
          (err: unknown) => logNonFatalError('PagBankBillingService.getOrInitUserPlan.completePaidActivation', err)
        );
        if (!activatedRecord.hasCpfBound && pendingAct.cpfHash && pendingAct.cpfEncrypted && pendingAct.cpfLast4) {
          const bound = await this.bindUserCpfFieldsFromActivation(uid, pendingAct).catch((err: unknown) => {
            logNonFatalError('PagBankBillingService.getOrInitUserPlan.bindUserCpfFromActivation', err);
            return null;
          });
          if (bound) return bound;
        }
        return activatedRecord;
      }
    }

    if (existing) {
      const mergedEmail = existing.email || profile?.email || undefined;
      const mergedName = existing.name || profile?.name || undefined;
      if (mergedEmail !== existing.email || mergedName !== existing.name) {
        const enriched: UserPlanRecord = {
          ...existing,
          email: mergedEmail,
          name: mergedName,
          updatedAt: new Date().toISOString(),
        };
        this.setUserStore(uid, enriched);
        await this.persistFirestoreUser(enriched);
        return enriched;
      }
      this.setUserStore(uid, existing);
      return existing;
    }

    const initial: UserPlanRecord = {
      uid,
      email: profile?.email,
      name: profile?.name,
      role: 'user',
      isOwner: false,
      plan: 'free',
      planStatus: 'active',
      lifetimeAccess: false,
      unlimitedQuota: false,
      updatedAt: new Date().toISOString(),
    };
    this.setUserStore(uid, initial);
    await this.persistFirestoreUser(initial);
    return initial;
  }

  public async updateUserPlan(
    uid: string,
    plan: SubscriptionPlan,
    planStatus: UserPlanRecord['planStatus'] = 'active',
    profile?: { email?: string; name?: string }
  ): Promise<UserPlanRecord> {
    const current = await this.getOrInitUserPlan(uid, profile);
    const effectivePlan: SubscriptionPlan = current.isOwner ? 'pro_lifetime' : plan;
    const now = new Date();
    const nowIso = now.toISOString();

    let planStartedAt = current.planStartedAt ?? null;
    let planExpiresAt = current.planExpiresAt ?? null;
    let nextBillingDate = current.nextBillingDate ?? null;

    if (planStatus === 'active') {
      if (effectivePlan === 'essential_monthly') {
        const currentExpiresMs =
          current.plan === 'essential_monthly' && current.planStatus === 'active' && current.planExpiresAt
            ? Date.parse(current.planExpiresAt)
            : NaN;
        const hasRemainingTime = Number.isFinite(currentExpiresMs) && currentExpiresMs > now.getTime();
        const baseMs = hasRemainingTime ? currentExpiresMs : now.getTime();
        const thirtyDaysAheadIso = new Date(baseMs + 30 * 24 * 60 * 60 * 1000).toISOString();
        planStartedAt = hasRemainingTime && current.planStartedAt ? current.planStartedAt : nowIso;
        planExpiresAt = thirtyDaysAheadIso;
        nextBillingDate = thirtyDaysAheadIso;
      } else if (effectivePlan === 'pro_lifetime') {
        planStartedAt = nowIso;
        planExpiresAt = null;
        nextBillingDate = null;
      }
    }

    const updated: UserPlanRecord = {
      ...current,
      plan: effectivePlan,
      planStatus,
      lifetimeAccess: current.isOwner || effectivePlan === 'pro_lifetime',
      planStartedAt,
      planExpiresAt,
      nextBillingDate,
      updatedAt: nowIso,
    };
    this.setUserStore(uid, updated);
    await this.persistFirestoreUser(updated);
    this.emitter.emit(`user:${uid}`, updated);
    return updated;
  }

  public subscribeUserPlan(uid: string, listener: (record: UserPlanRecord) => void): () => void {
    const eventName = `user:${uid}`;
    this.emitter.on(eventName, listener);
    return () => {
      this.emitter.off(eventName, listener);
    };
  }

  /**
   * Cria sessão de checkout no PagBank usando valores fixos do servidor (3999 ou 11999 centavos).
   * Suporta tanto upgrade autenticado (com uid) quanto checkout anônimo da Landing Page (uid='anon').
   */
  public async createCheckout(params: {
    uid?: string;
    plan: PaidPlanId;
    customerEmail?: string;
    customerName?: string;
    customerTaxId?: string;
    customerPhone?: string;
    originUrl?: string;
    paymentMethod?: 'PIX' | 'CREDIT_CARD';
    encryptedCard?: string;
    cardHolderName?: string;
    installments?: number;
  }) {
    const planSpec = PAGBANK_PLAN_CATALOG[params.plan];
    const checkoutId = crypto.randomUUID();
    if (!planSpec) {
      return {
        mode: 'pagbank_api_error' as const,
        checkoutId,
        referenceId: '',
        plan: params.plan,
        amountCents: 0,
        checkoutUrl: null,
        message: 'Plano selecionado inválido. Escolha Essencial Mensal ou Completo Vitalício.',
      };
    }
    const paymentMethod = params.paymentMethod === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX';
    const effectiveAmountCents =
      paymentMethod === 'CREDIT_CARD' ? planSpec.cardAmountCents : planSpec.amountCents;
    const effectiveInstallments =
      planSpec.id === 'essential_monthly'
        ? 1
        : Math.max(1, Math.min(3, Number(params.installments) || 1));
    const isAnonymous = !params.uid || params.uid === 'anon' || params.uid === 'guest';
    const refOwner = isAnonymous ? 'anon' : params.uid;
    const referenceId = `${refOwner}:${planSpec.id}:${checkoutId}`;
    const isSandbox = String(process.env.PAGBANK_ENV || '').trim().toLowerCase() === 'sandbox';
    const rawToken = (
      (isSandbox ? process.env.PAGBANK_SANDBOX_TOKEN : '') ||
      SecretsVault.get('PAGBANK_TOKEN') ||
      process.env.PAGBANK_TOKEN ||
      ''
    ).trim();
    const pagbankToken = rawToken.replace(/^Bearer\s+/i, '').replace(/[\r\n]+/g, '').trim();
    const ordersEndpoint = isSandbox
      ? 'https://sandbox.api.pagseguro.com/orders'
      : 'https://api.pagseguro.com/orders';

    const frontendBase = (
      process.env.FRONTEND_URL ||
      params.originUrl ||
      process.env.APP_URL ||
      'https://opensketch-e7eb1.web.app'
    ).replace(/\/+$/, '');
    const publicHttpsBase = (
      frontendBase.startsWith('https://')
        ? frontendBase
        : process.env.APP_URL || 'https://opensketch-e7eb1.web.app'
    ).replace(/\/+$/, '');
    const webhookUrlEnv = (process.env.PAGBANK_WEBHOOK_URL || '').trim();
    const backendBaseEnv = (
      process.env.BACKEND_URL ||
      process.env.RENDER_EXTERNAL_URL ||
      ''
    )
      .trim()
      .replace(/\/+$/, '');
    const notificationUrl = webhookUrlEnv.startsWith('https://')
      ? webhookUrlEnv
      : backendBaseEnv.startsWith('https://')
      ? `${backendBaseEnv}/api/webhooks/pagbank`
      : `${publicHttpsBase}/api/webhooks/pagbank`;

    const rawName = String(params.customerName || '').trim();
    const safeCustomerName = (rawName.length >= 2 ? rawName : 'Cliente opensketch').slice(0, 120);
    const rawEmail = String(params.customerEmail || '').trim().toLowerCase();
    const safeCustomerEmail = (rawEmail.includes('@') ? rawEmail : 'pagamentos@opensketch.app').slice(0, 120);
    const rawTaxDigits = String(params.customerTaxId || '').replace(/\D/g, '');
    if (
      (rawTaxDigits.length > 0 && rawTaxDigits.length !== 11 && rawTaxDigits.length !== 14) ||
      (!isSandbox && pagbankToken && !isValidCpfOrCnpjDigits(rawTaxDigits))
    ) {
      return {
        mode: 'pagbank_api_error' as const,
        checkoutId,
        referenceId,
        plan: planSpec.id,
        amountCents: effectiveAmountCents,
        checkoutUrl: null,
        message: 'CPF ou CNPJ inválido para o PagBank. Verifique os dígitos informados e tente novamente.',
      };
    }
    const safeTaxId = rawTaxDigits.length === 11 || rawTaxDigits.length === 14 ? rawTaxDigits : '12345678909';
    if (isAnonymous && rawTaxDigits.length === 11 && isValidCpfDigits(rawTaxDigits)) {
      this.setPendingAnonCheckoutCpf(referenceId, prepareBoundCpfFields(rawTaxDigits));
    }

    let phoneDigits = String(params.customerPhone || '').replace(/\D/g, '');
    if (phoneDigits.startsWith('55') && (phoneDigits.length === 12 || phoneDigits.length === 13)) {
      phoneDigits = phoneDigits.slice(2);
    }
    const safePhone =
      phoneDigits.length === 10 || phoneDigits.length === 11
        ? {
            country: '55',
            area: phoneDigits.slice(0, 2),
            number: phoneDigits.slice(2),
            type: 'MOBILE' as const,
          }
        : {
            country: '55',
            area: '92',
            number: '985858661',
            type: 'MOBILE' as const,
          };

    const pixExpirationIso = new Date(Date.now() + 30 * 60 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z');

    if (paymentMethod === 'CREDIT_CARD' && !params.encryptedCard?.trim()) {
      return {
        mode: 'pagbank_api_error' as const,
        checkoutId,
        referenceId,
        plan: planSpec.id,
        amountCents: effectiveAmountCents,
        checkoutUrl: null,
        message: 'Cartão criptografado (encryptedCard) é obrigatório para pagamento com Cartão de Crédito.',
      };
    }

    if (pagbankToken) {
      try {
        const orderBody: Record<string, unknown> = {
          reference_id: referenceId,
          customer: {
            name: safeCustomerName,
            email: safeCustomerEmail,
            tax_id: safeTaxId,
            phones: [safePhone],
          },
          items: [
            {
              reference_id: planSpec.id,
              name: planSpec.name,
              quantity: 1,
              unit_amount: effectiveAmountCents,
            },
          ],
          notification_urls: [notificationUrl],
        };

        if (paymentMethod === 'CREDIT_CARD') {
          orderBody.charges = [
            {
              reference_id: `chg_${checkoutId}`,
              description: planSpec.name,
              amount: {
                value: effectiveAmountCents,
                currency: 'BRL',
              },
              payment_method: {
                type: 'CREDIT_CARD',
                installments: effectiveInstallments,
                capture: true,
                card: {
                  encrypted: params.encryptedCard!.trim(),
                  store: false,
                },
                holder: {
                  name: (params.cardHolderName || safeCustomerName).trim().slice(0, 120),
                },
              },
            },
          ];
        } else {
          orderBody.charges = [
            {
              reference_id: `chg_${checkoutId}`,
              description: planSpec.name,
              amount: {
                value: effectiveAmountCents,
                currency: 'BRL',
              },
              payment_method: {
                type: 'PIX',
                pix: {
                  expiration_date: pixExpirationIso,
                },
              },
            },
          ];
        }

        const debugLogsFlag = String(process.env.PAGBANK_DEBUG_LOGS || '').trim().toLowerCase();
        const pagbankEnvRaw = String(process.env.PAGBANK_ENV || '').trim().toLowerCase();
        const enablePagBankDebugLogs =
          debugLogsFlag === 'true' || (debugLogsFlag !== 'false' && pagbankEnvRaw === 'production');

        if (enablePagBankDebugLogs) {
          console.log(
            JSON.stringify({
              tag: 'PAGBANK_ORDERS_REQUEST',
              timestamp: new Date().toISOString(),
              method: 'POST',
              endpoint: ordersEndpoint,
              headers: {
                Authorization: 'Bearer [REDACTED]',
                'Content-Type': 'application/json',
                Accept: 'application/json',
              },
              requestBody: SecretsVault.redactSensitiveData(orderBody),
            })
          );
        }

        const res = await fetchWithTimeout(
          ordersEndpoint,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${pagbankToken}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify(orderBody),
          },
          12000
        );

        let rawResText = '';
        let parsedResBody: unknown = null;
        if (typeof res.text === 'function') {
          rawResText = await res.text().catch(() => '');
          if (rawResText) {
            try {
              parsedResBody = JSON.parse(rawResText);
            } catch {
              parsedResBody = rawResText;
            }
          }
        } else if (typeof res.json === 'function') {
          parsedResBody = await res.json().catch(() => null);
          rawResText = parsedResBody ? JSON.stringify(parsedResBody) : '';
        }

        if (enablePagBankDebugLogs) {
          console.log(
            JSON.stringify({
              tag: 'PAGBANK_ORDERS_RESPONSE',
              timestamp: new Date().toISOString(),
              method: 'POST',
              endpoint: ordersEndpoint,
              status: res.status,
              ok: res.ok,
              requestBody: SecretsVault.redactSensitiveData(orderBody),
              responseBody: SecretsVault.redactSensitiveData(parsedResBody),
            })
          );
        }

        if (res.ok) {
          const data = (
            parsedResBody && typeof parsedResBody === 'object' ? parsedResBody : {}
          ) as PagBankOrderResponse;
          if (paymentMethod === 'CREDIT_CARD') {
            const charge = Array.isArray(data?.charges) ? data.charges[0] : null;
            const chargeStatusRaw = typeof charge?.status === 'string' ? charge.status : null;
            const normalizedChargeStatus = String(chargeStatusRaw || '').toUpperCase();
            let activated = false;
            let activationToken: string | undefined;
            let updatedUserPlan: UserPlanRecord | undefined;

            if (normalizedChargeStatus === 'PAID') {
              if (isAnonymous) {
                const activation = await this.createPaidActivation({
                  referenceId,
                  email: safeCustomerEmail,
                  name: safeCustomerName,
                  plan: planSpec.id,
                  customerTaxId: rawTaxDigits,
                });
                activated = true;
                activationToken = activation.activationToken;
              } else if (params.uid) {
                await this.getOrInitUserPlan(params.uid, {
                  email: safeCustomerEmail,
                  name: safeCustomerName,
                });
                updatedUserPlan = await this.updateUserPlan(params.uid, planSpec.id, 'active');
                activated = true;
              }
            }

            let cardStatusMessage: string | undefined;
            if (normalizedChargeStatus === 'DECLINED' || normalizedChargeStatus === 'CANCELED') {
              cardStatusMessage =
                'Pagamento não autorizado pela operadora do cartão. Verifique os dados, limite ou tente via PIX.';
            } else if (normalizedChargeStatus === 'IN_ANALYSIS' || normalizedChargeStatus === 'WAITING' || normalizedChargeStatus === 'AUTHORIZED') {
              cardStatusMessage =
                'Cobrança em processamento pelo PagBank. Assim que for confirmada, seu acesso será liberado automaticamente.';
            }

            return {
              mode: 'pagbank_card' as const,
              checkoutId: data?.id || checkoutId,
              orderId: data?.id || checkoutId,
              chargeId: charge?.id || null,
              chargeStatus: chargeStatusRaw,
              activated,
              ...(cardStatusMessage ? { message: cardStatusMessage } : {}),
              ...(activationToken ? { activationToken } : {}),
              ...(updatedUserPlan ? { userPlan: updatedUserPlan } : {}),
              referenceId,
              plan: planSpec.id,
              amountCents: effectiveAmountCents,
              checkoutUrl: null,
            };
          }
          const firstCharge = Array.isArray(data?.charges) ? data.charges[0] : null;
          const pm = firstCharge?.payment_method;
          const pixData = pm?.pix;
          const rootQrCode = Array.isArray(data?.qr_codes) ? data.qr_codes[0] : null;

          const copyPasteCandidates = [
            firstCharge?.qr_code?.text,
            firstCharge?.qr_code?.emv,
            pixData?.emv,
            pixData?.text,
            pixData?.qr_code?.emv,
            pixData?.qr_code?.text,
            pm?.emv,
            pm?.text,
            rootQrCode?.text,
            rootQrCode?.emv,
          ];
          const pixCopyPaste =
            copyPasteCandidates.find((v): v is string => typeof v === 'string' && v.trim().length > 0) || null;

          const allLinks: PagBankLink[] = [
            ...(Array.isArray(firstCharge?.qr_code?.links) ? firstCharge.qr_code.links : []),
            ...(Array.isArray(pixData?.links) ? pixData.links : []),
            ...(Array.isArray(pixData?.qr_code?.links) ? pixData.qr_code.links : []),
            ...(Array.isArray(pm?.links) ? pm.links : []),
            ...(Array.isArray(firstCharge?.links) ? firstCharge.links : []),
            ...(Array.isArray(rootQrCode?.links) ? rootQrCode.links : []),
            ...(Array.isArray(data?.links) ? data.links : []),
          ];
          const qrPngLink = allLinks.find((l) => l?.rel === 'QRCODE.PNG')?.href || null;
          const qrBase64Link = allLinks.find((l) => l?.rel === 'QRCODE.BASE64')?.href || null;
          const qrGenericLink =
            allLinks.find((l) => String(l?.rel || '').toUpperCase().startsWith('QRCODE') && Boolean(l?.href))?.href ||
            null;
          const pixExpiresAt =
            firstCharge?.qr_code?.expiration_date ||
            pixData?.expiration_date ||
            pixData?.qr_code?.expiration_date ||
            pm?.expiration_date ||
            rootQrCode?.expiration_date ||
            pixExpirationIso;

          const resolvedQrUrl = qrPngLink || qrBase64Link || qrGenericLink || null;
          if (!pixCopyPaste && !resolvedQrUrl) {
            return {
              mode: 'pagbank_api_error' as const,
              checkoutId,
              referenceId,
              plan: planSpec.id,
              amountCents: effectiveAmountCents,
              checkoutUrl: null,
              message: 'O PagBank não retornou o código PIX para este pedido. Tente novamente em instantes.',
            };
          }

          return {
            mode: 'pagbank_pix' as const,
            checkoutId: data?.id || checkoutId,
            orderId: data?.id || checkoutId,
            chargeId: firstCharge?.id || null,
            referenceId,
            plan: planSpec.id,
            amountCents: effectiveAmountCents,
            checkoutUrl: null,
            pixCopyPaste,
            pixQrCodeUrl: resolvedQrUrl,
            pixExpiresAt,
          };
        } else {
          const errPayload = (
            parsedResBody && typeof parsedResBody === 'object' ? parsedResBody : {}
          ) as { error_messages?: PagBankErrorMessage[] };
          const errorMessages = Array.isArray(errPayload.error_messages) ? errPayload.error_messages : [];
          console.error(
            JSON.stringify({
              tag: 'PAGBANK_ORDERS_ERROR',
              timestamp: new Date().toISOString(),
              endpoint: ordersEndpoint,
              status: res.status,
              referenceId,
              paymentMethod,
              taxIdDigitsLength: rawTaxDigits.length,
              error_messages: SecretsVault.redactSensitiveData(errorMessages),
              responseBody: SecretsVault.redactSensitiveData(parsedResBody ?? rawResText),
            })
          );
          const hasTaxIdError = errorMessages.some(
            (em) =>
              String(em?.parameter_name || '').toLowerCase() === 'customer.tax_id' ||
              String(em?.description || '').toLowerCase().includes('tax_id')
          );
            return {
            mode: 'pagbank_api_error' as const,
            checkoutId,
            referenceId,
            plan: planSpec.id,
            amountCents: effectiveAmountCents,
            checkoutUrl: null,
            message: hasTaxIdError
              ? 'CPF ou CNPJ inválido para o PagBank. Verifique os dígitos informados e tente novamente.'
              : `PagBank API retornou ${res.status}. Verifique os dados do pedido ou tente novamente.`,
          };
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.createCheckout', err);
        return {
          mode: 'pagbank_api_error' as const,
          checkoutId,
          referenceId,
          plan: planSpec.id,
          amountCents: effectiveAmountCents,
          checkoutUrl: null,
          message: 'Falha de comunicação ou tempo esgotado ao conectar com o PagBank. Tente novamente em instantes.',
        };
      }
    }

    return {
      mode: 'pagbank_pending_token' as const,
      checkoutId,
      referenceId,
      plan: planSpec.id,
      amountCents: effectiveAmountCents,
      checkoutUrl: null,
      message: 'Pedido preparado no servidor. Configure PAGBANK_TOKEN para gerar o PIX no PagBank.',
    };
  }

  /**
   * Valida assinatura enviada pelo PagBank no webhook, aceitando tanto HMAC-SHA256(rawBody, secret)
   * quanto o padrão oficial v2 do x-authenticity-token: SHA-256(token + '-' + rawBody).
   */
  public verifyWebhookSignature(rawBody: string, signatureHeader?: string | string[]): boolean {
    const isSandbox = String(process.env.PAGBANK_ENV || '').trim().toLowerCase() === 'sandbox';
    const rawCandidates = [
      SecretsVault.get('PAGBANK_WEBHOOK_SECRET'),
      process.env.PAGBANK_WEBHOOK_SECRET,
      SecretsVault.get('PAGBANK_TOKEN'),
      process.env.PAGBANK_TOKEN,
      isSandbox ? process.env.PAGBANK_SANDBOX_TOKEN : '',
    ];
    const candidateSecrets = Array.from(
      new Set(
        rawCandidates
          .map((s) =>
            String(s || '')
              .replace(/^Bearer\s+/i, '')
              .replace(/[\r\n]+/g, '')
              .trim()
          )
          .filter(Boolean)
      )
    );

    if (candidateSecrets.length === 0) {
      return process.env.NODE_ENV !== 'production';
    }

    const provided = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
    if (!provided || typeof provided !== 'string') {
      return false;
    }

    const cleanProvided = provided.replace(/^sha256=/i, '').trim().toLowerCase();
    const timingSafeHexEqual = (a: string, b: string): boolean => {
      if (a.length === 0 || a.length !== b.length) return false;
      return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
    };

    for (const secret of candidateSecrets) {
      const expectedHmac = crypto
        .createHmac('sha256', secret)
        .update(rawBody, 'utf8')
        .digest('hex')
        .toLowerCase();
      if (timingSafeHexEqual(cleanProvided, expectedHmac)) {
        return true;
      }

      const expectedAuthenticityToken = crypto
        .createHash('sha256')
        .update(`${secret}-${rawBody}`, 'utf8')
        .digest('hex')
        .toLowerCase();
      if (timingSafeHexEqual(cleanProvided, expectedAuthenticityToken)) {
        return true;
      }
    }

    return false;
  }

  public async createPaidActivation(params: {
    referenceId: string;
    email: string;
    name?: string;
    plan: PaidPlanId;
    customerTaxId?: string;
  }): Promise<PaidActivationRecord & { alreadyExisted?: boolean }> {
    const existing = await this.getPaidActivation({ ref: params.referenceId });
    if (existing) {
      return { ...existing, alreadyExisted: true };
    }

    const rawCpfDigits = String(params.customerTaxId || '').replace(/\D/g, '');
    const cachedPreparedCpf = this.pendingAnonCheckoutCpfStore.get(params.referenceId) || null;
    this.pendingAnonCheckoutCpfStore.delete(params.referenceId);
    const preparedCpf =
      rawCpfDigits.length === 11 && isValidCpfDigits(rawCpfDigits)
        ? prepareBoundCpfFields(rawCpfDigits)
        : cachedPreparedCpf;

    const activationToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = hashTokenSha256(activationToken);
    const record: PaidActivationRecord = {
      activationToken,
      tokenDocId: tokenHash,
      referenceId: params.referenceId,
      email: params.email.trim().toLowerCase(),
      name: (params.name || '').trim(),
      plan: params.plan,
      status: 'pending_signup',
      paidAt: new Date().toISOString(),
      ...(preparedCpf
        ? {
            cpfHash: preparedCpf.cpfHash,
            cpfEncrypted: preparedCpf.cpfEncrypted,
            cpfLast4: preparedCpf.cpfLast4,
          }
        : {}),
    };
    this.setPaidActivationStore(tokenHash, record);

    const projectId = getFirestoreProjectId();
    if (projectId) {
      try {
        const client = await this.googleAuth.getClient();
        const token = (await client.getAccessToken())?.token;
        if (token) {
          const url = buildFirestoreDocumentUrl(
            projectId,
            `paid_activations/${encodeURIComponent(tokenHash)}`
          );
          const fields: Record<string, unknown> = {
            activationTokenHash: { stringValue: tokenHash },
            referenceId: { stringValue: record.referenceId },
            email: { stringValue: record.email },
            name: { stringValue: record.name },
            plan: { stringValue: record.plan },
            status: { stringValue: record.status },
            paidAt: { timestampValue: record.paidAt },
          };
          if (preparedCpf) {
            fields.cpfHash = { stringValue: preparedCpf.cpfHash };
            fields.cpfEncrypted = { stringValue: preparedCpf.cpfEncrypted };
            fields.cpfLast4 = { stringValue: preparedCpf.cpfLast4 };
          }
          await fetchWithTimeout(url, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields }),
          }, 6000);
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.createPaidActivation', err);
      }
    }

    return record;
  }

  private parseFirestoreActivationDoc(doc?: FirestoreDoc | null): PaidActivationRecord | null {
    const f = doc?.fields;
    const tokenOrHash = f?.activationTokenHash?.stringValue || f?.activationToken?.stringValue;
    if (!tokenOrHash) return null;
    const rawPlan = f?.plan?.stringValue === 'pro_lifetime' ? 'pro_lifetime' : 'essential_monthly';
    const rawStatus: PaidActivationRecord['status'] =
      f?.status?.stringValue === 'completed'
        ? 'completed'
        : f?.status?.stringValue === 'revoked' || f?.status?.stringValue === 'canceled'
        ? 'revoked'
        : 'pending_signup';
    return {
      activationToken: String(tokenOrHash),
      tokenDocId: String(tokenOrHash),
      referenceId: String(f?.referenceId?.stringValue || ''),
      email: String(f?.email?.stringValue || ''),
      name: String(f?.name?.stringValue || ''),
      plan: rawPlan,
      status: rawStatus,
      paidAt: String(f?.paidAt?.timestampValue || f?.paidAt?.stringValue || ''),
      updateTime: (doc as { updateTime?: string } | null | undefined)?.updateTime,
      completedUid: f?.completedUid?.stringValue || undefined,
      completedAt: f?.completedAt?.timestampValue || f?.completedAt?.stringValue || undefined,
      cpfHash: f?.cpfHash?.stringValue || undefined,
      cpfEncrypted: f?.cpfEncrypted?.stringValue || undefined,
      cpfLast4: f?.cpfLast4?.stringValue || undefined,
    };
  }

  private async findPendingPaidActivationByEmail(normalizedEmail: string): Promise<PaidActivationRecord | null> {
    if (!normalizedEmail) return null;

    const projectId = getFirestoreProjectId();
    if (projectId) {
      try {
        const client = await this.googleAuth.getClient();
        const authToken = (await client.getAccessToken())?.token;
        if (authToken) {
          const qUrl = buildFirestoreRunQueryUrl(projectId);
          const qRes = await fetchWithTimeout(
            qUrl,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                structuredQuery: {
                  from: [{ collectionId: 'paid_activations' }],
                  where: {
                    fieldFilter: {
                      field: { fieldPath: 'email' },
                      op: 'EQUAL',
                      value: { stringValue: normalizedEmail },
                    },
                  },
                  limit: 10,
                },
              }),
            },
            6000
          );
          if (qRes.ok) {
            const rows = (await qRes.json()) as Array<{ document?: FirestoreDoc }>;
            for (const row of rows || []) {
              const parsed = this.parseFirestoreActivationDoc(row?.document);
              if (parsed) {
                const cacheKey = parsed.tokenDocId || parsed.activationToken;
                if (cacheKey) this.setPaidActivationStore(cacheKey, parsed);
                if (parsed.status === 'pending_signup') {
                  return parsed;
                }
              }
            }
            return null;
          }
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.findPendingPaidActivationByEmail', err);
      }
    }

    for (const act of this.paidActivationsStore.values()) {
      if (act.email === normalizedEmail && act.status === 'pending_signup') {
        return act;
      }
    }

    return null;
  }

  public async getPaidActivation(params: {
    token?: string;
    ref?: string;
  }): Promise<PaidActivationRecord | null> {
    const cleanToken = (params.token || '').trim();
    const cleanRef = (params.ref || '').trim();
    const isSha256Hex = /^[a-f0-9]{64}$/i.test(cleanToken);
    const tokenHash = cleanToken ? hashTokenSha256(cleanToken) : '';
    const projectId = getFirestoreProjectId();

    const getCachedMemoryHit = (): PaidActivationRecord | null => {
      if (tokenHash && this.paidActivationsStore.has(tokenHash)) {
        return this.paidActivationsStore.get(tokenHash)!;
      }
      if (cleanToken && this.paidActivationsStore.has(cleanToken)) {
        return this.paidActivationsStore.get(cleanToken)!;
      }
      if (cleanRef) {
        for (const item of this.paidActivationsStore.values()) {
          if (item.referenceId === cleanRef) return item;
        }
      }
      return null;
    };

    const memoryHit = getCachedMemoryHit();
    if (memoryHit && memoryHit.status !== 'completed' && isPaidActivationExpired(memoryHit.paidAt)) {
      return null;
    }
    if (memoryHit && (!projectId || memoryHit.status === 'completed')) {
      return memoryHit;
    }

    if (!projectId) return memoryHit;

    try {
      const client = await this.googleAuth.getClient();
      const authToken = (await client.getAccessToken())?.token;
      if (!authToken) return memoryHit;

      const candidateDocIds = Array.from(
        new Set([tokenHash, isSha256Hex ? cleanToken.toLowerCase() : ''].filter(Boolean))
      );
      for (const docId of candidateDocIds) {
        const url = buildFirestoreDocumentUrl(
          projectId,
          `paid_activations/${encodeURIComponent(docId)}`
        );
        const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${authToken}` } }, 6000);
        if (res.ok) {
          const parsed = this.parseFirestoreActivationDoc((await res.json()) as FirestoreDoc);
          if (parsed) {
            if (parsed.status !== 'completed' && isPaidActivationExpired(parsed.paidAt)) {
              return null;
            }
            const hydrated = {
              ...parsed,
              activationToken: cleanToken || parsed.activationToken,
              tokenDocId: docId,
            };
            this.setPaidActivationStore(docId, hydrated);
            return hydrated;
          }
        }
      }

      if (cleanRef) {
        const qUrl = buildFirestoreRunQueryUrl(projectId);
        const qRes = await fetchWithTimeout(
          qUrl,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'paid_activations' }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: 'referenceId' },
                    op: 'EQUAL',
                    value: { stringValue: cleanRef },
                  },
                },
                limit: 1,
              },
            }),
          },
          6000
        );
        if (qRes.ok) {
          const rows = (await qRes.json()) as Array<{ document?: FirestoreDoc }>;
          const parsed = this.parseFirestoreActivationDoc(rows?.[0]?.document);
          if (parsed) {
            if (parsed.status !== 'completed' && isPaidActivationExpired(parsed.paidAt)) {
              return null;
            }
            const cacheKey = parsed.tokenDocId || parsed.activationToken;
            this.setPaidActivationStore(cacheKey, parsed);
            return parsed;
          }
        }
      }
    } catch (err: unknown) {
      logNonFatalError('PagBankBillingService.getPaidActivation', err);
    }

    return memoryHit;
  }

  public async completePaidActivation(activationToken: string, completedUid: string): Promise<PaidActivationRecord | null> {
    const existing = await this.getPaidActivation({ token: activationToken });
    if (!existing) return null;
    if (existing.status === 'completed') {
      return existing;
    }
    if (isPaidActivationExpired(existing.paidAt)) {
      return null;
    }

    const cleanToken = activationToken.trim();
    const tokenHash =
      existing.tokenDocId ||
      (/^[a-f0-9]{64}$/i.test(cleanToken) ? cleanToken.toLowerCase() : hashTokenSha256(cleanToken));
    const completedAt = new Date().toISOString();
    const updated: PaidActivationRecord = {
      ...existing,
      tokenDocId: tokenHash,
      status: 'completed',
      completedUid,
      completedAt,
    };

    const projectId = getFirestoreProjectId();
    if (projectId) {
      try {
        const client = await this.googleAuth.getClient();
        const token = (await client.getAccessToken())?.token;
        if (token) {
          const baseMask =
            'updateMask.fieldPaths=status&updateMask.fieldPaths=completedUid&updateMask.fieldPaths=completedAt';
          const precond = existing.updateTime
            ? `&currentDocument.updateTime=${encodeURIComponent(existing.updateTime)}`
            : '&currentDocument.exists=true';
          const url = buildFirestoreDocumentUrl(
            projectId,
            `paid_activations/${encodeURIComponent(tokenHash)}`,
            `${baseMask}${precond}`
          );
          const patchRes = await fetchWithTimeout(
            url,
            {
              method: 'PATCH',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                fields: {
                  status: { stringValue: 'completed' },
                  completedUid: { stringValue: completedUid },
                  completedAt: { timestampValue: completedAt },
                },
              }),
            },
            6000
          );
          if (patchRes.status === 409 || patchRes.status === 412 || patchRes.status === 400) {
            return null;
          }
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.completePaidActivation', err);
      }
    }

    this.setPaidActivationStore(tokenHash, updated);
    return updated;
  }

  private async reserveCpfRegistry(
    uid: string,
    cpfHash: string,
    cpfLast4: string
  ): Promise<{ status: 'ok' | 'in_use' | 'error'; carriedFreeQuota?: { count: number; resetMonth: string } }> {
    const memOwner = this.cpfRegistryStore.get(cpfHash);
    if (memOwner && memOwner !== uid) {
      return { status: 'in_use' };
    }

    let carriedFreeQuota = this.deletedCpfQuotaStore.get(cpfHash);
    const projectId = getFirestoreProjectId();
    if (projectId) {
      try {
        const client = await this.googleAuth.getClient();
        const token = (await client.getAccessToken())?.token;
        if (token) {
          const url = buildFirestoreDocumentUrl(
            projectId,
            `cpf_registry/${encodeURIComponent(cpfHash)}`,
            'currentDocument.exists=false'
          );
          const nowIso = new Date().toISOString();
          const res = await fetchWithTimeout(
            url,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                fields: {
                  uid: { stringValue: uid },
                  status: { stringValue: 'active' },
                  cpfLast4: { stringValue: cpfLast4 },
                  boundAt: { timestampValue: nowIso },
                },
              }),
            },
            6000
          );

          if (!res.ok) {
            if (res.status === 409 || res.status === 412 || res.status === 400) {
              const existingUrl = buildFirestoreDocumentUrl(
                projectId,
                `cpf_registry/${encodeURIComponent(cpfHash)}`
              );
              const existingRes = await fetchWithTimeout(
                existingUrl,
                { headers: { Authorization: `Bearer ${token}` } },
                6000
              );
              if (existingRes.ok) {
                const doc = (await existingRes.json()) as FirestoreDoc & { updateTime?: string };
                const ownerUid = doc?.fields?.uid?.stringValue || '';
                const regStatus = doc?.fields?.status?.stringValue || (ownerUid ? 'active' : 'deleted');
                const quotaCount = Number(doc?.fields?.freeQuotaCount?.integerValue ?? 0);
                const quotaMonth = String(doc?.fields?.freeQuotaMonth?.stringValue || '');
                if (Number.isFinite(quotaCount) && quotaCount > 0 && quotaMonth) {
                  carriedFreeQuota = { count: quotaCount, resetMonth: quotaMonth };
                }

                if (ownerUid && ownerUid !== uid && regStatus !== 'deleted') {
                  this.cpfRegistryStore.set(cpfHash, ownerUid);
                  return { status: 'in_use' };
                }
                if (ownerUid === uid && regStatus !== 'deleted') {
                  this.cpfRegistryStore.set(cpfHash, uid);
                  return { status: 'ok', carriedFreeQuota };
                }

                // Re-vincular CPF cujo dono anterior excluiu a conta (mantendo o histórico de cota)
                const precond = doc?.updateTime
                  ? `&currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`
                  : '';
                const reclaimUrl = buildFirestoreDocumentUrl(
                  projectId,
                  `cpf_registry/${encodeURIComponent(cpfHash)}`,
                  `updateMask.fieldPaths=uid&updateMask.fieldPaths=status&updateMask.fieldPaths=cpfLast4&updateMask.fieldPaths=boundAt&updateMask.fieldPaths=deletedAt${precond}`
                );
                const reclaimRes = await fetchWithTimeout(
                  reclaimUrl,
                  {
                    method: 'PATCH',
                    headers: {
                      Authorization: `Bearer ${token}`,
                      'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                      fields: {
                        uid: { stringValue: uid },
                        status: { stringValue: 'active' },
                        cpfLast4: { stringValue: cpfLast4 },
                        boundAt: { timestampValue: nowIso },
                        deletedAt: { nullValue: null },
                      },
                    }),
                  },
                  6000
                );
                if (!reclaimRes.ok) {
                  return { status: 'in_use' };
                }
                this.cpfRegistryStore.set(cpfHash, uid);
                this.deletedCpfQuotaStore.delete(cpfHash);
                return { status: 'ok', carriedFreeQuota };
              }
              return { status: 'in_use' };
            }
            return { status: 'error' };
          }
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.reserveCpfRegistry', err);
        return { status: 'error' };
      }
    }

    this.cpfRegistryStore.set(cpfHash, uid);
    this.deletedCpfQuotaStore.delete(cpfHash);
    return { status: 'ok', carriedFreeQuota };
  }

  public async bindUserCpf(
    uid: string,
    rawCpf: string
  ): Promise<
    | { ok: true; userPlan: UserPlanRecord; carriedFreeQuota?: { count: number; resetMonth: string } }
    | {
        ok: false;
        statusCode: 400 | 409 | 503;
        error: 'INVALID_CPF' | 'CPF_ALREADY_BOUND' | 'CPF_ALREADY_IN_USE' | 'CPF_REGISTRY_UNAVAILABLE';
        message: string;
      }
  > {
    const digits = String(rawCpf || '').replace(/\D/g, '');
    if (!isValidCpfDigits(digits)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'INVALID_CPF',
        message: 'CPF inválido. Verifique os 11 dígitos informados.',
      };
    }

    const current = await this.getOrInitUserPlan(uid);
    if (current.hasCpfBound || current.cpfHash) {
      return {
        ok: false,
        statusCode: 409,
        error: 'CPF_ALREADY_BOUND',
        message: 'Esta conta já possui um CPF vinculado e ele não pode ser alterado.',
      };
    }

    const { cpfHash, cpfEncrypted, cpfLast4 } = prepareBoundCpfFields(digits);
    const reserved = await this.reserveCpfRegistry(uid, cpfHash, cpfLast4);
    if (reserved.status === 'in_use') {
      return {
        ok: false,
        statusCode: 409,
        error: 'CPF_ALREADY_IN_USE',
        message: 'Este CPF já está vinculado a outra conta. Entre com o e-mail/Google original.',
      };
    }
    if (reserved.status === 'error') {
      return {
        ok: false,
        statusCode: 503,
        error: 'CPF_REGISTRY_UNAVAILABLE',
        message: 'Não foi possível validar o CPF neste momento. Tente novamente em instantes.',
      };
    }

    const updated: UserPlanRecord = {
      ...current,
      hasCpfBound: true,
      cpfLast4,
      cpfHash,
      cpfEncrypted,
      updatedAt: new Date().toISOString(),
    };
    this.setUserStore(uid, updated);
    await this.persistFirestoreUser(updated);
    this.emitter.emit(`user:${uid}`, updated);
    return { ok: true, userPlan: updated, carriedFreeQuota: reserved.carriedFreeQuota };
  }

  public async bindUserCpfFieldsFromActivation(
    uid: string,
    activation: Pick<PaidActivationRecord, 'cpfHash' | 'cpfEncrypted' | 'cpfLast4'>
  ): Promise<UserPlanRecord | null> {
    if (!activation.cpfHash || !activation.cpfEncrypted || !activation.cpfLast4) {
      return null;
    }

    const current = await this.getOrInitUserPlan(uid);
    if (current.hasCpfBound || current.cpfHash) {
      return current;
    }

    const reserved = await this.reserveCpfRegistry(uid, activation.cpfHash, activation.cpfLast4);
    if (reserved.status !== 'ok') {
      return null;
    }

    const updated: UserPlanRecord = {
      ...current,
      hasCpfBound: true,
      cpfLast4: activation.cpfLast4,
      cpfHash: activation.cpfHash,
      cpfEncrypted: activation.cpfEncrypted,
      updatedAt: new Date().toISOString(),
    };
    this.setUserStore(uid, updated);
    await this.persistFirestoreUser(updated);
    this.emitter.emit(`user:${uid}`, updated);
    return updated;
  }

  public async revokePaidActivationByRef(referenceId: string, reason: string): Promise<PaidActivationRecord | null> {
    const cleanRef = String(referenceId || '').trim();
    if (!cleanRef) return null;

    const existing = await this.getPaidActivation({ ref: cleanRef });
    if (!existing) return null;

    if (existing.status === 'completed' && existing.completedUid) {
      await this.updateUserPlan(existing.completedUid, 'free', 'canceled');
    }

    const revoked: PaidActivationRecord = {
      ...existing,
      status: 'revoked',
    };
    const tokenHash = existing.tokenDocId || hashTokenSha256(existing.activationToken);
    this.setPaidActivationStore(tokenHash, revoked);

    const projectId = getFirestoreProjectId();
    if (projectId && tokenHash) {
      try {
        const client = await this.googleAuth.getClient();
        const token = (await client.getAccessToken())?.token;
        if (token) {
          const url = buildFirestoreDocumentUrl(
            projectId,
            `paid_activations/${encodeURIComponent(tokenHash)}`,
            'updateMask.fieldPaths=status&updateMask.fieldPaths=revokedReason&updateMask.fieldPaths=revokedAt'
          );
          await fetchWithTimeout(
            url,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                fields: {
                  status: { stringValue: 'revoked' },
                  revokedReason: { stringValue: String(reason || 'REVOKED').slice(0, 64) },
                  revokedAt: { timestampValue: new Date().toISOString() },
                },
              }),
            },
            6000
          );
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.revokePaidActivationByRef', err);
      }
    }

    return revoked;
  }

  public async deleteUserData(uid: string): Promise<void> {
    const existing = this.usersStore.get(uid) || (await this.getFirestoreUser(uid));
    const cpfHashToSoftRelease = existing?.cpfHash;
    this.usersStore.delete(uid);
    if (cpfHashToSoftRelease && this.cpfRegistryStore.get(cpfHashToSoftRelease) === uid) {
      this.cpfRegistryStore.delete(cpfHashToSoftRelease);
    }

    const now = new Date();
    const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const nowIso = now.toISOString();

    const projectId = getFirestoreProjectId();
    if (!projectId) return;
    try {
      const client = await this.googleAuth.getClient();
      const token = (await client.getAccessToken())?.token;
      if (!token) return;

      const docsBase = getFirestoreDocumentsBaseUrl(projectId);

      // 0. Capturar uso mensal antes de remover usage/{uid} e fazer soft-release de cpf_registry/{cpfHash}
      if (cpfHashToSoftRelease) {
        let carriedCount = 0;
        let carriedMonth = currentMonth;
        try {
          const usageRes = await fetchWithTimeout(
            `${docsBase}/usage/${encodeURIComponent(uid)}`,
            { headers: { Authorization: `Bearer ${token}` } },
            6000
          );
          if (usageRes.ok) {
            const usageDoc = (await usageRes.json()) as FirestoreDoc;
            const uMonth = String(usageDoc?.fields?.resetMonth?.stringValue || '');
            const uCount = Number(usageDoc?.fields?.count?.integerValue ?? 0);
            if (uMonth === currentMonth && Number.isFinite(uCount) && uCount > 0) {
              carriedCount = uCount;
              carriedMonth = uMonth;
            }
          }
        } catch (err: unknown) {
          logNonFatalError('PagBankBillingService.deleteUserData.readUsage', err);
        }

        if (carriedCount > 0) {
          this.deletedCpfQuotaStore.set(cpfHashToSoftRelease, {
            count: carriedCount,
            resetMonth: carriedMonth,
          });
        }

        const cpfRegUrl = buildFirestoreDocumentUrl(
          projectId,
          `cpf_registry/${encodeURIComponent(cpfHashToSoftRelease)}`,
          'updateMask.fieldPaths=uid&updateMask.fieldPaths=status&updateMask.fieldPaths=deletedAt&updateMask.fieldPaths=freeQuotaCount&updateMask.fieldPaths=freeQuotaMonth'
        );
        await fetchWithTimeout(
          cpfRegUrl,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              fields: {
                uid: { nullValue: null },
                status: { stringValue: 'deleted' },
                deletedAt: { timestampValue: nowIso },
                freeQuotaCount: { integerValue: String(carriedCount) },
                freeQuotaMonth: { stringValue: carriedMonth },
              },
            }),
          },
          6000
        ).catch((err: unknown) => logNonFatalError('PagBankBillingService.deleteUserData.cpfRegistrySoftRelease', err));
      }

      // 1. Remover subcoleções users/{uid}/workspaces e users/{uid}/sensitive_clients (individual e empresa)
      for (const subcol of ['workspaces', 'sensitive_clients']) {
        const subcolUrl = `${docsBase}/users/${encodeURIComponent(uid)}/${subcol}`;
        const deleteTargets = new Set<string>([
          `${subcolUrl}/individual`,
          `${subcolUrl}/empresa`,
        ]);
        try {
          const listRes = await fetchWithTimeout(
            subcolUrl,
            { headers: { Authorization: `Bearer ${token}` } },
            6000
          );
          if (listRes.ok) {
            const listed = (await listRes.json()) as { documents?: Array<{ name?: string }> };
            for (const docItem of listed.documents || []) {
              if (docItem?.name) {
                deleteTargets.add(`https://firestore.googleapis.com/v1/${docItem.name}`);
              }
            }
          }
        } catch (err: unknown) {
          logNonFatalError(`PagBankBillingService.deleteUserData.list_${subcol}`, err);
        }
        for (const targetUrl of deleteTargets) {
          await fetchWithTimeout(
            targetUrl,
            { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
            6000
          ).catch((err: unknown) => logNonFatalError(`PagBankBillingService.deleteUserData.${subcol}Doc`, err));
        }
      }

      // 1.5. Remover subcoleção companies/{uid}/members/*, documento companies/{uid} e users/{uid}/secrets/byok
      try {
        const membersUrl = `${docsBase}/companies/${encodeURIComponent(uid)}/members`;
        const membersRes = await fetchWithTimeout(
          membersUrl,
          { headers: { Authorization: `Bearer ${token}` } },
          6000
        );
        if (membersRes.ok) {
          const listed = (await membersRes.json()) as { documents?: Array<{ name?: string }> };
          for (const docItem of listed.documents || []) {
            if (docItem?.name) {
              await fetchWithTimeout(
                `https://firestore.googleapis.com/v1/${docItem.name}`,
                { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
                6000
              ).catch((err: unknown) => logNonFatalError('PagBankBillingService.deleteUserData.companyMember', err));
            }
          }
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.deleteUserData.listCompanyMembers', err);
      }

      await fetchWithTimeout(
        `${docsBase}/companies/${encodeURIComponent(uid)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
        6000
      ).catch((err: unknown) => logNonFatalError('PagBankBillingService.deleteUserData.companyDoc', err));

      await fetchWithTimeout(
        `${docsBase}/users/${encodeURIComponent(uid)}/secrets/byok`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
        6000
      ).catch((err: unknown) => logNonFatalError('PagBankBillingService.deleteUserData.byokSecret', err));

      // 2. Remover documentos raiz do usuário em users, user_plans, usage e workspaces
      for (const collection of ['users', 'user_plans', 'usage', 'workspaces']) {
        const url = `${docsBase}/${collection}/${encodeURIComponent(uid)}`;
        await fetchWithTimeout(
          url,
          { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
          6000
        ).catch((err: unknown) => logNonFatalError(`PagBankBillingService.deleteUserData.${collection}`, err));
      }

      // 3. Remover conta no Firebase Authentication via Identity Toolkit Admin REST API
      const deleteAccountUrl = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
        projectId
      )}/accounts:delete`;
      await fetchWithTimeout(
        deleteAccountUrl,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ localId: uid }),
        },
        8000
      ).catch((err: unknown) => logNonFatalError('PagBankBillingService.deleteUserData.authDelete', err));
    } catch (err: unknown) {
      logNonFatalError('PagBankBillingService.deleteUserData', err);
    }
  }
}
