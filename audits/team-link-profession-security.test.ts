import crypto from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../backend/src/server';
import { PagBankBillingService } from '../backend/src/security/pagbank-service';
import { SESSION_COOKIE_NAME } from '../backend/src/security/cookie-manager';
import { hashTokenSha256 } from '../backend/src/security/crypto-utils';

describe('Vínculo de Equipe Restrito à Profissão (TEAM_PROFESSION_MISMATCH)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  function createMockRedis() {
    const store = new Map<string, string>();
    return {
      status: 'ready',
      get: vi.fn(async (k: string) => store.get(k) ?? null),
      getdel: vi.fn(async (k: string) => {
        const val = store.get(k) ?? null;
        store.delete(k);
        return val;
      }),
      set: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
        return 'OK';
      }),
      del: vi.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
      incr: vi.fn(async (k: string) => {
        const next = (Number(store.get(k) || '0') || 0) + 1;
        store.set(k, String(next));
        return next;
      }),
      expire: vi.fn(async () => 1),
      pipeline: vi.fn(() => {
        const ops: Array<() => unknown> = [];
        const pipe = {
          zremrangebyscore: () => pipe,
          zcard: () => {
            ops.push(() => [null, 0]);
            return pipe;
          },
          zadd: () => pipe,
          expire: () => pipe,
          exec: async () => ops.map((fn) => fn()),
        };
        return pipe;
      }),
    };
  }

  async function createSessionCookieHeader(
    server: Awaited<ReturnType<typeof buildServer>>,
    redis: ReturnType<typeof createMockRedis>,
    session: { userId: string; email: string }
  ): Promise<string> {
    const rawSessionId = crypto.randomBytes(16).toString('hex');
    await redis.set(
      `sess:${hashTokenSha256(rawSessionId)}`,
      JSON.stringify({
        userId: session.userId,
        email: session.email,
        emailVerified: true,
        googleSub: session.userId,
        sessionId: rawSessionId,
        issuedAtSec: Math.floor(Date.now() / 1000),
        activeOrgId: null,
        allowedOrgIds: [],
        scope: 'PERSONAL',
      })
    );
    const signed = server.signCookie(rawSessionId);
    return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signed)}`;
  }

  it('bloqueia vínculo com HTTP 403 TEAM_PROFESSION_MISMATCH sem consumir o código e permite quando a profissão coincide', async () => {
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.GOOGLE_CLOUD_PROJECT;
    const redis = createMockRedis();
    const server = await buildServer({ redis: redis as never });

    vi.spyOn(PagBankBillingService.prototype, 'getOrInitUserPlan').mockResolvedValue({
      uid: 'uid-owner-prof',
      email: 'gestor@escorp.systems',
      name: 'Gestor Teste',
      role: 'user',
      isOwner: false,
      unlimitedQuota: false,
      plan: 'pro_lifetime',
      planStatus: 'active',
      lifetimeAccess: true,
      updatedAt: new Date().toISOString(),
    } as never);

    const ownerCookie = await createSessionCookieHeader(server, redis, {
      userId: 'uid-owner-prof',
      email: 'gestor@escorp.systems',
    });
    const collabCookie = await createSessionCookieHeader(server, redis, {
      userId: 'uid-collab-prof',
      email: 'vendedor@escorp.systems',
    });

    // 1) Gestor gera código vinculado à profissão "Contabilidade & Finanças"
    const genRes = await server.inject({
      method: 'POST',
      url: '/api/team/link-code',
      headers: { cookie: ownerCookie },
      payload: {
        companyUsername: '@contabilpro',
        companyName: 'Contábil Pro Ltda',
        profession: 'Contabilidade & Finanças',
      },
    });
    expect(genRes.statusCode).toBe(200);
    const genBody = JSON.parse(genRes.body);
    expect(genBody.code).toMatch(/^ESC-[A-F0-9]{12}$/);
    expect(genBody.companyProfessionLabel).toBe('Contabilidade & Finanças');

    // 2) Lookup retorna @empresa e profissão exigida
    const lookupRes = await server.inject({
      method: 'POST',
      url: '/api/team/link-code/lookup',
      headers: { cookie: collabCookie },
      payload: { code: genBody.code },
    });
    expect(lookupRes.statusCode).toBe(200);
    const lookupBody = JSON.parse(lookupRes.body);
    expect(lookupBody.companyUsername).toBe('@contabilpro');
    expect(lookupBody.companyProfessionLabel).toBe('Contabilidade & Finanças');

    // 3) Colaborador com profissão diferente -> HTTP 403 TEAM_PROFESSION_MISMATCH (código NÃO é consumido)
    const mismatchRes = await server.inject({
      method: 'POST',
      url: '/api/team/link-account',
      headers: { cookie: collabCookie },
      payload: {
        code: genBody.code,
        memberProfession: 'Advocacia & Jurídico',
      },
    });
    expect(mismatchRes.statusCode).toBe(403);
    const mismatchBody = JSON.parse(mismatchRes.body);
    expect(mismatchBody.error).toBe('TEAM_PROFESSION_MISMATCH');
    expect(mismatchBody.message).toContain('Contabilidade & Finanças');

    // 4) Colaborador altera para a profissão correta e usa o MESMO código -> HTTP 200
    const okRes = await server.inject({
      method: 'POST',
      url: '/api/team/link-account',
      headers: { cookie: collabCookie },
      payload: {
        code: genBody.code,
        memberProfession: 'Contabilidade & Finanças',
      },
    });
    expect(okRes.statusCode).toBe(200);
    const okBody = JSON.parse(okRes.body);
    expect(okBody.ok).toBe(true);
    expect(okBody.linkedCompany.companyUsername).toBe('@contabilpro');
    expect(okBody.linkedCompany.companyProfessionLabel).toBe('Contabilidade & Finanças');

    // 5) Reuso do mesmo código após vínculo bem-sucedido -> HTTP 400 (uso único garantido)
    const reuseRes = await server.inject({
      method: 'POST',
      url: '/api/team/link-account',
      headers: { cookie: collabCookie },
      payload: {
        code: genBody.code,
        memberProfession: 'Contabilidade & Finanças',
      },
    });
    expect(reuseRes.statusCode).toBe(400);
  });
});
