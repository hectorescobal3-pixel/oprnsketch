// ==============================================================================
// OPENsketch Secrets Vault & Redaction Engine
// Enforces OWASP API3 & API8: Protects Sensitive Data & Prevents Secrets Leaks
// ==============================================================================

export interface AppSecretsConfig {
  geminiApiKey?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googlePlacesApiKey?: string;
  databaseUrl?: string;
  redisUrl?: string;
  sessionSecret?: string;
}

export class SecretsVault {
  private static readonly SENSITIVE_KEYS = [
    'gemini_api_key',
    'geminiapikey',
    'google_client_secret',
    'googleclientsecret',
    'google_client_id',
    'google_places_api_key',
    'googleplacesapikey',
    'google_service_account_json',
    'googleserviceaccountjson',
    'firebase_service_account_json',
    'firebaseserviceaccountjson',
    'database_url',
    'redis_url',
    'session_secret',
    'sessiontoken',
    'encryption_key',
    'encryptionkey',
    'password',
    'authorization',
    'cookie',
    'token',
    'secret',
    'apikey',
    'pagbank_token',
    'pagbank_sandbox_token',
    'pagbank_webhook_secret',
    'smtp_pass',
    'private_key',
    'service_account',
    'encrypted_card',
    'encryptedcard',
    'encrypted',
    'card_number',
    'cardnumber',
    'security_code',
    'securitycode',
    'cvv',
  ];

  private static readonly TAX_ID_KEYS = [
    'tax_id',
    'taxid',
    'cpf',
    'cnpj',
    'documenttaxid',
    'document_tax_id',
    'issuertaxid',
    'issuer_tax_id',
    'customertaxid',
    'customer_tax_id',
    'holderdocument',
    'holder_document',
  ];

  /**
   * Retrieves an environment variable without leaking it to logs.
   */
  public static get(key: string, defaultValue = ''): string {
    return process.env[key] || defaultValue;
  }

  /**
   * Returns a safe, partially masked version of an API key or secret for diagnostics.
   * e.g., "AIzaSyD...XXXX" (reveals only the first 6 chars and masks the rest).
   */
  public static getMasked(key: string): string {
    const value = process.env[key];
    if (!value || typeof value !== 'string') {
      return '[NOT_CONFIGURED]';
    }
    if (value.length <= 8) {
      return '****';
    }
    const prefix = value.slice(0, 6);
    return `${prefix}...${'*'.repeat(Math.min(value.length - 6, 8))}`;
  }

  private static maskTaxIdForLog(value: unknown): unknown {
    if (value === null || value === undefined) return value;
    const raw = String(value).trim();
    if (!raw || raw === 'Não informado') return raw;
    return '[REDACTED_TAX_ID]';
  }

  /**
   * Recursively sanitizes and redacts sensitive tokens, credentials, API keys, and CPF/CNPJ
   * from any object, dictionary, or string before sending in HTTP responses or writing to logs.
   */
  public static redactSensitiveData<T>(input: T): T {
    if (input === null || input === undefined) {
      return input;
    }

    if (input instanceof Date) {
      return input;
    }

    if (input instanceof Error) {
      return {
        name: input.name,
        message: this.redactSensitiveData(input.message),
      } as unknown as T;
    }

    if (typeof input === 'string') {
      let str = String(input);
      // Mask database / cache connection strings (postgresql://user:pass@host:port/db, redis://...)
      str = str.replace(
        /((?:postgres(?:ql)?|redis|mongodb):\/\/[^:]+:)([^@]+)(@)/gi,
        '$1[REDACTED_PASSWORD]$3'
      );
      // Mask Bearer tokens & PEM private keys
      str = str.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED_TOKEN]');
      str = str.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
      // Mask potential Google API keys (AIza...)
      str = str.replace(/AIza[A-Za-z0-9_-]{20,}/g, 'AIza[REDACTED_KEY]');
      // Mask JSON or key=value tax_id / cpf / cnpj / documentTaxId fields inside raw string payloads
      str = str.replace(
        /("(?:tax_id|taxId|cpf|cnpj|documentTaxId|document_tax_id|issuer_tax_id|customerTaxId)"\s*:\s*")([^"]*)(")/gi,
        (_m, prefix: string, val: string, suffix: string) =>
          val && val !== 'Não informado' ? `${prefix}[REDACTED_TAX_ID]${suffix}` : `${prefix}${val}${suffix}`
      );
      str = str.replace(
        /(\b(?:tax_id|taxId|cpf|cnpj|documentTaxId|document_tax_id|issuer_tax_id|customerTaxId)\b\s*[:=]\s*)([A-Za-z0-9./-]{6,20})/gi,
        '$1[REDACTED_TAX_ID]'
      );
      // Mask formatted CPF (000.000.000-00) and CNPJ (00.000.000/0000-00 or alphanumeric RFB 2026)
      str = str.replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '***.***.***-**');
      str = str.replace(/\b[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2}\b/g, '**.***.***/****-**');
      // Mask JSON encrypted card or secret fields inside raw string payloads
      str = str.replace(
        /("(?:encrypted|encryptedCard|encrypted_card|password|secret|token|authorization|pagbank_token|pagbank_webhook_secret|smtp_pass)"\s*:\s*")([^"]+)(")/gi,
        '$1[REDACTED_SECRET]$3'
      );
      return str as unknown as T;
    }

    if (Array.isArray(input)) {
      return input.map((item) => this.redactSensitiveData(item)) as unknown as T;
    }

    if (typeof input === 'object') {
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        const lowerKey = k.toLowerCase().replace(/[-_]/g, '');
        const isTaxId = this.TAX_ID_KEYS.some((tk) =>
          lowerKey === tk.replace(/[-_]/g, '')
        );
        const isSensitive = this.SENSITIVE_KEYS.some((sk) =>
          lowerKey.includes(sk.replace(/[-_]/g, ''))
        );

        if (isTaxId) {
          copy[k] = this.maskTaxIdForLog(v);
        } else if (isSensitive) {
          copy[k] = '[REDACTED_SECRET]';
        } else {
          copy[k] = this.redactSensitiveData(v);
        }
      }
      return copy as T;
    }

    return input;
  }

  /**
   * Asserts that no critical environment secret has been exposed in the given payload.
   * Throws an error if any known active secret is detected inside the text.
   */
  public static verifyNoSecretsLeaked(payloadText: string): boolean {
    const secretsToInspect = [
      process.env.GEMINI_API_KEY,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_PLACES_API_KEY,
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON,
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      process.env.SESSION_SECRET,
      process.env.ENCRYPTION_KEY,
      process.env.DATABASE_URL,
      process.env.REDIS_URL,
      process.env.PAGBANK_TOKEN,
      process.env.PAGBANK_SANDBOX_TOKEN,
      process.env.PAGBANK_WEBHOOK_SECRET,
      process.env.SMTP_PASS,
    ].filter(Boolean) as string[];

    for (const secret of secretsToInspect) {
      if (secret.length > 5 && payloadText.includes(secret)) {
        return false;
      }
    }
    return true;
  }
}
