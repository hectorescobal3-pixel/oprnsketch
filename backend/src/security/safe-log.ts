import { SecretsVault } from './secrets-vault';

export function getErrorMessage(err: unknown, fallback = 'Erro desconhecido'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

export function logNonFatalError(context: string, err: unknown): void {
  if (process.env.VITEST) return;
  const raw = getErrorMessage(err, 'Erro não fatal');
  const redacted = SecretsVault.redactSensitiveData(raw).slice(0, 300);
  console.warn(`[OPENsketch Warn][${context}] ${redacted}`);
}
