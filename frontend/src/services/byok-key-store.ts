import { logClientWarning } from '../utils/safe-log';
const STORAGE_KEY = 'opensketch_user_gemini_key';

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch (err: unknown) {
    logClientWarning('byokKeyStore.storage', err);
  }
  return null;
}

function purgeLegacyLocalStorageKey(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch (err: unknown) {
    logClientWarning('byokKeyStore.storage', err);
  }
}

/**
 * Lê a chave BYOK do Google Gemini armazenada apenas na sessão atual da aba (`sessionStorage`).
 * Limpa automaticamente qualquer resquício legado gravado em `localStorage`.
 */
export function getByokGeminiKey(): string {
  purgeLegacyLocalStorageKey();
  const store = getSessionStorageSafe();
  if (!store) return '';
  try {
    return store.getItem(STORAGE_KEY)?.trim() || '';
  } catch (err: unknown) {
    logClientWarning('byokKeyStore.get', err);
    return '';
  }
}

export function hasByokGeminiKey(): boolean {
  return Boolean(getByokGeminiKey());
}

export function setByokGeminiKey(apiKey: string): void {
  purgeLegacyLocalStorageKey();
  const store = getSessionStorageSafe();
  if (!store) {
    throw new Error('sessionStorage indisponível');
  }
  store.setItem(STORAGE_KEY, apiKey.trim());
}

export function clearByokGeminiKey(): void {
  purgeLegacyLocalStorageKey();
  const store = getSessionStorageSafe();
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEY);
  } catch (err: unknown) {
    logClientWarning('byokKeyStore.clear', err);
  }
}
