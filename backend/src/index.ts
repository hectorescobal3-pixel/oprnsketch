// ==============================================================================
// OPENsketch Backend Server Entry Point
// ==============================================================================

import dotenv from 'dotenv';
dotenv.config();

import { buildServer, validateProductionEnv } from './server';
import { SecretsVault } from './security/secrets-vault';
import { Pool } from 'pg';
import Redis from 'ioredis';

const isProduction = process.env.NODE_ENV === 'production';
if (isProduction) {
  validateProductionEnv();
}

const port = parseInt(process.env.PORT || '3001', 10);
const host = process.env.HOST || '0.0.0.0';

const customCaCert = (process.env.DB_SSL_CA || process.env.TLS_CA_CERT || '').replace(/\\n/g, '\n').trim();
const pgSslConfig = isProduction
  ? {
      rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
      ...(customCaCert ? { ca: customCaCert } : {}),
    }
  : undefined;
const redisTlsConfig =
  isProduction && process.env.REDIS_URL?.startsWith('rediss://')
    ? {
        rejectUnauthorized: process.env.REDIS_SSL_REJECT_UNAUTHORIZED !== 'false',
        ...(customCaCert ? { ca: customCaCert } : {}),
      }
    : undefined;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/opensketch_db',
  max: 20,
  ssl: pgSslConfig,
});

const redis = process.env.REDIS_URL
  ? new Redis(process.env.REDIS_URL, {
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
  if (process.env.REDIS_URL) {
    console.warn('⚠️ Redis connection warning (falling back to in-memory rate limiter when unavailable):', SecretsVault.redactSensitiveData(err.message));
  }
});

const server = buildServer({
  pool,
  redis,
  isProduction,
});

server.listen({ port, host }, (err, address) => {
  if (err) {
    console.error('Fatal error starting opensketch backend server:', SecretsVault.redactSensitiveData(err?.message || 'Startup error'));
    process.exit(1);
  }
  console.log(`🚀 opensketch Backend API (ESCORP IDS) running securely at ${address}`);
});
