import crypto from 'crypto';
import { hashTokenSha256 } from './crypto-utils';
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
  status: 'pending_signup' | 'completed';
  paidAt: string;
  completedUid?: string;
  completedAt?: string;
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
    billingCycle: 'MONTHLY' | 'ONE_TIME';
  }
> = {
  essential_monthly: {
    id: 'essential_monthly',
    name: 'opensketch Plano Essencial (Mensal)',
    description: 'Desbloqueia 100% do ambiente Meu Trabalho incluindo Prospecção B2B e Biblioteca & Playbooks.',
    amountCents: 3999,
    billingCycle: 'MONTHLY',
  },
  pro_lifetime: {
    id: 'pro_lifetime',
    name: 'opensketch Plano Completo Vitalício',
    description: 'Desbloqueia Meu Trabalho + Minha Empresa + Centro de Inteligência Financeira & Margem + atualizações.',
    amountCents: 11999,
    billingCycle: 'ONE_TIME',
  },
};

export class PagBankBillingService {
  private readonly usersStore = new Map<string, UserPlanRecord>();
  private readonly paidActivationsStore = new Map<string, PaidActivationRecord>();
  private readonly emitter = new EventEmitter();
  private readonly googleAuth = createFirestoreGoogleAuth();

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

      const url = buildFirestoreDocumentUrl(
        projectId,
        `users/${encodeURIComponent(record.uid)}`,
        'updateMask.fieldPaths=plan&updateMask.fieldPaths=planStatus&updateMask.fieldPaths=subscriptionStatus&updateMask.fieldPaths=role&updateMask.fieldPaths=isOwner&updateMask.fieldPaths=lifetimeAccess&updateMask.fieldPaths=unlimitedQuota&updateMask.fieldPaths=email&updateMask.fieldPaths=name&updateMask.fieldPaths=planStartedAt&updateMask.fieldPaths=planExpiresAt&updateMask.fieldPaths=nextBillingDate&updateMask.fieldPaths=updatedAt'
      );

      const toNullableTimestampField = (iso?: string | null) =>
        iso ? { timestampValue: iso } : { nullValue: null };

