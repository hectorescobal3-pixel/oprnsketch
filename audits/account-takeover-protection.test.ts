import crypto from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../backend/src/server';
import { AuthGuard } from '../backend/src/security/auth-guard';
import { PagBankBillingService } from '../backend/src/security/pagbank-service';
import { SESSION_COOKIE_NAME } from '../backend/src/security/cookie-manager';
import { hashTokenSha256 } from '../backend/src/security/crypto-utils';

describe('Proteção contra Sequestro de Contas (Account Takeover)', () => {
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
      set: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
        return 'OK';
      }),
      del: vi.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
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
    session: {
      userId: string;
      email: string;
      emailVerified: boolean;
      issuedAtSec?: number;
    }
  ): Promise<string> {
    const rawSessionId = crypto.randomBytes(16).toString('hex');
    await redis.set(
      `sess:${hashTokenSha256(rawSessionId)}`,
      JSON.stringify({
        userId: session.userId,
        email: session.email,
        emailVerified: session.emailVerified,
        googleSub: session.userId,
        sessionId: rawSessionId,
        issuedAtSec: session.issuedAtSec ?? Math.floor(Date.now() / 1000),
        activeOrgId: null,
        allowedOrgIds: [],
        scope: 'PERSONAL',
      })
    );
    const signed = server.signCookie(rawSessionId);
    return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signed)}`;
  }

  it('bloqueia complete-activation com HTTP 403 quando e-mail não está verificado ou diverge do comprador (sem consumir token)', async () => {
    const redis = createMockRedis();
    const server = await buildServer({ redis: redis as never });

    let completed = false;
    vi.spyOn(PagBankBillingService.prototype, 'getPaidActivation').mockImplementation(async () => ({
      activationToken: 'tok_ato_test_123',
      tokenDocId: 'hash_tok_ato_test_123',
      referenceId: 'anon:essential_monthly:ref-ato-1',
      email: 'comprador@escorp.systems',
      name: 'Comprador Oficial',
      plan: 'essential_monthly',
      status: completed ? 'completed' : 'pending_signup',
      paidAt: new Date().toISOString(),
    }));
    const completeSpy = vi
      .spyOn(PagBankBillingService.prototype, 'completePaidActivation')
      .mockImplementation(async (_tok, uid) => {
        completed = true;
        return {
          activationToken: 'tok_ato_test_123',
          tokenDocId: 'hash_tok_ato_test_123',
          referenceId: 'anon:essential_monthly:ref-ato-1',
          email: 'comprador@escorp.systems',
          name: 'Comprador Oficial',
          plan: 'essential_monthly',
          status: 'completed',
          paidAt: new Date().toISOString(),
          completedUid: uid,
          completedAt: new Date().toISOString(),
        };
      });

    // 1) Usuário com e-mail igual mas emailVerified === false -> 403
    const unverifiedCookie = await createSessionCookieHeader(server, redis, {
      userId: 'uid-unverified',
      email: 'comprador@escorp.systems',
      emailVerified: false,
    });
    const resUnverified = await server.inject({
      method: 'POST',
      url: '/api/payments/complete-activation',
      headers: { cookie: unverifiedCookie },
      payload: { token: 'tok_ato_test_123' },
    });
    expect(resUnverified.statusCode).toBe(403);
    expect(JSON.parse(resUnverified.body).error).toBe('EMAIL_NOT_VERIFIED');
    expect(completeSpy).not.toHaveBeenCalled();

    // 2) Usuário com e-mail verificado, porém diferente de record.email -> 403
    const mismatchCookie = await createSessionCookieHeader(server, redis, {
      userId: 'uid-attacker',
      email: 'atacante@escorp.systems',
      emailVerified: true,
    });
    const resMismatch = await server.inject({
      method: 'POST',
      url: '/api/payments/complete-activation',
      headers: { cookie: mismatchCookie },
      payload: { token: 'tok_ato_test_123' },
    });
    expect(resMismatch.statusCode).toBe(403);
    expect(JSON.parse(resMismatch.body).error).toBe('ACTIVATION_EMAIL_MISMATCH');
    expect(completeSpy).not.toHaveBeenCalled();

    // 3) Usuário legítimo com e-mail verificado e correspondente -> 200 e ativa plano
    const ownerCookie = await createSessionCookieHeader(server, redis, {
      userId: 'uid-legit-buyer',
      email: 'comprador@escorp.systems',
      emailVerified: true,
    });
    const resOk = await server.inject({
      method: 'POST',
      url: '/api/payments/complete-activation',
      headers: { cookie: ownerCookie },
      payload: { token: 'tok_ato_test_123' },
    });
    expect(resOk.statusCode).toBe(200);
    expect(JSON.parse(resOk.body).activated).toBe(true);
    expect(completeSpy).toHaveBeenCalledTimes(1);
  });

  it('revoke-all-sessions invoca revogação no Identity Toolkit e invalida sessões anteriores em outros dispositivos', async () => {
    process.env.FIREBASE_PROJECT_ID = 'opensketch-test';
    const { GoogleAuth } = await import('google-auth-library');
    vi.spyOn(GoogleAuth.prototype, 'getClient').mockResolvedValue({
      getAccessToken: async () => ({ token: 'fake-admin-token' }),
    } as never);

    let accountsUpdateCalled = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('accounts:update')) {
        accountsUpdateCalled = true;
        return new Response(JSON.stringify({ localId: 'uid-revoke-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const redis = createMockRedis();
    const server = await buildServer({ redis: redis as never });

    // Sessão emitida há 120 segundos em outro dispositivo
    const oldDeviceCookie = await createSessionCookieHeader(server, redis, {
      userId: 'uid-revoke-1',
      email: 'usuario@escorp.systems',
      emailVerified: true,
      issuedAtSec: Math.floor(Date.now() / 1000) - 120,
    });

    // Dispositivo atual solicita revogação global
    const currentDeviceCookie = await createSessionCookieHeader(server, redis, {
      userId: 'uid-revoke-1',
      email: 'usuario@escorp.systems',
      emailVerified: true,
      issuedAtSec: Math.floor(Date.now() / 1000) - 10,
    });

    const revokeRes = await server.inject({
      method: 'POST',
      url: '/api/auth/revoke-all-sessions',
      headers: { cookie: currentDeviceCookie },
    });
    expect(revokeRes.statusCode).toBe(200);
    const revokeBody = JSON.parse(revokeRes.body);
    expect(revokeBody.revoked).toBe(true);
    expect(revokeBody.identityToolkitRevoked).toBe(true);
    expect(accountsUpdateCalled).toBe(true);

    // Tentativa de uso da sessão antiga em outro dispositivo deve ser barrada com 401 SESSION_REVOKED
    const oldDeviceRes = await server.inject({
      method: 'GET',
      url: '/api/users/me',
      headers: { cookie: oldDeviceCookie },
    });
    expect(oldDeviceRes.statusCode).toBe(401);
    expect(JSON.parse(oldDeviceRes.body).error).toBe('SESSION_REVOKED');
  });

  it('verifyFirebaseIdToken com checkRevoked rejeita token emitido antes de validSince', async () => {
    process.env.FIREBASE_PROJECT_ID = 'opensketch-test';
    const { OAuth2Client, GoogleAuth } = await import('google-auth-library');
    vi.spyOn(GoogleAuth.prototype, 'getClient').mockResolvedValue({
      getAccessToken: async () => ({ token: 'fake-admin-token' }),
    } as never);

    const authTimeSec = Math.floor(Date.now() / 1000) - 600;
    const validSinceSec = Math.floor(Date.now() / 1000) - 60;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify({ kid1: '-----BEGIN CERTIFICATE-----\nMII\n-----END CERTIFICATE-----' }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'cache-control': 'max-age=300' },
        });
      }
      if (url.includes('accounts:lookup')) {
        return new Response(
          JSON.stringify({
            users: [{ localId: 'uid-fb-revoked', validSince: String(validSinceSec), disabled: false }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    vi.spyOn(OAuth2Client.prototype, 'verifySignedJwtWithCertsAsync').mockResolvedValue({
      getPayload: () => ({
        sub: 'uid-fb-revoked',
        email: 'fb@escorp.systems',
        email_verified: true,
        auth_time: authTimeSec,
      }),
    } as never);

    const redis = createMockRedis();
    const guard = new AuthGuard(redis as never, 'dummy-client-id');

    await expect(guard.verifyFirebaseIdToken('fake.jwt.token', { checkRevoked: true })).rejects.toThrow(
      'FIREBASE_TOKEN_REVOKED'
    );
  });
});
