import Redis from 'ioredis';
import { createFirestoreGoogleAuth } from './google-auth-helper';
import { fetchWithTimeout } from './fetch-with-timeout';
import {
  buildFirestoreDocumentUrl,
  getFirestoreProjectId,
} from './firestore-rest-client';
import { logNonFatalError } from './safe-log';

type RedisQuotaClient = Partial<Pick<Redis, 'get' | 'set' | 'incr' | 'decr' | 'expire' | 'del'>>;

interface FirestoreUsageDoc {
  updateTime?: string;
  fields?: {
    count?: { integerValue?: string | number };
    resetMonth?: { stringValue?: string };
  };
}

export type PlanTier = 'free' | 'essential_monthly' | 'pro_lifetime';

export const MAX_AI_INPUT_CHARS = 1500;
export const MAX_AI_OUTPUT_TOKENS = 700;
export const AI_RATE_LIMIT_PER_MINUTE = 10;
export const AI_RATE_LIMIT_PER_DAY = 30;

export const PLAN_MONTHLY_QUOTA: Record<PlanTier, number> = {
  free: 30,
  essential_monthly: 100,
  pro_lifetime: 150,
};

export const PLAN_DAILY_EXTRACT_QUOTA: Record<PlanTier, number> = {
  free: 3,
  essential_monthly: 10,
  pro_lifetime: 15,
};

function resolvePositiveEnvInt(envVarName: string, fallback: number): number {
  const raw = process.env[envVarName];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const DEFAULT_ADS_IMAGE_DAILY_LIMIT = resolvePositiveEnvInt('ADS_IMAGE_DAILY_LIMIT', 10);
export const DEFAULT_ADS_VIDEO_DAILY_LIMIT = resolvePositiveEnvInt('ADS_VIDEO_DAILY_LIMIT', 4);

export const PLAN_DAILY_AD_IMAGE_QUOTA: Record<PlanTier, number> = {
  free: 0,
  essential_monthly: DEFAULT_ADS_IMAGE_DAILY_LIMIT,
  pro_lifetime: DEFAULT_ADS_IMAGE_DAILY_LIMIT,
};

export const PLAN_DAILY_AD_VIDEO_QUOTA: Record<PlanTier, number> = {
  free: 0,
  essential_monthly: DEFAULT_ADS_VIDEO_DAILY_LIMIT,
  pro_lifetime: DEFAULT_ADS_VIDEO_DAILY_LIMIT,
};

export interface AiQuotaSnapshot {
  uid: string;
  plan: PlanTier;
  used: number;
  limit: number;
  remaining: number;
  resetMonth: string;
  byokActive: boolean;
}

export function normalizePlanTier(raw?: string | null): PlanTier {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'pro_lifetime' || val === 'vitalicio') {
    return 'pro_lifetime';
  }
  if (val === 'essential_monthly' || val === 'essencial') {
    return 'essential_monthly';
  }
  return 'free';
}

