import React, { useEffect, useRef, useState } from 'react';
import {
  fetchCurrentUserPlanFromBackend,
  validatePaidActivation,
} from '../services/user-plan-service';
import { formatBRL } from '../utils/formatters';
import { logClientWarning } from '../utils/safe-log';

export interface PixPaymentData {
  plan: 'essential_monthly' | 'pro_lifetime';
  amountCents: number;
  referenceId: string;
  orderId?: string;
  pixCopyPaste: string;
  pixQrCodeUrl: string | null;
  pixExpiresAt: string | null;
  pollSecret?: string | null;
}

interface PixPaymentModalProps {
  isOpen: boolean;
  data: PixPaymentData | null;
  isAnonymous?: boolean;
  onClose: () => void;
  onActivationConfirmed?: (activationToken: string, email?: string) => void;
  onManualRefresh?: () => Promise<void> | void;
}

function normalizePixEmv(raw: string | null | undefined): string {
  // Remove quebras de linha, tabs e espaços nas bordas, preservando espaços simples
  // internos exigidos pelos campos TLV do padrão EMV BR Code (nome/cidade) e CRC16.
  return String(raw || '').replace(/[\r\n\t]+/g, '').trim();
}

function trySyncDomCopy(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;

  // Tentativa A: textarea temporário na viewport (sem readonly e sem top: -9999px)
  let helperTextarea: HTMLTextAreaElement | null = null;
  try {
    helperTextarea = document.createElement('textarea');
    helperTextarea.value = text;
    helperTextarea.readOnly = false;
    helperTextarea.style.position = 'fixed';
    helperTextarea.style.top = '0';
    helperTextarea.style.left = '0';
    helperTextarea.style.width = '1px';
    helperTextarea.style.height = '1px';
    helperTextarea.style.opacity = '0';
    helperTextarea.style.pointerEvents = 'none';
    helperTextarea.style.fontSize = '16px';
    helperTextarea.style.border = '0';
    helperTextarea.style.padding = '0';
    document.body.appendChild(helperTextarea);
    helperTextarea.focus({ preventScroll: true });
    helperTextarea.select();
    helperTextarea.setSelectionRange(0, text.length);

    if (document.execCommand('copy')) {
      return true;
    }
  } catch (err: unknown) {
    logClientWarning('PixPaymentModal.syncTextareaCopy', err);
  } finally {
    if (helperTextarea && helperTextarea.parentNode) {
      helperTextarea.parentNode.removeChild(helperTextarea);
    }
  }

  // Tentativa B: fallback Range + window.getSelection() compatível com iOS Safari / WebView
  let helperSpan: HTMLSpanElement | null = null;
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  try {
    helperSpan = document.createElement('span');
    helperSpan.textContent = text;
    helperSpan.style.position = 'fixed';
    helperSpan.style.top = '0';
    helperSpan.style.left = '0';
    helperSpan.style.opacity = '0';
    helperSpan.style.pointerEvents = 'none';
    helperSpan.style.fontSize = '16px';
    const selectableStyle = helperSpan.style as CSSStyleDeclaration & { webkitUserSelect?: string };
    selectableStyle.userSelect = 'text';
    selectableStyle.webkitUserSelect = 'text';
    document.body.appendChild(helperSpan);

    const range = document.createRange();
    range.selectNodeContents(helperSpan);
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
      if (document.execCommand('copy')) {
        return true;
      }
    }
  } catch (err: unknown) {
    logClientWarning('PixPaymentModal.syncRangeCopy', err);
  } finally {
    try {
      selection?.removeAllRanges();
    } catch (err: unknown) {
      logClientWarning('PixPaymentModal.clearSelection', err);
    }
    if (helperSpan && helperSpan.parentNode) {
      helperSpan.parentNode.removeChild(helperSpan);
    }
  }

  return false;
}

