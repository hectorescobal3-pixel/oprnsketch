import { FastifyRequest, FastifyReply } from 'fastify';
import { OAuth2Client } from 'google-auth-library';
import Redis from 'ioredis';
import { SESSION_COOKIE_NAME } from './cookie-manager';
import { hashTokenSha256 } from './crypto-utils';
import { fetchWithTimeout } from './fetch-with-timeout';
import { getFirestoreProjectId } from './firestore-rest-client';
import { logNonFatalError } from './safe-log';

export function getMasterOwnerEmail(): string {
  return String(process.env.OWNER_MASTER_EMAIL || 'escorpsystems@gmail.com')
    .trim()
    .toLowerCase();
}

export function isMasterOwnerSession(
  user?: { email?: string; emailVerified?: boolean; isOwner?: boolean } | null
): boolean {
  if (!user) return false;
  if (user.isOwner === true) return true;
  const masterEmail = getMasterOwnerEmail();
  return Boolean(
    user.emailVerified === true &&
      masterEmail &&
      String(user.email || '').trim().toLowerCase() === masterEmail
  );
}

export interface AuthenticatedUserSession {
  userId: string;
  email: string;
  emailVerified?: boolean;
  isOwner?: boolean;
  ownerRole?: 'owner' | 'user';
  googleSub: string;
  sessionId: string;
  activeOrgId?: string | null;
  allowedOrgIds?: string[];
  scope: 'PERSONAL' | 'CORPORATE';
}

export type AuthenticatedFastifyRequest = FastifyRequest & {
  userSession?: AuthenticatedUserSession;
};

export class AuthGuard {
  private readonly googleClient: OAuth2Client;
  private firebaseCertsCache: { certs: Record<string, string>; expiresAt: number } | null = null;

  constructor(
    private readonly redis: Redis,
    clientId: string
  ) {
    this.googleClient = new OAuth2Client(clientId);
  }