export function getCurrentMonthKey(now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function getCurrentDayKey(now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Valida formato básico de chave API do Google Gemini fornecida pelo próprio usuário (BYOK).
 */
export function extractValidByokKey(rawHeader?: string | string[] | null): string | null {
  const raw = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^AIza[0-9A-Za-z_-]{20,80}$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Controlador atômico de franquia mensal de IA (`usage/{uid}`) com suporte a Firestore REST API
 * e espelhamento/fallback em Redis e memória local.
 */
export class AiQuotaGuard {
  private readonly memoryUsage = new Map<string, { count: number; resetMonth: string; plan: PlanTier }>();
  private readonly memoryExtractUsage = new Map<string, { count: number; dayKey: string }>();
  private readonly memoryAdImageUsage = new Map<string, { count: number; dayKey: string }>();
  private readonly memoryAdVideoUsage = new Map<string, { count: number; dayKey: string }>();
  private readonly MAX_MEMORY_USAGE_KEYS = 5000;
  private readonly googleAuth = createFirestoreGoogleAuth();

  constructor(private readonly redis: Redis) {}

  private isRedisReady(): boolean {
    const status = (this.redis as unknown as { status?: string }).status;
    return status === undefined || status === 'ready';
  }

  private setBoundedMemoryUsage(uid: string, entry: { count: number; resetMonth: string; plan: PlanTier }): void {
    if (this.memoryUsage.size >= this.MAX_MEMORY_USAGE_KEYS && !this.memoryUsage.has(uid)) {
      const oldestKey = this.memoryUsage.keys().next().value;
      if (oldestKey !== undefined) {
        this.memoryUsage.delete(oldestKey);
      }
    }
    this.memoryUsage.set(uid, entry);
  }

  private async getFirestoreUsage(
    uid: string
  ): Promise<{ count: number; resetMonth: string; exists: boolean; updateTime?: string } | null> {
    const projectId = getFirestoreProjectId();
    if (!projectId) return null;

    try {
      const client = await this.googleAuth.getClient();
      const tokenResponse = await client.getAccessToken();
      const accessToken = tokenResponse?.token;
      if (!accessToken) return null;

      const url = buildFirestoreDocumentUrl(projectId, `usage/${encodeURIComponent(uid)}`);

      const res = await fetchWithTimeout(
        url,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        6000
      );

      if (res.status === 404) {
        return { count: 0, resetMonth: getCurrentMonthKey(), exists: false };
      }
      if (!res.ok) return null;

      const doc = (await res.json()) as FirestoreUsageDoc;
      const fields = doc?.fields || {};
      const count = Number(fields?.count?.integerValue ?? 0);
      const resetMonth = String(fields?.resetMonth?.stringValue || getCurrentMonthKey());
      return {
        count: Number.isFinite(count) ? count : 0,
        resetMonth,
        exists: true,
        updateTime: doc?.updateTime,
      };
    } catch (err: unknown) {
      logNonFatalError('AiQuotaGuard.getFirestoreUsage', err);
      return null;
    }
  }

  private async persistFirestoreUsage(
    uid: string,
    count: number,
    resetMonth: string,
    plan: PlanTier,
    precondition?: { exists: boolean; updateTime?: string }
  ): Promise<'ok' | 'conflict' | 'error'> {
    const projectId = getFirestoreProjectId();
    if (!projectId) return 'ok';

    try {
      const client = await this.googleAuth.getClient();
      const tokenResponse = await client.getAccessToken();
      const accessToken = tokenResponse?.token;
      if (!accessToken) return 'error';

      const baseMask =
        'updateMask.fieldPaths=count&updateMask.fieldPaths=resetMonth&updateMask.fieldPaths=plan&updateMask.fieldPaths=updatedAt';
      const precondQuery = precondition
        ? precondition.exists
          ? precondition.updateTime
            ? `&currentDocument.updateTime=${encodeURIComponent(precondition.updateTime)}`
            : '&currentDocument.exists=true'
          : '&currentDocument.exists=false'
        : '';

      const url = buildFirestoreDocumentUrl(
        projectId,
        `usage/${encodeURIComponent(uid)}`,
        `${baseMask}${precondQuery}`
      );

      const res = await fetchWithTimeout(
        url,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fields: {
              count: { integerValue: String(count) },
              resetMonth: { stringValue: resetMonth },
              plan: { stringValue: plan },
              updatedAt: { timestampValue: new Date().toISOString() },
            },
          }),
        },
        6000
      );
      if (res.status === 409 || res.status === 412 || res.status === 400) {
        return 'conflict';
      }
      return res.ok ? 'ok' : 'error';
    } catch (err: unknown) {
      logNonFatalError('AiQuotaGuard.persistFirestoreUsage', err);
      return 'error';
    }
  }

  public async carryOverMonthlyQuota(uid: string, carriedCount: number, resetMonth: string): Promise<void> {
    const currentMonth = getCurrentMonthKey();
    const safeCount = Math.max(0, Math.floor(Number(carriedCount) || 0));
    if (safeCount <= 0 || resetMonth !== currentMonth) {
      return;
    }

    const mem = this.memoryUsage.get(uid);
    const memCount = mem && mem.resetMonth === currentMonth ? mem.count : 0;
    let nextCount = Math.max(memCount, safeCount);

    const redisKey = `ai_usage:${uid}:${currentMonth}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;
    const ttlSeconds = 35 * 24 * 60 * 60;
    if (this.isRedisReady() && typeof redisClient.get === 'function' && typeof redisClient.set === 'function') {
      try {
        const existingRedisRaw = await redisClient.get(redisKey);
        const existingRedisCount = existingRedisRaw !== null ? Math.max(0, Number(existingRedisRaw) || 0) : 0;
        nextCount = Math.max(nextCount, existingRedisCount);
        await redisClient.set(redisKey, String(nextCount), 'EX', ttlSeconds);
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.carryOverMonthlyQuota.redis', err);
      }
    }

    this.setBoundedMemoryUsage(uid, { count: nextCount, resetMonth: currentMonth, plan: 'free' });
    await this.persistFirestoreUsage(uid, nextCount, currentMonth, 'free').catch((err: unknown) =>
      logNonFatalError('AiQuotaGuard.carryOverMonthlyQuota.firestore', err)
    );
  }

  public async getQuotaSnapshot(uid: string, plan: PlanTier, byokActive = false): Promise<AiQuotaSnapshot> {
    const currentMonth = getCurrentMonthKey();
    const limit = PLAN_MONTHLY_QUOTA[plan];

    // 1. Tenta Firestore primeiro quando configurado
    const firestoreDoc = await this.getFirestoreUsage(uid);
    if (firestoreDoc) {
      const used = firestoreDoc.resetMonth === currentMonth ? firestoreDoc.count : 0;
      return {
        uid,
        plan,
        used,
        limit,
        remaining: Math.max(0, limit - used),
        resetMonth: currentMonth,
        byokActive,
      };
    }

    // 2. Fallback Redis
    const redisKey = `ai_usage:${uid}:${currentMonth}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;
    if (this.isRedisReady() && typeof redisClient.get === 'function') {
      try {
        const raw = await redisClient.get(redisKey);
        if (raw !== null) {
          const used = Math.max(0, Number(raw) || 0);
          return {
            uid,
            plan,
            used,
            limit,
            remaining: Math.max(0, limit - used),
            resetMonth: currentMonth,
            byokActive,
          };
        }
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.getQuotaSnapshot.redis', err);
      }
    }

    // 3. Fallback em memória
    const mem = this.memoryUsage.get(uid);
    const used = mem && mem.resetMonth === currentMonth ? mem.count : 0;
    return {
      uid,
      plan,
      used,
      limit,
      remaining: Math.max(0, limit - used),
      resetMonth: currentMonth,
      byokActive,
    };
  }

  /**
   * Verifica e incrementa atomicamente a cota mensal ANTES de chamar o Gemini.
   * Quando `byokActive` é true, não consome a cota do servidor.
   */
  public async consumeMonthlyQuota(
    uid: string,
    plan: PlanTier,
    byokActive = false
  ): Promise<{ allowed: boolean; snapshot: AiQuotaSnapshot }> {
    const currentMonth = getCurrentMonthKey();
    const limit = PLAN_MONTHLY_QUOTA[plan];

    if (byokActive) {
      const snapshot = await this.getQuotaSnapshot(uid, plan, true);
      return { allowed: true, snapshot };
    }

    const redisKey = `ai_usage:${uid}:${currentMonth}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;
    const ttlSeconds = 35 * 24 * 60 * 60;

    // 1. Caminho atômico autoritativo via Redis INCR (quando pronto)
    if (this.isRedisReady() && typeof redisClient.incr === 'function') {
      try {
        if (typeof redisClient.get === 'function' && typeof redisClient.set === 'function') {
          const existingRedis = await redisClient.get(redisKey);
          if (existingRedis === null) {
            const firestoreDoc = await this.getFirestoreUsage(uid);
            const seedCount =
              firestoreDoc && firestoreDoc.resetMonth === currentMonth
                ? Math.max(0, firestoreDoc.count)
                : 0;
            if (seedCount > 0) {
              await redisClient.set(redisKey, String(seedCount), 'EX', ttlSeconds, 'NX');
            }
          }
        }

        const incremented = Number(await redisClient.incr(redisKey));
        if (incremented === 1 && typeof redisClient.expire === 'function') {
          await redisClient.expire(redisKey, ttlSeconds);
        }

        if (incremented > limit) {
          if (typeof redisClient.decr === 'function') {
            await redisClient.decr(redisKey);
          }
          return {
            allowed: false,
            snapshot: {
              uid,
              plan,
              used: limit,
              limit,
              remaining: 0,
              resetMonth: currentMonth,
              byokActive: false,
            },
          };
        }

        this.setBoundedMemoryUsage(uid, { count: incremented, resetMonth: currentMonth, plan });
        void this.persistFirestoreUsage(uid, incremented, currentMonth, plan);

        return {
          allowed: true,
          snapshot: {
            uid,
            plan,
            used: incremented,
            limit,
            remaining: Math.max(0, limit - incremented),
            resetMonth: currentMonth,
            byokActive: false,
          },
        };
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.consumeMonthlyQuota.redis', err);
      }
    }

    // 2. Caminho atômico via Firestore REST com precondição otimista (updateTime / exists=false)
    if (getFirestoreProjectId()) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const firestoreDoc = await this.getFirestoreUsage(uid);
        if (!firestoreDoc) break;

        const used = firestoreDoc.resetMonth === currentMonth ? Math.max(0, firestoreDoc.count) : 0;
        if (used >= limit) {
          return {
            allowed: false,
            snapshot: {
              uid,
              plan,
              used,
              limit,
              remaining: 0,
              resetMonth: currentMonth,
              byokActive: false,
            },
          };
        }

        const nextCount = used + 1;
        const persistStatus = await this.persistFirestoreUsage(uid, nextCount, currentMonth, plan, {
          exists: firestoreDoc.exists,
          updateTime: firestoreDoc.updateTime,
        });

        if (persistStatus === 'ok') {
          this.setBoundedMemoryUsage(uid, { count: nextCount, resetMonth: currentMonth, plan });
          return {
            allowed: true,
            snapshot: {
              uid,
              plan,
              used: nextCount,
              limit,
              remaining: Math.max(0, limit - nextCount),
              resetMonth: currentMonth,
              byokActive: false,
            },
          };
        }

        if (persistStatus !== 'conflict') break;
      }
    }

    // 3. Fallback atômico em memória (sem awaits entre leitura e escrita)
    const mem = this.memoryUsage.get(uid);
    const memUsed = mem && mem.resetMonth === currentMonth ? Math.max(0, mem.count) : 0;
    if (memUsed >= limit) {
      return {
        allowed: false,
        snapshot: {
          uid,
          plan,
          used: memUsed,
          limit,
          remaining: 0,
          resetMonth: currentMonth,
          byokActive: false,
        },
      };
    }

    const nextCount = memUsed + 1;
    this.setBoundedMemoryUsage(uid, { count: nextCount, resetMonth: currentMonth, plan });
    return {
      allowed: true,
      snapshot: {
        uid,
        plan,
        used: nextCount,
        limit,
        remaining: Math.max(0, limit - nextCount),
        resetMonth: currentMonth,
        byokActive: false,
      },
    };
  }

  public async consumeDailyExtractQuota(
    uid: string,
    plan: PlanTier,
    isOwner = false
  ): Promise<{ allowed: boolean; used: number; limit: number; dayKey: string }> {
    const dayKey = getCurrentDayKey();
    if (isOwner) {
      return { allowed: true, used: 0, limit: 999999, dayKey };
    }

    const limit = PLAN_DAILY_EXTRACT_QUOTA[plan];
    const redisKey = `extract_usage:${uid}:${dayKey}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;
    const ttlSeconds = 48 * 60 * 60;

    if (this.isRedisReady() && typeof redisClient.incr === 'function') {
      try {
        const incremented = Number(await redisClient.incr(redisKey));
        if (incremented === 1 && typeof redisClient.expire === 'function') {
          await redisClient.expire(redisKey, ttlSeconds);
        }
        if (incremented > limit) {
          if (typeof redisClient.decr === 'function') {
            await redisClient.decr(redisKey);
          }
          return { allowed: false, used: limit, limit, dayKey };
        }
        this.memoryExtractUsage.set(uid, { count: incremented, dayKey });
        return { allowed: true, used: incremented, limit, dayKey };
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.consumeDailyExtractQuota.redis', err);
      }
    }

    const projectId = getFirestoreProjectId();
    if (projectId) {
      const docId = `${uid}_${dayKey}`;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const client = await this.googleAuth.getClient();
          const accessToken = (await client.getAccessToken())?.token;
          if (!accessToken) break;

          const getUrl = buildFirestoreDocumentUrl(projectId, `extract_usage/${encodeURIComponent(docId)}`);
          const getRes = await fetchWithTimeout(
            getUrl,
            { headers: { Authorization: `Bearer ${accessToken}` } },
            5000
          );

          let exists = false;
          let updateTime: string | undefined;
          let used = 0;
          if (getRes.ok) {
            exists = true;
            const doc = (await getRes.json()) as FirestoreUsageDoc;
            updateTime = doc?.updateTime;
            used = Math.max(0, Number(doc?.fields?.count?.integerValue ?? 0) || 0);
          } else if (getRes.status !== 404) {
            break;
          }

          if (used >= limit) {
            return { allowed: false, used, limit, dayKey };
          }

          const nextCount = used + 1;
          const precond = exists
            ? updateTime
              ? `&currentDocument.updateTime=${encodeURIComponent(updateTime)}`
              : '&currentDocument.exists=true'
            : '&currentDocument.exists=false';
          const patchUrl = buildFirestoreDocumentUrl(
            projectId,
            `extract_usage/${encodeURIComponent(docId)}`,
            `updateMask.fieldPaths=count&updateMask.fieldPaths=dayKey&updateMask.fieldPaths=plan&updateMask.fieldPaths=updatedAt${precond}`
          );
          const patchRes = await fetchWithTimeout(
            patchUrl,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                fields: {
                  count: { integerValue: String(nextCount) },
                  dayKey: { stringValue: dayKey },
                  plan: { stringValue: plan },
                  updatedAt: { timestampValue: new Date().toISOString() },
                },
              }),
            },
            5000
          );
          if (patchRes.ok) {
            this.memoryExtractUsage.set(uid, { count: nextCount, dayKey });
            return { allowed: true, used: nextCount, limit, dayKey };
          }
          if (patchRes.status !== 409 && patchRes.status !== 412 && patchRes.status !== 400) {
            break;
          }
        } catch (err: unknown) {
          logNonFatalError('AiQuotaGuard.consumeDailyExtractQuota.firestore', err);
          break;
        }
      }
    }

    const mem = this.memoryExtractUsage.get(uid);
    const memUsed = mem && mem.dayKey === dayKey ? Math.max(0, mem.count) : 0;
    if (memUsed >= limit) {
      return { allowed: false, used: memUsed, limit, dayKey };
    }
    const nextCount = memUsed + 1;
    if (this.memoryExtractUsage.size >= this.MAX_MEMORY_USAGE_KEYS && !this.memoryExtractUsage.has(uid)) {
      const oldest = this.memoryExtractUsage.keys().next().value;
      if (oldest !== undefined) this.memoryExtractUsage.delete(oldest);
    }
    this.memoryExtractUsage.set(uid, { count: nextCount, dayKey });
    return { allowed: true, used: nextCount, limit, dayKey };
  }

  public async refundDailyExtractQuota(uid: string, isOwner = false): Promise<void> {
    if (isOwner) return;
    const dayKey = getCurrentDayKey();
    const redisKey = `extract_usage:${uid}:${dayKey}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;

    if (this.isRedisReady() && typeof redisClient.decr === 'function') {
      try {
        const decremented = Number(await redisClient.decr(redisKey));
        if (decremented < 0 && typeof redisClient.incr === 'function') {
          await redisClient.incr(redisKey).catch(() => undefined);
        }
        return;
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.refundDailyExtractQuota.redis', err);
      }
    }

    const projectId = getFirestoreProjectId();
    if (projectId) {
      const docId = `${uid}_${dayKey}`;
      try {
        const client = await this.googleAuth.getClient();
        const accessToken = (await client.getAccessToken())?.token;
        if (accessToken) {
          const docUrl = buildFirestoreDocumentUrl(projectId, `extract_usage/${encodeURIComponent(docId)}`);
          const getRes = await fetchWithTimeout(
            docUrl,
            { headers: { Authorization: `Bearer ${accessToken}` } },
            5000
          );
          if (getRes.ok) {
            const doc = (await getRes.json()) as {
              updateTime?: string;
              fields?: { count?: { integerValue?: string | number } };
            };
            const currentCount = Math.max(0, Number(doc?.fields?.count?.integerValue ?? 0) || 0);
            if (currentCount > 0) {
              const precond = doc.updateTime
                ? `?currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`
                : '';
              await fetchWithTimeout(
                `${docUrl}${precond}`,
                {
                  method: 'PATCH',
                  headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify({
                    fields: {
                      uid: { stringValue: uid },
                      dayKey: { stringValue: dayKey },
                      count: { integerValue: String(currentCount - 1) },
                      updatedAt: { timestampValue: new Date().toISOString() },
                    },
                  }),
                },
                5000
              ).catch(() => undefined);
              return;
            }
          }
        }
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.refundDailyExtractQuota.firestore', err);
      }
    }

    const mem = this.memoryExtractUsage.get(uid);
    if (mem && mem.dayKey === dayKey && mem.count > 0) {
      this.memoryExtractUsage.set(uid, { count: mem.count - 1, dayKey });
    }
  }

  /**
   * Cota diária atômica para geração de arte/imagem de anúncios com IA (renova à meia-noite).
   * Plano Pago / Pro: 10/dia (configurável via ADS_IMAGE_DAILY_LIMIT) | Grátis: 0 | Master Owner: ilimitado.
   */
  public async consumeDailyAdImageQuota(
    uid: string,
    plan: PlanTier,
    isOwner = false
  ): Promise<{ allowed: boolean; used: number; limit: number; dayKey: string }> {
    const dayKey = getCurrentDayKey();
    if (isOwner) {
      return { allowed: true, used: 0, limit: 999999, dayKey };
    }
    const baseLimit = PLAN_DAILY_AD_IMAGE_QUOTA[plan];
    const limit = baseLimit > 0 ? resolvePositiveEnvInt('ADS_IMAGE_DAILY_LIMIT', baseLimit) : 0;
    if (limit <= 0) {
      return { allowed: false, used: 0, limit: 0, dayKey };
    }

    const redisKey = `ad_image_usage:${uid}:${dayKey}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;
    const ttlSeconds = 48 * 60 * 60;

    if (this.isRedisReady() && typeof redisClient.incr === 'function') {
      try {
        const nextCount = Number(await redisClient.incr(redisKey));
        if (nextCount === 1 && typeof redisClient.expire === 'function') {
          await redisClient.expire(redisKey, ttlSeconds);
        }
        if (nextCount > limit) {
          if (typeof redisClient.decr === 'function') {
            await redisClient.decr(redisKey).catch(() => {});
          }
          return { allowed: false, used: limit, limit, dayKey };
        }
        return { allowed: true, used: nextCount, limit, dayKey };
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.consumeDailyAdImageQuota.redis', err);
      }
    }

    const projectId = getFirestoreProjectId();
    if (projectId) {
      const docId = `${uid}_${dayKey}`;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const client = await this.googleAuth.getClient();
          const accessToken = (await client.getAccessToken())?.token;
          if (!accessToken) break;

          const getUrl = buildFirestoreDocumentUrl(projectId, `ad_image_usage/${encodeURIComponent(docId)}`);
          const getRes = await fetchWithTimeout(
            getUrl,
            { headers: { Authorization: `Bearer ${accessToken}` } },
            5000
          );

          let exists = false;
          let updateTime: string | undefined;
          let currentUsed = 0;
          if (getRes.ok) {
            exists = true;
            const doc = (await getRes.json()) as FirestoreUsageDoc;
            updateTime = doc?.updateTime;
            currentUsed = Math.max(0, Number(doc?.fields?.count?.integerValue ?? 0) || 0);
          } else if (getRes.status !== 404) {
            break;
          }

          if (currentUsed >= limit) {
            return { allowed: false, used: currentUsed, limit, dayKey };
          }

          const nextCount = currentUsed + 1;
          const precond = exists
            ? updateTime
              ? `&currentDocument.updateTime=${encodeURIComponent(updateTime)}`
              : '&currentDocument.exists=true'
            : '&currentDocument.exists=false';
          const patchUrl = buildFirestoreDocumentUrl(
            projectId,
            `ad_image_usage/${encodeURIComponent(docId)}`,
            `updateMask.fieldPaths=count&updateMask.fieldPaths=dayKey&updateMask.fieldPaths=plan&updateMask.fieldPaths=updatedAt${precond}`
          );
          const patchRes = await fetchWithTimeout(
            patchUrl,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                fields: {
                  count: { integerValue: String(nextCount) },
                  dayKey: { stringValue: dayKey },
                  plan: { stringValue: plan },
                  updatedAt: { timestampValue: new Date().toISOString() },
                },
              }),
            },
            5000
          );
          if (patchRes.ok) {
            this.memoryAdImageUsage.set(uid, { count: nextCount, dayKey });
            return { allowed: true, used: nextCount, limit, dayKey };
          }
          if (patchRes.status !== 409 && patchRes.status !== 412 && patchRes.status !== 400) {
            break;
          }
        } catch (err: unknown) {
          logNonFatalError('AiQuotaGuard.consumeDailyAdImageQuota.firestore', err);
          break;
        }
      }
    }

    const mem = this.memoryAdImageUsage.get(uid);
    const memUsed = mem && mem.dayKey === dayKey ? Math.max(0, mem.count) : 0;
    if (memUsed >= limit) {
      return { allowed: false, used: memUsed, limit, dayKey };
    }
    const nextCount = memUsed + 1;
    if (this.memoryAdImageUsage.size >= this.MAX_MEMORY_USAGE_KEYS && !this.memoryAdImageUsage.has(uid)) {
      const oldest = this.memoryAdImageUsage.keys().next().value;
      if (oldest !== undefined) this.memoryAdImageUsage.delete(oldest);
    }
    this.memoryAdImageUsage.set(uid, { count: nextCount, dayKey });
    return { allowed: true, used: nextCount, limit, dayKey };
  }

  public async refundDailyAdImageQuota(uid: string, isOwner = false): Promise<void> {
    if (!uid || isOwner) return;
    const dayKey = getCurrentDayKey();
    const redisKey = `ad_image_usage:${uid}:${dayKey}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;

    if (this.isRedisReady() && typeof redisClient.decr === 'function') {
      try {
        const decremented = Number(await redisClient.decr(redisKey));
        if (decremented < 0 && typeof redisClient.set === 'function') {
          await redisClient.set(redisKey, '0', 'EX', 48 * 60 * 60);
        }
        return;
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.refundDailyAdImageQuota.redis', err);
      }
    }

    const mem = this.memoryAdImageUsage.get(uid);
    if (mem && mem.dayKey === dayKey) {
      const nextCount = Math.max(0, mem.count - 1);
      this.memoryAdImageUsage.set(uid, { count: nextCount, dayKey });
      const projectId = getFirestoreProjectId();
      if (projectId) {
        try {
          const client = await this.googleAuth.getClient();
          const accessToken = (await client.getAccessToken())?.token;
          if (accessToken) {
            const docId = `${uid}_${dayKey}`;
            const patchUrl = buildFirestoreDocumentUrl(
              projectId,
              `ad_image_usage/${encodeURIComponent(docId)}`,
              'updateMask.fieldPaths=count&updateMask.fieldPaths=dayKey&updateMask.fieldPaths=updatedAt'
            );
            await fetchWithTimeout(
              patchUrl,
              {
                method: 'PATCH',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  fields: {
                    count: { integerValue: String(nextCount) },
                    dayKey: { stringValue: dayKey },
                    updatedAt: { timestampValue: new Date().toISOString() },
                  },
                }),
              },
              5000
            );
          }
        } catch (err: unknown) {
          logNonFatalError('AiQuotaGuard.refundDailyAdImageQuota.firestore', err);
        }
      }
    }
  }

  /**
   * Cota diária atômica para geração de vídeo de anúncios com IA (renova à meia-noite).
   * Plano Pago / Pro: 4/dia (configurável via ADS_VIDEO_DAILY_LIMIT) | Grátis: 0 | Master Owner: ilimitado.
   */
  public async consumeDailyAdVideoQuota(
    uid: string,
    plan: PlanTier,
    isOwner = false
  ): Promise<{ allowed: boolean; used: number; limit: number; dayKey: string }> {
    const dayKey = getCurrentDayKey();
    if (isOwner) {
      return { allowed: true, used: 0, limit: 999999, dayKey };
    }
    const baseLimit = PLAN_DAILY_AD_VIDEO_QUOTA[plan];
    const limit = baseLimit > 0 ? resolvePositiveEnvInt('ADS_VIDEO_DAILY_LIMIT', baseLimit) : 0;
    if (limit <= 0) {
      return { allowed: false, used: 0, limit: 0, dayKey };
    }

    const redisKey = `ad_video_usage:${uid}:${dayKey}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;
    const ttlSeconds = 48 * 60 * 60;

    if (this.isRedisReady() && typeof redisClient.incr === 'function') {
      try {
        const nextCount = Number(await redisClient.incr(redisKey));
        if (nextCount === 1 && typeof redisClient.expire === 'function') {
          await redisClient.expire(redisKey, ttlSeconds);
        }
        if (nextCount > limit) {
          if (typeof redisClient.decr === 'function') {
            await redisClient.decr(redisKey).catch(() => {});
          }
          return { allowed: false, used: limit, limit, dayKey };
        }
        return { allowed: true, used: nextCount, limit, dayKey };
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.consumeDailyAdVideoQuota.redis', err);
      }
    }

    const projectId = getFirestoreProjectId();
    if (projectId) {
      const docId = `${uid}_${dayKey}`;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const client = await this.googleAuth.getClient();
          const accessToken = (await client.getAccessToken())?.token;
          if (!accessToken) break;

          const getUrl = buildFirestoreDocumentUrl(projectId, `ad_video_usage/${encodeURIComponent(docId)}`);
          const getRes = await fetchWithTimeout(
            getUrl,
            { headers: { Authorization: `Bearer ${accessToken}` } },
            5000
          );

          let exists = false;
          let updateTime: string | undefined;
          let currentUsed = 0;
          if (getRes.ok) {
            exists = true;
            const doc = (await getRes.json()) as FirestoreUsageDoc;
            updateTime = doc?.updateTime;
            currentUsed = Math.max(0, Number(doc?.fields?.count?.integerValue ?? 0) || 0);
          } else if (getRes.status !== 404) {
            break;
          }

          if (currentUsed >= limit) {
            return { allowed: false, used: currentUsed, limit, dayKey };
          }

          const nextCount = currentUsed + 1;
          const precond = exists
            ? updateTime
              ? `&currentDocument.updateTime=${encodeURIComponent(updateTime)}`
              : '&currentDocument.exists=true'
            : '&currentDocument.exists=false';
          const patchUrl = buildFirestoreDocumentUrl(
            projectId,
            `ad_video_usage/${encodeURIComponent(docId)}`,
            `updateMask.fieldPaths=count&updateMask.fieldPaths=dayKey&updateMask.fieldPaths=plan&updateMask.fieldPaths=updatedAt${precond}`
          );
          const patchRes = await fetchWithTimeout(
            patchUrl,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                fields: {
                  count: { integerValue: String(nextCount) },
                  dayKey: { stringValue: dayKey },
                  plan: { stringValue: plan },
                  updatedAt: { timestampValue: new Date().toISOString() },
                },
              }),
            },
            5000
          );
          if (patchRes.ok) {
            this.memoryAdVideoUsage.set(uid, { count: nextCount, dayKey });
            return { allowed: true, used: nextCount, limit, dayKey };
          }
          if (patchRes.status !== 409 && patchRes.status !== 412 && patchRes.status !== 400) {
            break;
          }
        } catch (err: unknown) {
          logNonFatalError('AiQuotaGuard.consumeDailyAdVideoQuota.firestore', err);
          break;
        }
      }
    }

    const mem = this.memoryAdVideoUsage.get(uid);
    const memUsed = mem && mem.dayKey === dayKey ? Math.max(0, mem.count) : 0;
    if (memUsed >= limit) {
      return { allowed: false, used: memUsed, limit, dayKey };
    }
    const nextCount = memUsed + 1;
    if (this.memoryAdVideoUsage.size >= this.MAX_MEMORY_USAGE_KEYS && !this.memoryAdVideoUsage.has(uid)) {
      const oldest = this.memoryAdVideoUsage.keys().next().value;
      if (oldest !== undefined) this.memoryAdVideoUsage.delete(oldest);
    }
    this.memoryAdVideoUsage.set(uid, { count: nextCount, dayKey });
    return { allowed: true, used: nextCount, limit, dayKey };
  }

  public async refundDailyAdVideoQuota(uid: string, isOwner = false): Promise<void> {
    if (!uid || isOwner) return;
    const dayKey = getCurrentDayKey();
    const redisKey = `ad_video_usage:${uid}:${dayKey}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;

    if (this.isRedisReady() && typeof redisClient.decr === 'function') {
      try {
        const decremented = Number(await redisClient.decr(redisKey));
        if (decremented < 0 && typeof redisClient.set === 'function') {
          await redisClient.set(redisKey, '0', 'EX', 48 * 60 * 60);
        }
        return;
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.refundDailyAdVideoQuota.redis', err);
      }
    }

    const mem = this.memoryAdVideoUsage.get(uid);
    if (mem && mem.dayKey === dayKey) {
      const nextCount = Math.max(0, mem.count - 1);
      this.memoryAdVideoUsage.set(uid, { count: nextCount, dayKey });
      const projectId = getFirestoreProjectId();
      if (projectId) {
        try {
          const client = await this.googleAuth.getClient();
          const accessToken = (await client.getAccessToken())?.token;
          if (accessToken) {
            const docId = `${uid}_${dayKey}`;
            const patchUrl = buildFirestoreDocumentUrl(
              projectId,
              `ad_video_usage/${encodeURIComponent(docId)}`,
              'updateMask.fieldPaths=count&updateMask.fieldPaths=dayKey&updateMask.fieldPaths=updatedAt'
            );
            await fetchWithTimeout(
              patchUrl,
              {
                method: 'PATCH',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  fields: {
                    count: { integerValue: String(nextCount) },
                    dayKey: { stringValue: dayKey },
                    updatedAt: { timestampValue: new Date().toISOString() },
                  },
                }),
              },
              5000
            );
          }
        } catch (err: unknown) {
          logNonFatalError('AiQuotaGuard.refundDailyAdVideoQuota.firestore', err);
        }
      }
    }
  }

  /**
   * Estorna 1 unidade da cota mensal quando todas as tentativas de chamada à API de IA falham
   * (fallback técnico, HTTP 5xx/429/400 ou timeout), garantindo que o usuário não perca cota por erro do servidor.
   */
  public async refundMonthlyQuota(uid: string, plan: PlanTier, byokActive = false): Promise<void> {
    if (!uid || byokActive) return;
    const currentMonth = getCurrentMonthKey();
    const redisKey = `ai_usage:${uid}:${currentMonth}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;
    let nextCount: number | null = null;

    if (this.isRedisReady() && typeof redisClient.decr === 'function') {
      try {
        const decremented = Number(await redisClient.decr(redisKey));
        if (decremented < 0 && typeof redisClient.set === 'function') {
          await redisClient.set(redisKey, '0', 'EX', 35 * 24 * 60 * 60);
          nextCount = 0;
        } else {
          nextCount = Math.max(0, decremented);
        }
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.refundMonthlyQuota.redis', err);
      }
    }

    if (nextCount === null) {
      const mem = this.memoryUsage.get(uid);
      if (mem && mem.resetMonth === currentMonth) {
        nextCount = Math.max(0, mem.count - 1);
      } else if (getFirestoreProjectId()) {
        const firestoreDoc = await this.getFirestoreUsage(uid);
        if (firestoreDoc && firestoreDoc.resetMonth === currentMonth) {
          nextCount = Math.max(0, firestoreDoc.count - 1);
        }
      }
    }

    if (nextCount !== null) {
      this.setBoundedMemoryUsage(uid, { count: nextCount, resetMonth: currentMonth, plan });
      void this.persistFirestoreUsage(uid, nextCount, currentMonth, plan);
    }
  }

  public async deleteUserUsage(uid: string): Promise<void> {
    this.memoryUsage.delete(uid);
    const redisKey = `ai_usage:${uid}:${getCurrentMonthKey()}`;
    const redisClient = this.redis as unknown as RedisQuotaClient;
    if (this.isRedisReady() && typeof redisClient.del === 'function') {
      try {
        await redisClient.del(redisKey);
      } catch (err: unknown) {
        logNonFatalError('AiQuotaGuard.deleteUserUsage', err);
      }
    }
  }
}
