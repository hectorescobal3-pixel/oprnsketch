/**
 * Verificação de senha vazada usando Have I Been Pwned (HIBP) k-anonymity.
 * Envia APENAS os 5 primeiros caracteres hex do SHA-1 (nunca a senha nem o hash completo).
 * Em caso de falha de rede/timeout, opera em fail-open para não bloquear cadastros legítimos.
 */
export const MIN_SIGNUP_PASSWORD_LENGTH = 10;

async function sha1HexUpper(input: string): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const data = new TextEncoder().encode(input);
    const hashBuffer = await crypto.subtle.digest('SHA-1', data);
    const bytes = new Uint8Array(hashBuffer);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  } catch {
    return null;
  }
}

export async function isPasswordPwnedHibp(password: string): Promise<boolean> {
  const fullHash = await sha1HexUpper(password);
  if (!fullHash || fullHash.length !== 40) return false;

  const prefix = fullHash.slice(0, 5);
  const suffix = fullHash.slice(5);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      method: 'GET',
      headers: { 'Add-Padding': 'true' },
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const text = await res.text();
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const [hashSuffix, countStr] = line.split(':');
      if (hashSuffix && hashSuffix.trim().toUpperCase() === suffix) {
        const count = Number(countStr?.trim() || '0');
        return Number.isFinite(count) && count > 0;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
