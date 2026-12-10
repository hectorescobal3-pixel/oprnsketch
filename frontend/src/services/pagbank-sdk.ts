declare global {
  interface Window {
    PagSeguro?: {
      encryptCard: (params: {
        publicKey: string;
        holder: string;
        number: string;
        expMonth: string;
        expYear: string;
        securityCode: string;
      }) => {
        encryptedCard?: string;
        hasErrors?: boolean;
        errors?: Array<{ code?: string; message?: string }>;
      };
    };
  }
}

export interface CardInputForEncryption {
  holder: string;
  number: string;
  expMonth: string;
  expYear: string;
  securityCode: string;
  publicKey?: string;
}

export function getPagBankPublicKey(): string {
  const env = (typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env) || {};
  return String(env.VITE_PAGBANK_PUBLIC_KEY || env.VITE_PAGBANK_SANDBOX_PUBLIC_KEY || '').trim();
}

export function encryptCardWithPagBankSdk(input: CardInputForEncryption): {
  encryptedCard: string;
  holderName: string;
} {
  if (typeof window === 'undefined' || !window.PagSeguro?.encryptCard) {
    throw new Error('SDK oficial do PagBank ainda não foi carregado. Recarregue a página e tente novamente.');
  }
  const publicKey = (input.publicKey || getPagBankPublicKey()).trim();
  if (!publicKey) {
    throw new Error('Chave Pública do PagBank (VITE_PAGBANK_PUBLIC_KEY) não configurada.');
  }

  const cleanNumber = input.number.replace(/\D/g, '');
  const cleanHolder = input.holder.trim();
  const cleanMonth = input.expMonth.replace(/\D/g, '').padStart(2, '0').slice(0, 2);
  const rawYear = input.expYear.replace(/\D/g, '');
  const cleanYear = rawYear.length === 2 ? `20${rawYear}` : rawYear.slice(0, 4);
  const cleanCvv = input.securityCode.replace(/\D/g, '');

  if (cleanHolder.length < 2) {
    throw new Error('Informe o nome completo impresso no cartão.');
  }
  if (cleanNumber.length < 13 || cleanNumber.length > 19) {
    throw new Error('Número de cartão inválido. Verifique os dígitos informados.');
  }
  const monthNum = Number.parseInt(cleanMonth, 10);
  const yearNum = Number.parseInt(cleanYear, 10);
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  if (!Number.isFinite(monthNum) || monthNum < 1 || monthNum > 12) {
    throw new Error('Mês de validade do cartão inválido.');
  }
  if (cleanYear.length !== 4 || !Number.isFinite(yearNum) || yearNum < currentYear || (yearNum === currentYear && monthNum < currentMonth)) {
    throw new Error('Cartão com validade expirada ou ano inválido.');
  }
  if (cleanCvv.length < 3 || cleanCvv.length > 4) {
    throw new Error('CVV inválido. Informe 3 ou 4 dígitos.');
  }

  const result = window.PagSeguro.encryptCard({
    publicKey,
    holder: cleanHolder,
    number: cleanNumber,
    expMonth: cleanMonth,
    expYear: cleanYear,
    securityCode: cleanCvv,
  });

  if (result?.hasErrors || !result?.encryptedCard) {
    const firstMsg = result?.errors?.[0]?.message || 'Dados do cartão inválidos para criptografia.';
    throw new Error(firstMsg);
  }

  return {
    encryptedCard: result.encryptedCard,
    holderName: cleanHolder,
  };
}
