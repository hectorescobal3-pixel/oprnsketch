// ==============================================================================
// OPENsketch Backend Server Entry Point
// ==============================================================================

import dotenv from 'dotenv';
dotenv.config();

import { buildServer, validateProductionEnv } from './server';
import { SecretsVault } from './security/secrets-vault';
import { stopBillingReminderJob } from './security/billing-reminder-job';
import { Pool } from 'pg';
import Redis from 'ioredis';

const isProduction = process.env.NODE_ENV === 'production';
if (isProduction) {
  validateProductionEnv();
}

const parsedPort = parseInt(process.env.PORT || '3001', 10);
const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3001;
const host = process.env.HOST || '0.0.0.0';

const dbUrl = (process.env.DATABASE_URL || 'postgresql://postgres:postgrespassword@localhost:5432/opensketch').trim();
const isLocalDbHost = /@(?:localhost|127\.0\.0\.1|postgres)(?::|\/|$)/i.test(dbUrl);
const dbSslDisabled = /sslmode=disable/i.test(dbUrl) || process.env.DB_SSL === 'false';
const customCaCert = (process.env.DB_SSL_CA || process.env.TLS_CA_CERT || '').replace(/\\n/g, '\n').trim();
const pgSslConfig =
  isProduction && !isLocalDbHost && !dbSslDisabled
    ? {
        rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
        ...(customCaCert ? { ca: customCaCert } : {}),
      }
    : undefined;

const redisUrl = (process.env.REDIS_URL || '').trim();
const redisTlsConfig =
  isProduction && redisUrl.startsWith('rediss://')
    ? {
        rejectUnauthorized: process.env.REDIS_SSL_REJECT_UNAUTHORIZED !== 'false',
        ...(customCaCert ? { ca: customCaCert } : {}),
      }
    : undefined;

const parsedPoolMax = parseInt(process.env.DB_POOL_MAX || '20', 10);
const poolMax = Number.isFinite(parsedPoolMax) && parsedPoolMax > 0 ? parsedPoolMax : 20;

const pool = new Pool({
  connectionString: dbUrl,
  max: poolMax,
  ssl: pgSslConfig,
});

pool.on('error', (err) => {
  console.warn(
    '⚠️ PostgreSQL pool idle client warning:',
    SecretsVault.redactSensitiveData(err?.message || 'Pool error')
  );
});

const redis = redisUrl
  ? new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      tls: redisTlsConfig,
    })
  : new Redis({
      lazyConnect: true,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });

redis.on('error', (err) => {
  if (redisUrl) {
    console.warn(
      '⚠️ Redis connection warning (falling back to in-memory rate limiter when unavailable):',
      SecretsVault.redactSensitiveData(err.message)
    );
  }
});

if (redisUrl) {
  void redis.connect().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      '⚠️ Initial Redis connect failed (in-memory fallback active):',
      SecretsVault.redactSensitiveData(msg)
    );
  });
}

const server = buildServer({
  pool,
  redis,
  isProduction,
});

let isShuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`🛑 Received ${signal}, shutting down opensketch backend gracefully...`);

  const forceExitTimer = setTimeout(() => {
    console.error('⏱️ Graceful shutdown timed out; forcing exit.');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  stopBillingReminderJob();

  try {
    await server.close();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('⚠️ Error closing Fastify server:', SecretsVault.redactSensitiveData(msg));
  }

  try {
    await pool.end();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('⚠️ Error closing PostgreSQL pool:', SecretsVault.redactSensitiveData(msg));
  }

  try {
    if (redis.status === 'ready' || redis.status === 'connecting') {
      await redis.quit();
    } else {
      redis.disconnect();
    }
  } catch {
    redis.disconnect();
  }

  clearTimeout(forceExitTimer);
  process.exit(0);
}

process.on('SIGTERM', () => {
  void gracefulShutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void gracefulShutdown('SIGINT');
});
process.on('unhandledRejection', (reason: unknown) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error('⚠️ Unhandled promise rejection:', SecretsVault.redactSensitiveData(msg));
});

server.listen({ port, host }, (err, address) => {
  if (err) {
    console.error('Fatal error starting opensketch backend server:', SecretsVault.redactSensitiveData(err?.message || 'Startup error'));
    process.exit(1);
  }
  console.log(`🚀 opensketch Backend API (ESCORP IDS) running securely at ${address}`);
});
