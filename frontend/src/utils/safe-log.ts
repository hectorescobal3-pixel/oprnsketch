function redactClientSecrets(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, 'AIza***REDACTED***')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***REDACTED***')
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '***.***.***-**')
    .replace(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, '**.***.***/****-**')
    .replace(/([a-zA-Z0-9._%+-])[a-zA-Z0-9._%+-]*@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g, '$1***@$2')
    .replace(/(\b(?:cpf|cnpj|rg|address|endereco)\b\s*[:=]\s*)([^\s,;]+)/gi, '$1[REDACTED]');
}

export interface ErrorLike {
  code?: string | number;
  message?: string;
  name?: string;
}

export function asErrorLike(err: unknown): ErrorLike {
  if (typeof err === 'object' && err !== null) {
    const obj = err as { code?: unknown; message?: unknown; name?: unknown };
    return {
      code: typeof obj.code === 'string' || typeof obj.code === 'number' ? obj.code : undefined,
      message: typeof obj.message === 'string' ? obj.message : undefined,
      name: typeof obj.name === 'string' ? obj.name : undefined,
    };
  }
  return {};
}

export function getErrorMessage(err: unknown, fallback = 'Erro inesperado'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

export function logClientWarning(context: string, err: unknown): void {
  const safeMsg = redactClientSecrets(getErrorMessage(err)).slice(0, 240);
  console.warn(`[OPENsketch][${context}] ${safeMsg}`);
}