function formatRemainingTime(expiresAt: string | null): string {
  if (!expiresAt) return '30:00';
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'Expirado';
  const totalSec = Math.floor(diffMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const PixPaymentModal: React.FC<PixPaymentModalProps> = ({
  isOpen,
  data,
  isAnonymous = true,
  onClose,
  onActivationConfirmed,
  onManualRefresh,
}) => {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<string>(() => formatRemainingTime(data?.pixExpiresAt || null));
  const [checking, setChecking] = useState(false);
  const [statusText, setStatusText] = useState<string>('Aguardando pagamento via PIX...');
  const [confirmed, setConfirmed] = useState(false);
  const pixTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isOpen || !data) return;
    setCopied(false);
    setCopyError(null);
    setConfirmed(false);
    setStatusText('Aguardando pagamento via PIX...');
    setCountdown(formatRemainingTime(data.pixExpiresAt));

    const timer = setInterval(() => {
      setCountdown(formatRemainingTime(data.pixExpiresAt));
    }, 1000);
    return () => {
      clearInterval(timer);
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
        copyTimeoutRef.current = null;
      }
    };
  }, [isOpen, data]);

  useEffect(() => {
    if (!isOpen || !data?.referenceId || confirmed) return;

    let cancelled = false;
    let confirmRedirectTimer: number | null = null;
    const checkStatus = async () => {
      try {
        if (isAnonymous) {
          const res = await validatePaidActivation({
            ref: data.referenceId,
            pollSecret: data.pollSecret,
          });
          if (!cancelled && res.valid && res.activationToken) {
            setConfirmed(true);
            setStatusText('Pagamento confirmado! Liberando criação da sua conta...');
            confirmRedirectTimer = window.setTimeout(() => {
              onActivationConfirmed?.(res.activationToken!, res.email);
            }, 900);
          }
        } else {
          const doc = await fetchCurrentUserPlanFromBackend();
          if (
            !cancelled &&
            doc &&
            doc.planStatus === 'active' &&
            (doc.plan === data.plan || doc.plan === 'pro_lifetime')
          ) {
            setConfirmed(true);
            setStatusText('Pagamento confirmado! Seus módulos foram liberados.');
            confirmRedirectTimer = window.setTimeout(() => {
              void onManualRefresh?.();
            }, 900);
          }
        }
      } catch (err: unknown) {
        logClientWarning('PixPaymentModal.pollStatus', err);
      }
    };

    const poll = setInterval(checkStatus, isAnonymous ? 4000 : 5000);
    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void checkStatus();
      }
    };
    const handleWindowFocus = () => {
      void checkStatus();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleWindowFocus);
    }
    return () => {
      cancelled = true;
      clearInterval(poll);
      if (confirmRedirectTimer !== null) {
        window.clearTimeout(confirmRedirectTimer);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleWindowFocus);
      }
    };
  }, [isOpen, data?.referenceId, data?.plan, isAnonymous, confirmed, onActivationConfirmed, onManualRefresh]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !data) return null;

  const planTitle =
    data.plan === 'pro_lifetime' ? 'Plano Completo Vitalício' : 'Plano Essencial Mensal';
  const amountFormatted = formatBRL(data.amountCents / 100);
  const cleanPixCode = normalizePixEmv(data.pixCopyPaste);

  const handleCopyPix = async () => {
    setCopyError(null);
    if (!cleanPixCode) {
      setCopied(false);
      setCopyError('Código PIX indisponível no momento.');
      return;
    }

    const markCopied = () => {
      setCopied(true);
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimeoutRef.current = null;
      }, 3000);
    };

    const clipboardPromise =
      typeof navigator !== 'undefined' && navigator.clipboard?.writeText
        ? navigator.clipboard.writeText(cleanPixCode)
        : null;

    if (clipboardPromise) {
      // Executa o fallback síncrono dentro do mesmo gesto de toque antes do await
      const syncCopied = trySyncDomCopy(cleanPixCode);
      try {
        await clipboardPromise;
        markCopied();
        return;
      } catch (err: unknown) {
        logClientWarning('PixPaymentModal.clipboardWriteText', err);
        if (syncCopied) {
          markCopied();
          return;
        }
      }
    } else if (trySyncDomCopy(cleanPixCode)) {
      markCopied();
      return;
    }

    setCopied(false);
    pixTextareaRef.current?.focus();
    pixTextareaRef.current?.select();
    pixTextareaRef.current?.setSelectionRange(0, cleanPixCode.length);
    setCopyError('Não foi possível copiar automaticamente. Selecione o código acima para copiar.');
  };

  const handleVerifyNow = async () => {
    setChecking(true);
    try {
      if (isAnonymous) {
        const res = await validatePaidActivation({ ref: data.referenceId });
        if (res.valid && res.activationToken) {
          setConfirmed(true);
          setStatusText('Pagamento confirmado! Liberando criação da sua conta...');
          onActivationConfirmed?.(res.activationToken, res.email);
          return;
        }
        setStatusText('Pagamento ainda não compensado. Se acabou de pagar, aguarde alguns segundos.');
      } else {
        const doc = await fetchCurrentUserPlanFromBackend();
        if (
          doc &&
          doc.planStatus === 'active' &&
          (doc.plan === data.plan || doc.plan === 'pro_lifetime')
        ) {
          setConfirmed(true);
          setStatusText('Pagamento confirmado! Seus módulos foram liberados.');
          await onManualRefresh?.();
          return;
        }
        setStatusText('Pagamento ainda não compensado. Se acabou de pagar, aguarde alguns segundos.');
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(5, 7, 10, 0.84)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 3500,
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        className="responsive-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pix-modal-title"
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: '#11151C',
          border: '1px solid #3B5B78',
          borderRadius: '18px',
          maxWidth: '480px',
          width: '100%',
          maxHeight: '92vh',
          overflowY: 'auto',
          padding: '26px',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.8)',
          color: '#F8FAFC',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px',
            marginBottom: '18px',
          }}
        >
          <div>
            <div
              style={{
                display: 'inline-block',
                fontSize: '11px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: '#93C5FD',
                backgroundColor: 'rgba(59, 91, 120, 0.25)',
                border: '1px solid #3B5B78',
                padding: '3px 10px',
                borderRadius: '999px',
                marginBottom: '8px',
              }}
            >
              Pagamento PIX • PagBank
            </div>
            <h2 id="pix-modal-title" style={{ margin: 0, fontSize: '20px', fontWeight: 700, color: '#F8FAFC' }}>
              {planTitle}
            </h2>
            <div style={{ marginTop: '4px', fontSize: '14px', color: '#94A3B8' }}>
              Valor: <strong style={{ color: '#F8FAFC', fontSize: '16px' }}>{amountFormatted}</strong>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            style={{
              background: '#1C1E22',
              border: '1px solid #2D3540',
              color: '#94A3B8',
              borderRadius: '8px',
              width: '34px',
              height: '34px',
              cursor: 'pointer',
              fontSize: '16px',
              flexShrink: 0,
            }}
          >
            ✕
          </button>
        </div>

        {/* Countdown */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 14px',
            borderRadius: '10px',
            backgroundColor: '#0B0E13',
            border: '1px solid #272C34',
            marginBottom: '18px',
            fontSize: '13px',
          }}
        >
          <span style={{ color: '#94A3B8' }}>Expira em</span>
          <strong
            style={{
              color: countdown === 'Expirado' ? '#F87171' : '#93C5FD',
              fontVariantNumeric: 'tabular-nums',
              fontSize: '14px',
            }}
          >
            {countdown}
          </strong>
        </div>

        {/* QR Code */}
        {data.pixQrCodeUrl && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              marginBottom: '18px',
            }}
          >
            <div
              style={{
                backgroundColor: '#FFFFFF',
                padding: '12px',
                borderRadius: '14px',
                border: '2px solid #3B5B78',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
              }}
            >
              <img
                src={data.pixQrCodeUrl}
                alt="QR Code PIX PagBank"
                style={{ width: '196px', maxWidth: '100%', height: 'auto', display: 'block' }}
              />
            </div>
            <span style={{ marginTop: '8px', fontSize: '12px', color: '#94A3B8' }}>
              Aponte a câmera do app do seu banco para o QR Code
            </span>
          </div>
        )}

        {/* Copia e Cola */}
        <div style={{ marginBottom: '18px' }}>
          <label
            style={{
              display: 'block',
              fontSize: '12px',
              fontWeight: 600,
              color: '#CBD5E1',
              marginBottom: '6px',
            }}
          >
            Código PIX Copia e Cola
          </label>
          <textarea
            ref={pixTextareaRef}
            readOnly
            value={cleanPixCode}
            rows={3}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            onClick={(e) => {
              e.currentTarget.select();
              e.currentTarget.setSelectionRange(0, cleanPixCode.length);
            }}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              backgroundColor: '#090B0E',
              border: '1px solid #2D3540',
              borderRadius: '10px',
              padding: '10px 12px',
              color: '#E2E8F0',
              fontSize: '12px',
              fontFamily: 'monospace',
              wordBreak: 'break-all',
              resize: 'none',
              marginBottom: '10px',
            }}
          />
          <button
            type="button"
            onClick={handleCopyPix}
            style={{
              width: '100%',
              padding: '12px',
              borderRadius: '10px',
              border: '1px solid #4A7296',
              backgroundColor: copied ? '#166534' : '#2C4863',
              color: '#FFFFFF',
              fontSize: '14px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {copied ? '✓ Código PIX copiado!' : 'Copiar Código PIX'}
          </button>
          {copyError && (
            <div style={{ marginTop: '8px', fontSize: '12px', color: '#FCA5A5', lineHeight: 1.4 }}>
              {copyError}
            </div>
          )}
        </div>

        {/* Status & Manual Verification */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: '10px',
            backgroundColor: confirmed ? 'rgba(22, 101, 52, 0.25)' : 'rgba(59, 91, 120, 0.16)',
            border: `1px solid ${confirmed ? '#22C55E' : '#2E475F'}`,
            fontSize: '13px',
            color: '#E2E8F0',
            marginBottom: '14px',
            lineHeight: 1.5,
          }}
        >
          {statusText}
        </div>

        {!confirmed && (
          <button
            type="button"
            disabled={checking}
            onClick={handleVerifyNow}
            style={{
              width: '100%',
              padding: '11px',
              borderRadius: '10px',
              border: '1px solid #2D3540',
              backgroundColor: '#1C1E22',
              color: '#CBD5E1',
              fontSize: '13px',
              fontWeight: 600,
              cursor: checking ? 'wait' : 'pointer',
            }}
          >
            {checking ? 'Verificando pagamento...' : 'Já paguei — Verificar status'}
          </button>
        )}
      </div>
    </div>
  );
};