  /**
   * Validates Google ID Token received during OIDC callback.
   * Model: Zero Password Storage.
   */
  public async verifyGoogleIdToken(idToken: string) {
    const ticket = await this.googleClient.verifyIdToken({
      idToken,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.sub || !payload.email) {
      throw new Error('INVALID_OIDC_PAYLOAD: Missing sub or email from Google ID token.');
    }
    if (payload.email_verified !== true) {
      throw new Error('EMAIL_NOT_VERIFIED: OAuth provider did not verify this email.');
    }
    return {
      googleSub: payload.sub,
      email: payload.email,
      emailVerified: true,
      name: payload.name || '',
      avatar: payload.picture || '',
    };
  }

  /**
   * Validates Firebase Auth ID Token against Google Secure Token public x509 certs.
   */
  public async verifyFirebaseIdToken(idToken: string) {
    const projectId = getFirestoreProjectId();
    if (!projectId) {
      throw new Error('FIREBASE_PROJECT_ID_NOT_CONFIGURED');
    }

    let certs: Record<string, string>;
    if (this.firebaseCertsCache && Date.now() < this.firebaseCertsCache.expiresAt) {
      certs = this.firebaseCertsCache.certs;
    } else {
      const certsRes = await fetchWithTimeout(
        'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
        {},
        8000
      );
      if (!certsRes.ok) {
        throw new Error('FIREBASE_CERTS_UNAVAILABLE');
      }
      certs = (await certsRes.json()) as Record<string, string>;
      const cacheControl = certsRes.headers.get('cache-control') || '';
      const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
      const maxAgeSec = maxAgeMatch ? Math.min(Math.max(Number(maxAgeMatch[1]), 60), 3600) : 300;
      this.firebaseCertsCache = {
        certs,
        expiresAt: Date.now() + maxAgeSec * 1000,
      };
    }

    const loginTicket = await this.googleClient.verifySignedJwtWithCertsAsync(
      idToken,
      certs,
      projectId,
      [`https://securetoken.google.com/${projectId}`]
    );
    const payload = loginTicket.getPayload();
    if (!payload || !payload.sub) {
      throw new Error('INVALID_FIREBASE_TOKEN');
    }
    const email = String(payload.email || `${payload.sub}@firebase.opensketch.app`);
    const emailVerified = payload.email_verified === true;
    const isOwner = isMasterOwnerSession({ email, emailVerified });
    return {
      uid: payload.sub,
      email,
      emailVerified,
      isOwner,
      name: String(payload.name || ''),
    };
  }

  /**
   * Fastify PreHandler Hook: Validates active session from secure cookie & Redis.
   */
  public async authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const rawCookie = request.cookies[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      reply.status(401).send({ error: 'UNAUTHORIZED', message: 'Missing session cookie.' });
      return;
    }
    const unsigned = request.unsignCookie(rawCookie);
    if (!unsigned.valid || !unsigned.value) {
      reply.status(401).send({ error: 'INVALID_SESSION_SIGNATURE', message: 'Invalid session cookie.' });
      return;
    }

    // Check Redis session state using SHA-256 digest of the session token
    const sessionKey = `sess:${hashTokenSha256(unsigned.value)}`;
    let sessionRaw: string | null = null;
    const redisStatus = (this.redis as unknown as { status?: string }).status;
    if (typeof this.redis.get === 'function' && (redisStatus === undefined || redisStatus === 'ready')) {
      try {
        sessionRaw = await this.redis.get(sessionKey);
      } catch (err: unknown) {
        logNonFatalError('AuthGuard.authenticate.redisGet', err);
        sessionRaw = null;
      }
    }

    if (!sessionRaw) {
      reply.status(401).send({ error: 'SESSION_EXPIRED', message: 'Session does not exist or expired.' });
      return;
    }

    let sessionData: AuthenticatedUserSession;
    try {
      sessionData = JSON.parse(sessionRaw) as AuthenticatedUserSession;
    } catch {
      reply.status(401).send({ error: 'SESSION_EXPIRED', message: 'Session does not exist or expired.' });
      return;
    }
    if (!sessionData || typeof sessionData !== 'object' || !sessionData.userId) {
      reply.status(401).send({ error: 'SESSION_EXPIRED', message: 'Session does not exist or expired.' });
      return;
    }

    // Context resolution from request headers (client passes X-Workspace-Context: "personal" | orgUuid)
    const rawScopeHeader = request.headers['x-workspace-context'];
    const clientScopeHeader = Array.isArray(rawScopeHeader)
      ? rawScopeHeader[0]
      : rawScopeHeader;
    if (clientScopeHeader && clientScopeHeader !== 'personal') {
      const normalizedHeader = String(clientScopeHeader).trim();
      const allowedList = Array.isArray(sessionData.allowedOrgIds)
        ? sessionData.allowedOrgIds
        : sessionData.activeOrgId
        ? [sessionData.activeOrgId]
        : [];
      const isAuthorizedOrg = allowedList.includes(normalizedHeader);
      if (!isAuthorizedOrg) {
        reply.status(403).send({
          error: 'FORBIDDEN_TENANT_ACCESS',
          message: 'Acesso negado: organização não vinculada ao usuário autenticado.',
        });
        return;
      }
      sessionData.scope = 'CORPORATE';
      sessionData.activeOrgId = normalizedHeader;
    } else {
      sessionData.scope = 'PERSONAL';
      sessionData.activeOrgId = null;
    }

    // Attach verified session to request context
    (request as AuthenticatedFastifyRequest).userSession = sessionData;
  }

  /**
   * Revokes session immediately in Redis (O(1)).
   */
  public async revokeSession(sessionId: string): Promise<void> {
    const redisStatus = (this.redis as unknown as { status?: string }).status;
    if (typeof this.redis.del === 'function' && (redisStatus === undefined || redisStatus === 'ready')) {
      try {
        await this.redis.del(`sess:${hashTokenSha256(sessionId)}`);
      } catch (err: unknown) {
        logNonFatalError('AuthGuard.revokeSession.redisDel', err);
      }
    }
  }
}