      await fetchWithTimeout(url, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fields: {
            plan: { stringValue: record.plan },
            planStatus: { stringValue: record.planStatus },
            subscriptionStatus: { stringValue: record.planStatus },
            role: { stringValue: record.role },
            isOwner: { booleanValue: record.isOwner },
            lifetimeAccess: { booleanValue: record.lifetimeAccess },
            unlimitedQuota: { booleanValue: record.unlimitedQuota },
            email: { stringValue: record.email || '' },
            name: { stringValue: record.name || '' },
            planStartedAt: toNullableTimestampField(record.planStartedAt),
            planExpiresAt: toNullableTimestampField(record.planExpiresAt),
            nextBillingDate: toNullableTimestampField(record.nextBillingDate),
            updatedAt: { timestampValue: record.updatedAt },
          },
        }),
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
      this.usersStore.set(uid, ownerRecord);
      await this.persistFirestoreUser(ownerRecord);
      return ownerRecord;
    }

    const fromFirestore = await this.getFirestoreUser(uid);
    const existing = fromFirestore || this.usersStore.get(uid) || null;
    if (existing && existing.plan !== 'free') {
      this.usersStore.set(uid, existing);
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
          planStartedAt: nowIso,
          planExpiresAt: isEssentialMonthly ? thirtyDaysAheadIso : null,
          nextBillingDate: isEssentialMonthly ? thirtyDaysAheadIso : null,
          updatedAt: nowIso,
        };
        this.usersStore.set(uid, activatedRecord);
        await this.persistFirestoreUser(activatedRecord);
        this.emitter.emit(`user:${uid}`, activatedRecord);
        await this.completePaidActivation(pendingAct.tokenDocId || pendingAct.activationToken, uid).catch(
          (err: unknown) => logNonFatalError('PagBankBillingService.getOrInitUserPlan.completePaidActivation', err)
        );
        return activatedRecord;
      }
    }

    if (existing) {
      this.usersStore.set(uid, existing);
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
    this.usersStore.set(uid, initial);
    await this.persistFirestoreUser(initial);
    return initial;
  }

  public async updateUserPlan(uid: string, plan: SubscriptionPlan, planStatus: UserPlanRecord['planStatus'] = 'active'): Promise<UserPlanRecord> {
    const current = await this.getOrInitUserPlan(uid);
    const effectivePlan: SubscriptionPlan = current.isOwner ? 'pro_lifetime' : plan;
    const now = new Date();
    const nowIso = now.toISOString();

    let planStartedAt = current.planStartedAt ?? null;
    let planExpiresAt = current.planExpiresAt ?? null;
    let nextBillingDate = current.nextBillingDate ?? null;

    if (planStatus === 'active') {
      if (effectivePlan === 'essential_monthly') {
        const thirtyDaysAheadIso = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
        planStartedAt = nowIso;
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
    this.usersStore.set(uid, updated);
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
    const paymentMethod = params.paymentMethod === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX';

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
    const notificationUrl = webhookUrlEnv.startsWith('https://')
      ? webhookUrlEnv
      : `${publicHttpsBase}/api/webhooks/pagbank`;

    const rawName = String(params.customerName || '').trim();
    const safeCustomerName = (rawName.length >= 2 ? rawName : 'Cliente opensketch').slice(0, 120);
    const rawEmail = String(params.customerEmail || '').trim().toLowerCase();
    const safeCustomerEmail = (rawEmail.includes('@') ? rawEmail : 'pagamentos@opensketch.app').slice(0, 120);
    const rawTaxDigits = String(params.customerTaxId || '').replace(/\D/g, '');
    const safeTaxId = rawTaxDigits.length === 11 || rawTaxDigits.length === 14 ? rawTaxDigits : '12345678909';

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
        amountCents: planSpec.amountCents,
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
              unit_amount: planSpec.amountCents,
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
                value: planSpec.amountCents,
                currency: 'BRL',
              },
              payment_method: {
                type: 'CREDIT_CARD',
                installments: Math.max(1, Math.min(12, Number(params.installments) || 1)),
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
                value: planSpec.amountCents,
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

            return {
              mode: 'pagbank_card' as const,
              checkoutId: data?.id || checkoutId,
              orderId: data?.id || checkoutId,
              chargeId: charge?.id || null,
              chargeStatus: chargeStatusRaw,
              activated,
              ...(activationToken ? { activationToken } : {}),
              ...(updatedUserPlan ? { userPlan: updatedUserPlan } : {}),
              referenceId,
              plan: planSpec.id,
              amountCents: planSpec.amountCents,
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

          return {
            mode: 'pagbank_pix' as const,
            checkoutId: data?.id || checkoutId,
            orderId: data?.id || checkoutId,
            chargeId: firstCharge?.id || null,
            referenceId,
            plan: planSpec.id,
            amountCents: planSpec.amountCents,
            checkoutUrl: null,
            pixCopyPaste,
            pixQrCodeUrl: qrPngLink || qrBase64Link || qrGenericLink || null,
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
            amountCents: planSpec.amountCents,
            checkoutUrl: null,
            message: hasTaxIdError
              ? 'CPF ou CNPJ inválido para o PagBank. Verifique os dígitos informados e tente novamente.'
              : `PagBank API retornou ${res.status}. Verifique os dados do pedido ou tente novamente.`,
          };
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.createCheckout', err);
      }
    }

    return {
      mode: 'pagbank_pending_token' as const,
      checkoutId,
      referenceId,
      plan: planSpec.id,
      amountCents: planSpec.amountCents,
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
  }): Promise<PaidActivationRecord & { alreadyExisted?: boolean }> {
    const existing = await this.getPaidActivation({ ref: params.referenceId });
    if (existing) {
      return { ...existing, alreadyExisted: true };
    }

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
    };
    this.paidActivationsStore.set(tokenHash, record);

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
          await fetchWithTimeout(url, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fields: {
                activationTokenHash: { stringValue: tokenHash },
                referenceId: { stringValue: record.referenceId },
                email: { stringValue: record.email },
                name: { stringValue: record.name },
                plan: { stringValue: record.plan },
                status: { stringValue: record.status },
                paidAt: { timestampValue: record.paidAt },
              },
            }),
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
    const rawStatus = f?.status?.stringValue === 'completed' ? 'completed' : 'pending_signup';
    return {
      activationToken: String(tokenOrHash),
      tokenDocId: String(tokenOrHash),
      referenceId: String(f?.referenceId?.stringValue || ''),
      email: String(f?.email?.stringValue || ''),
      name: String(f?.name?.stringValue || ''),
      plan: rawPlan,
      status: rawStatus,
      paidAt: String(f?.paidAt?.timestampValue || f?.paidAt?.stringValue || ''),
      completedUid: f?.completedUid?.stringValue || undefined,
      completedAt: f?.completedAt?.timestampValue || f?.completedAt?.stringValue || undefined,
    };
  }

  private async findPendingPaidActivationByEmail(normalizedEmail: string): Promise<PaidActivationRecord | null> {
    if (!normalizedEmail) return null;

    for (const act of this.paidActivationsStore.values()) {
      if (act.email === normalizedEmail && act.status === 'pending_signup') {
        return act;
      }
    }

    const projectId = getFirestoreProjectId();
    if (!projectId) return null;

    try {
      const client = await this.googleAuth.getClient();
      const authToken = (await client.getAccessToken())?.token;
      if (!authToken) return null;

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
            if (cacheKey) this.paidActivationsStore.set(cacheKey, parsed);
            if (parsed.status === 'pending_signup') {
              return parsed;
            }
          }
        }
      }
    } catch (err: unknown) {
      logNonFatalError('PagBankBillingService.findPendingPaidActivationByEmail', err);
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

    const projectId = getFirestoreProjectId();
    if (!projectId) return null;

    try {
      const client = await this.googleAuth.getClient();
      const authToken = (await client.getAccessToken())?.token;
      if (!authToken) return null;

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
            const hydrated = { ...parsed, activationToken: cleanToken, tokenDocId: docId };
            this.paidActivationsStore.set(docId, hydrated);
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
            this.paidActivationsStore.set(parsed.activationToken, parsed);
            return parsed;
          }
        }
      }
    } catch (err: unknown) {
      logNonFatalError('PagBankBillingService.getPaidActivation', err);
    }

    return null;
  }

  public async completePaidActivation(activationToken: string, completedUid: string): Promise<PaidActivationRecord | null> {
    const existing = await this.getPaidActivation({ token: activationToken });
    if (!existing) return null;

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
    this.paidActivationsStore.set(tokenHash, updated);

    const projectId = getFirestoreProjectId();
    if (projectId) {
      try {
        const client = await this.googleAuth.getClient();
        const token = (await client.getAccessToken())?.token;
        if (token) {
          const url = buildFirestoreDocumentUrl(
            projectId,
            `paid_activations/${encodeURIComponent(tokenHash)}`,
            'updateMask.fieldPaths=status&updateMask.fieldPaths=completedUid&updateMask.fieldPaths=completedAt'
          );
          await fetchWithTimeout(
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
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.completePaidActivation', err);
      }
    }

    return updated;
  }

  public async deleteUserData(uid: string): Promise<void> {
    this.usersStore.delete(uid);
    const projectId = getFirestoreProjectId();
    if (!projectId) return;
    try {
      const client = await this.googleAuth.getClient();
      const token = (await client.getAccessToken())?.token;
      if (!token) return;

      const docsBase = getFirestoreDocumentsBaseUrl(projectId);

      // 1. Remover subcoleção users/{uid}/workspaces (incluindo individual e empresa)
      const wsCollectionUrl = `${docsBase}/users/${encodeURIComponent(uid)}/workspaces`;
      const wsDeleteTargets = new Set<string>([
        `${wsCollectionUrl}/individual`,
        `${wsCollectionUrl}/empresa`,
      ]);
      try {
        const listRes = await fetchWithTimeout(
          wsCollectionUrl,
          { headers: { Authorization: `Bearer ${token}` } },
          6000
        );
        if (listRes.ok) {
          const listed = (await listRes.json()) as { documents?: Array<{ name?: string }> };
          for (const docItem of listed.documents || []) {
            if (docItem?.name) {
              wsDeleteTargets.add(`https://firestore.googleapis.com/v1/${docItem.name}`);
            }
          }
        }
      } catch (err: unknown) {
        logNonFatalError('PagBankBillingService.deleteUserData.listWorkspaces', err);
      }
      for (const targetUrl of wsDeleteTargets) {
        await fetchWithTimeout(
          targetUrl,
          { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
          6000
        ).catch((err: unknown) => logNonFatalError('PagBankBillingService.deleteUserData.workspaceDoc', err));
      }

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
