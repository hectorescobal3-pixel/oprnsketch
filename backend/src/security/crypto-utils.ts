import crypto from 'crypto';
import { logNonFatalError } from './safe-log';

/**
 * Computes a deterministic SHA-256 hex digest for storing high-entropy tokens
 * (session IDs, activation tokens) without keeping plaintext secrets at rest.
 */
export function hashTokenSha256(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

let warnedMissingFieldKey = false;

function getEncryptionKey(): Buffer | null {
  const raw = (
    process.env.FIELD_ENCRYPTION_KEY ||
    process.env.ENCRYPTION_KEY ||
    process.env.SESSION_SECRET ||
    ''
  ).trim();
  if (!raw) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FIELD_ENCRYPTION_KEY_NOT_CONFIGURED');
    }
    if (!warnedMissingFieldKey) {
      warnedMissingFieldKey = true;
      console.warn(
        '[OPENsketch Security] FIELD_ENCRYPTION_KEY não configurada em desenvolvimento local; campos sensíveis permanecerão sem cifra AES-256-GCM até configurar FIELD_ENCRYPTION_KEY.'
      );
    }
    return null;
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

/**
 * Encrypts sensitive string fields (e.g. CPF/CNPJ, RG) using AES-256-GCM.
 */
export function encryptSensitiveField(plaintext: string): string {
  if (!plaintext) return '';
  if (plaintext.startsWith('enc:v1:')) return plaintext;
  const key = getEncryptionKey();
  if (!key) return plaintext;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts AES-256-GCM encrypted fields while remaining backwards-compatible
 * with legacy plaintext records.
 */
export function decryptSensitiveField(payload: string): string {
  if (!payload) return '';
  if (!payload.startsWith('enc:v1:')) return payload;
  try {
    const parts = payload.split(':');
    if (parts.length !== 5) return '';
    const [, , ivB64, tagB64, dataB64] = parts;
    const key = getEncryptionKey();
    if (!key) return '';
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch (err: unknown) {
    logNonFatalError('CryptoUtils.decryptSensitiveField', err);
    return '';
  }
}

export function encryptClientSensitiveFields<T extends { documentTaxId?: string; rg?: string }>(
  record: T
): T {
  return {
    ...record,
    ...(record.documentTaxId && record.documentTaxId !== 'Não informado'
      ? { documentTaxId: encryptSensitiveField(record.documentTaxId) }
      : {}),
    ...(record.rg ? { rg: encryptSensitiveField(record.rg) } : {}),
  };
}

export function decryptClientSensitiveFields<T extends { documentTaxId?: string; rg?: string }>(
  record: T
): T {
  return {
    ...record,
    ...(record.documentTaxId ? { documentTaxId: decryptSensitiveField(record.documentTaxId) } : {}),
    ...(record.rg ? { rg: decryptSensitiveField(record.rg) } : {}),
  };
}
