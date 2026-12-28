import { GoogleAuth } from 'google-auth-library';

const DATASTORE_SCOPES = [
  'https://www.googleapis.com/auth/datastore',
  'https://www.googleapis.com/auth/identitytoolkit',
];

function parseServiceAccountCredentials(raw: string): Record<string, unknown> | null {
  let candidate = raw.trim();
  if (!candidate) return null;

  // Remove aspas externas acidentais ao colar em painéis PaaS (ex.: Render)
  if (
    (candidate.startsWith("'") && candidate.endsWith("'")) ||
    (candidate.startsWith('"') && candidate.endsWith('"') && !candidate.startsWith('{"'))
  ) {
    candidate = candidate.slice(1, -1).trim();
  }

  // Suporta JSON em base64 (caso o operador codifique a chave para evitar quebra de linhas)
  if (!candidate.startsWith('{')) {
    try {
      const decoded = Buffer.from(candidate, 'base64').toString('utf8').trim();
      if (decoded.startsWith('{')) {
        candidate = decoded;
      }
    } catch {
      // mantém candidate original
    }
  }

  const parsed = JSON.parse(candidate) as Record<string, unknown>;
  if (typeof parsed.private_key === 'string') {
    parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  }
  return parsed;
}

let cachedCredentialsValid: boolean | null = null;

/**
 * Informa de forma segura (sem expor segredos) se há credenciais de conta de serviço
 * configuradas e válidas no ambiente (para /health).
 */
export function isFirestoreCredentialsConfigured(): boolean {
  if (cachedCredentialsValid !== null) return cachedCredentialsValid;
  const rawJson = (
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON ||
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    ''
  ).trim();
  if (rawJson) {
    try {
      const creds = parseServiceAccountCredentials(rawJson);
      cachedCredentialsValid = Boolean(creds && typeof creds.client_email === 'string' && typeof creds.private_key === 'string');
      return cachedCredentialsValid;
    } catch {
      cachedCredentialsValid = false;
      return false;
    }
  }
  cachedCredentialsValid = Boolean((process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim());
  return cachedCredentialsValid;
}

/**
 * Cria cliente GoogleAuth para Firestore REST API com suporte a:
 * - Render / PaaS externos via variável `GOOGLE_SERVICE_ACCOUNT_JSON` (ou `FIREBASE_SERVICE_ACCOUNT_JSON`), JSON puro ou Base64
 * - Arquivo local via `GOOGLE_APPLICATION_CREDENTIALS` ou ADC do GCP
 */
export function createFirestoreGoogleAuth(): GoogleAuth {
  const rawJson = (
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON ||
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    ''
  ).trim();

  if (rawJson) {
    try {
      const credentials = parseServiceAccountCredentials(rawJson);
      if (credentials) {
        cachedCredentialsValid = Boolean(
          typeof credentials.client_email === 'string' && typeof credentials.private_key === 'string'
        );
        return new GoogleAuth({
          credentials,
          scopes: DATASTORE_SCOPES,
        });
      }
    } catch (err) {
      cachedCredentialsValid = false;
      console.warn(
        '[GoogleAuth] Falha ao interpretar GOOGLE_SERVICE_ACCOUNT_JSON; usando ADC padrão:',
        (err as Error)?.message || err
      );
    }
  }

  return new GoogleAuth({
    scopes: DATASTORE_SCOPES,
  });
}
