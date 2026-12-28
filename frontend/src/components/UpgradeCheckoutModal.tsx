import React, { useEffect, useState } from 'react';
import { startUnifiedPagBankCheckout, SubscriptionPlan } from '../services/user-plan-service';
import { encryptCardWithPagBankSdk } from '../services/pagbank-sdk';
import { PixPaymentModal, PixPaymentData } from './PixPaymentModal';
import { toFriendlyNetworkErrorMessage } from '../utils/safe-log';

interface UpgradeCheckoutModalProps {
  isOpen: boolean;
  currentPlan: SubscriptionPlan;
  initialHighlightPlan?: 'essential_monthly' | 'pro_lifetime';
  lockedFeatureName?: string | null;
  userName?: string;
  isAnonymous?: boolean;
  onClose: () => void;
  onActivationConfirmed?: (activationToken: string, email?: string) => void;
}

export const UpgradeCheckoutModal: React.FC<UpgradeCheckoutModalProps> = ({
  isOpen,
  currentPlan,
  initialHighlightPlan = 'pro_lifetime',
  lockedFeatureName,
  userName,
  isAnonymous = false,
  onClose,
  onActivationConfirmed,
}) => {
  const [loadingPlan, setLoadingPlan] = useState<'essential_monthly' | 'pro_lifetime' | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [pixData, setPixData] = useState<PixPaymentData | null>(null);
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerName, setCustomerName] = useState(userName || '');
  const [customerCpf, setCustomerCpf] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'PIX' | 'CREDIT_CARD'>('PIX');
  const [cardHolder, setCardHolder] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [cardExpMonth, setCardExpMonth] = useState('');
  const [cardExpYear, setCardExpYear] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [installments, setInstallments] = useState(1);
  const [invalidFields, setInvalidFields] = useState<Record<string, boolean>>({});

  const formatCpfOrCnpj = (value: string): string => {
    const d = value.replace(/\D/g, '').slice(0, 14);
    if (d.length <= 11) {
      return d
        .replace(/^(\d{3})(\d)/, '$1.$2')
        .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
        .replace(/\.(\d{3})(\d)/, '.$1-$2');
    }
    return d
      .replace(/^(\d{2})(\d)/, '$1.$2')
      .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/\.(\d{3})(\d)/, '.$1/$2')
      .replace(/(\d{4})(\d)/, '$1-$2');
  };

  useEffect(() => {
    if (!isOpen) {
      setPixData(null);
      setStatusMessage(null);
      setInvalidFields({});
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || pixData) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && loadingPlan === null) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, pixData, loadingPlan, onClose]);

  if (!isOpen) return null;

  const handleCheckout = async (plan: 'essential_monthly' | 'pro_lifetime') => {
    const cleanCpf = customerCpf.replace(/\D/g, '');
    const cleanEmail = customerEmail.trim().toLowerCase();
    const cleanName = (customerName || userName || '').trim();

    const nextInvalid: Record<string, boolean> = {};
    if (isAnonymous && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      nextInvalid.email = true;
    }
    if (cleanCpf.length !== 11 && cleanCpf.length !== 14) {
      nextInvalid.cpf = true;
    }

    const effectiveMethod = paymentMethod;
    if (effectiveMethod === 'CREDIT_CARD') {
      if (!cardHolder.trim()) nextInvalid.cardHolder = true;
      if (cardNumber.replace(/\D/g, '').length < 13) nextInvalid.cardNumber = true;
      if (cardExpMonth.replace(/\D/g, '').length !== 2) nextInvalid.cardExpMonth = true;
      if (cardExpYear.replace(/\D/g, '').length !== 4) nextInvalid.cardExpYear = true;
      if (cardCvv.replace(/\D/g, '').length < 3) nextInvalid.cardCvv = true;
    }

    if (Object.keys(nextInvalid).length > 0) {
      setInvalidFields(nextInvalid);
      if (nextInvalid.email) {
        setStatusMessage('Informe um e-mail válido para receber a confirmação e liberar seu acesso.');
      } else if (nextInvalid.cpf) {
        setStatusMessage('Informe seu CPF (11 dígitos) ou CNPJ (14 dígitos) para emitir a cobrança no PagBank.');
      } else {
        setStatusMessage('Preencha corretamente todos os campos destacados do cartão de crédito para continuar.');
      }
      return;
    }

    setInvalidFields({});
    setLoadingPlan(plan);
    setStatusMessage(null);
    setPixData(null);
    try {
      let result;
      if (effectiveMethod === 'CREDIT_CARD') {
        const encrypted = encryptCardWithPagBankSdk({
          holder: cardHolder,
          number: cardNumber,
          expMonth: cardExpMonth,
          expYear: cardExpYear,
          securityCode: cardCvv,
        });
        const effectiveInstallments = plan === 'essential_monthly' ? 1 : installments;
        result = await startUnifiedPagBankCheckout(plan, {
          name: cleanName || undefined,
          email: isAnonymous ? cleanEmail : undefined,
          cpf: cleanCpf,
          paymentMethod: 'CREDIT_CARD',
          encryptedCard: encrypted.encryptedCard,
          cardHolderName: encrypted.holderName,
          installments: effectiveInstallments,
        });
        setCardNumber('');
        setCardCvv('');
      } else {
        result = await startUnifiedPagBankCheckout(plan, {
          name: cleanName || undefined,
          email: isAnonymous ? cleanEmail : undefined,
          cpf: cleanCpf,
          paymentMethod: 'PIX',
        });
      }
      if (result.mode === 'pagbank_card') {
        const st = String(result.chargeStatus || '').toUpperCase();
        if (result.activated) {
          if (result.isAnonymous && result.activationToken && onActivationConfirmed) {
            onActivationConfirmed(result.activationToken, cleanEmail);
            return;
          }
          setStatusMessage('✓ Pagamento no Cartão de Crédito aprovado! Seus módulos foram liberados.');
          setTimeout(() => onClose(), 900);
        } else if (st === 'DECLINED' || st === 'CANCELED') {
          setStatusMessage(
            result.message || 'Pagamento no cartão recusado ou cancelado. Verifique os dados ou tente via PIX.'
          );
        } else {
          setStatusMessage(
            result.message ||
              `Cobrança registrada (${st || 'EM PROCESSAMENTO'}). Aguardando confirmação do PagBank.`
          );
        }
      } else if (result.pixCopyPaste) {
        if (result.isAnonymous && typeof sessionStorage !== 'undefined') {
          try {
            sessionStorage.setItem(
              'opensketch_pending_pix_checkout',
              JSON.stringify({
                referenceId: result.referenceId,
                pollSecret: result.pollSecret || null,
                email: cleanEmail,
                plan: result.plan,
                createdAt: Date.now(),
              })
            );
          } catch {
            // Ignorar erro de storage em navegação privada
          }
        }
        setPixData({
          plan: result.plan,
          amountCents: result.amountCents,
          referenceId: result.referenceId,
          orderId: result.orderId || result.checkoutId,
          pixCopyPaste: result.pixCopyPaste,
          pixQrCodeUrl: result.pixQrCodeUrl || null,
          pixExpiresAt: result.pixExpiresAt || null,
          pollSecret: result.pollSecret || null,
        });
      } else if (result.checkoutUrl) {
        window.open(result.checkoutUrl, '_blank', 'noopener,noreferrer');
        setStatusMessage(
          'Checkout PagBank aberto em nova aba. Assim que o pagamento for confirmado, seus módulos serão destravados automaticamente aqui na tela.'
        );
      } else {
        setStatusMessage(
          result.message ||
            'Não foi possível gerar a cobrança PIX no PagBank. Tente novamente em instantes.'
        );
      }
    } catch (rawErr: unknown) {
      setStatusMessage(
        toFriendlyNetworkErrorMessage(rawErr, 'Erro ao iniciar checkout PagBank.')
      );
    } finally {
      setLoadingPlan(null);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.78)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 3200,
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        className="responsive-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-modal-title"
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: '#11151C',
          border: '1px solid #3B5B78',
          borderRadius: '18px',
          maxWidth: '840px',
          width: '100%',
          maxHeight: '90vh',
          overflowY: 'auto',
          padding: '28px',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.75)',
          color: '#F8FAFC',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px', marginBottom: '20px' }}>
          <div>
            <div style={{ fontSize: '11px', fontWeight: 700, color: '#4A7296', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '6px' }}>
              Desbloquear Recursos • Pagamento Seguro PagBank
            </div>
            <h2 id="upgrade-modal-title" style={{ margin: '0 0 6px 0', fontSize: '22px', fontWeight: 800, color: '#F8FAFC' }}>
              {lockedFeatureName === 'Mais consultas no Copiloto IA'
                ? 'Libere mais consultas no Copiloto IA'
                : lockedFeatureName
                ? `Libere "${lockedFeatureName}" agora`
                : 'Escolha seu plano no opensketch'}
            </h2>
            <p style={{ margin: 0, fontSize: '14px', color: '#94A3B8', lineHeight: 1.5 }}>
              Plano atual: <strong style={{ color: '#F8FAFC' }}>{currentPlan === 'free' ? 'Gratuito (Meu Trabalho Base)' : currentPlan === 'essential_monthly' ? 'Essencial Mensal' : 'Completo Vitalício'}</strong>. Assim que o pagamento for confirmado, os cadeados abrem em tempo real.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar modal de upgrade"
            style={{
              backgroundColor: '#1E252F',
              border: '1px solid #334155',
              color: '#F8FAFC',
              borderRadius: '8px',
              width: '34px',
              height: '34px',
              cursor: 'pointer',
              fontSize: '16px',
            }}
          >
            ✕
          </button>
        </div>

        {statusMessage && (
          <div
            style={{
              marginBottom: '18px',
              padding: '12px 14px',
              borderRadius: '10px',
              backgroundColor: 'rgba(59, 91, 120, 0.22)',
              border: '1px solid #4A7296',
              color: '#F8FAFC',
              fontSize: '13px',
              lineHeight: 1.5,
            }}
          >
            <div>{statusMessage}</div>
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
          {isAnonymous && (
            <>
              <div style={{ flex: '1 1 220px' }}>
                <label
                  style={{
                    display: 'block',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#CBD5E1',
                    marginBottom: '6px',
                  }}
                >
                  E-mail para acesso *
                </label>
                <input
                  type="email"
                  value={customerEmail}
                  onChange={(e) => {
                    setCustomerEmail(e.target.value);
                    if (invalidFields.email) setInvalidFields((prev) => ({ ...prev, email: false }));
                  }}
                  placeholder="seu@email.com"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: `1px solid ${invalidFields.email ? '#EF4444' : '#334155'}`,
                    backgroundColor: '#090B0E',
                    color: '#F8FAFC',
                    fontSize: '13.5px',
                  }}
                />
              </div>
              <div style={{ flex: '1 1 180px' }}>
                <label
                  style={{
                    display: 'block',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#CBD5E1',
                    marginBottom: '6px',
                  }}
                >
                  Nome completo (opcional)
                </label>
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Seu nome"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid #334155',
                    backgroundColor: '#090B0E',
                    color: '#F8FAFC',
                    fontSize: '13.5px',
                  }}
                />
              </div>
            </>
          )}
          <div style={{ flex: '1 1 200px', maxWidth: isAnonymous ? undefined : '280px' }}>
            <label
              style={{
                display: 'block',
                fontSize: '12px',
                fontWeight: 600,
                color: '#CBD5E1',
                marginBottom: '6px',
              }}
            >
              CPF ou CNPJ do pagador *
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={customerCpf}
              onChange={(e) => {
                setCustomerCpf(formatCpfOrCnpj(e.target.value));
                if (invalidFields.cpf) setInvalidFields((prev) => ({ ...prev, cpf: false }));
              }}
              placeholder="000.000.000-00"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px 12px',
                borderRadius: '8px',
                border: `1px solid ${invalidFields.cpf ? '#EF4444' : '#334155'}`,
                backgroundColor: '#090B0E',
                color: '#F8FAFC',
                fontSize: '13.5px',
              }}
            />
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setPaymentMethod('PIX')}
            style={{
              padding: '8px 14px',
              borderRadius: '8px',
              border: paymentMethod === 'PIX' ? '1px solid #10B981' : '1px solid #2A2F38',
              backgroundColor: paymentMethod === 'PIX' ? 'rgba(16, 185, 129, 0.14)' : '#090B0E',
              color: '#F8FAFC',
              fontSize: '12.5px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            PIX (Aprovação Imediata)
          </button>
          <button
            type="button"
            onClick={() => setPaymentMethod('CREDIT_CARD')}
            style={{
              padding: '8px 14px',
              borderRadius: '8px',
              border: paymentMethod === 'CREDIT_CARD' ? '1px solid #4A7296' : '1px solid #2A2F38',
              backgroundColor: paymentMethod === 'CREDIT_CARD' ? 'rgba(74, 114, 150, 0.2)' : '#090B0E',
              color: '#F8FAFC',
              fontSize: '12.5px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Cartão de Crédito (SDK Criptografado)
          </button>
        </div>

        {paymentMethod === 'CREDIT_CARD' && (
          <div
            style={{
              marginBottom: '18px',
              padding: '14px',
              borderRadius: '12px',
              backgroundColor: '#090B0E',
              border: '1px solid #2A2F38',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))',
              gap: '10px',
            }}
          >
            <input
              type="text"
              aria-label="Nome impresso no cartão"
              placeholder="Nome impresso no cartão"
              value={cardHolder}
              onChange={(e) => {
                setCardHolder(e.target.value);
                if (invalidFields.cardHolder) setInvalidFields((prev) => ({ ...prev, cardHolder: false }));
              }}
              style={{ padding: '9px 11px', borderRadius: '8px', border: `1px solid ${invalidFields.cardHolder ? '#EF4444' : '#2A2F38'}`, backgroundColor: '#11151C', color: '#F8FAFC', fontSize: '13px' }}
            />
            <input
              type="text"
              inputMode="numeric"
              aria-label="Número do cartão"
              placeholder="Número do cartão"
              value={cardNumber}
              onChange={(e) => {
                setCardNumber(e.target.value);
                if (invalidFields.cardNumber) setInvalidFields((prev) => ({ ...prev, cardNumber: false }));
              }}
              style={{ padding: '9px 11px', borderRadius: '8px', border: `1px solid ${invalidFields.cardNumber ? '#EF4444' : '#2A2F38'}`, backgroundColor: '#11151C', color: '#F8FAFC', fontSize: '13px' }}
            />
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                type="text"
                inputMode="numeric"
                aria-label="Mês de validade do cartão"
                placeholder="MM"
                maxLength={2}
                value={cardExpMonth}
                onChange={(e) => {
                  setCardExpMonth(e.target.value);
                  if (invalidFields.cardExpMonth) setInvalidFields((prev) => ({ ...prev, cardExpMonth: false }));
                }}
                style={{ flex: 1, minWidth: 0, padding: '9px 10px', borderRadius: '8px', border: `1px solid ${invalidFields.cardExpMonth ? '#EF4444' : '#2A2F38'}`, backgroundColor: '#11151C', color: '#F8FAFC', fontSize: '13px' }}
              />
              <input
                type="text"
                inputMode="numeric"
                aria-label="Ano de validade do cartão"
                placeholder="AAAA"
                maxLength={4}
                value={cardExpYear}
                onChange={(e) => {
                  setCardExpYear(e.target.value);
                  if (invalidFields.cardExpYear) setInvalidFields((prev) => ({ ...prev, cardExpYear: false }));
                }}
                style={{ flex: 1.3, minWidth: 0, padding: '9px 10px', borderRadius: '8px', border: `1px solid ${invalidFields.cardExpYear ? '#EF4444' : '#2A2F38'}`, backgroundColor: '#11151C', color: '#F8FAFC', fontSize: '13px' }}
              />
              <input
                type="password"
                inputMode="numeric"
                aria-label="Código de segurança CVV"
                placeholder="CVV"
                maxLength={4}
                value={cardCvv}
                onChange={(e) => {
                  setCardCvv(e.target.value);
                  if (invalidFields.cardCvv) setInvalidFields((prev) => ({ ...prev, cardCvv: false }));
                }}
                style={{ flex: 1, minWidth: 0, padding: '9px 10px', borderRadius: '8px', border: `1px solid ${invalidFields.cardCvv ? '#EF4444' : '#2A2F38'}`, backgroundColor: '#11151C', color: '#F8FAFC', fontSize: '13px' }}
              />
            </div>
            <select
              aria-label="Parcelamento"
              value={installments}
              onChange={(e) => setInstallments(Number(e.target.value) || 1)}
              style={{ padding: '9px 11px', borderRadius: '8px', border: '1px solid #2A2F38', backgroundColor: '#11151C', color: '#F8FAFC', fontSize: '13px' }}
            >
              <option value={1}>1x de R$ 129,90 sem juros (Vitalício)</option>
              <option value={2}>2x de R$ 64,95 sem juros (Vitalício)</option>
              <option value={3}>3x de R$ 43,30 sem juros (Vitalício)</option>
            </select>
          </div>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))',
            gap: '18px',
          }}
        >
          {/* Plano Essencial Mensal */}
          <div
            style={{
              backgroundColor: '#090B0E',
              border: initialHighlightPlan === 'essential_monthly' ? '2px solid #4A7296' : '1px solid #263447',
              borderRadius: '14px',
              padding: '22px',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' }}>
              <div style={{ fontSize: '11px', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase' }}>
                {paymentMethod === 'CREDIT_CARD'
                  ? 'Plano Essencial • Acesso Avulso 30 Dias • Cartão'
                  : 'Plano Essencial • Acesso Avulso 30 Dias • PIX'}
              </div>
              {paymentMethod === 'PIX' && (
                <span
                  style={{
                    fontSize: '10.5px',
                    fontWeight: 700,
                    color: '#34D399',
                    backgroundColor: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    borderRadius: '999px',
                    padding: '2px 8px',
                  }}
                >
                  Economia no PIX
                </span>
              )}
            </div>
            {paymentMethod === 'PIX' ? (
              <div style={{ marginBottom: '10px' }}>
                <div style={{ fontSize: '12.5px', color: '#64748B', textDecoration: 'line-through' }}>
                  de R$ 42,90
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                  <span style={{ fontSize: '30px', fontWeight: 800, color: '#F8FAFC' }}>R$ 39,90</span>
                  <span style={{ fontSize: '13px', color: '#94A3B8' }}>/30 dias no PIX</span>
                </div>
              </div>
            ) : (
              <div style={{ marginBottom: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                  <span style={{ fontSize: '30px', fontWeight: 800, color: '#F8FAFC' }}>R$ 42,90</span>
                  <span style={{ fontSize: '13px', color: '#94A3B8' }}>1x no cartão</span>
                </div>
                <div style={{ fontSize: '12px', color: '#34D399', marginTop: '3px' }}>
                  No PIX à vista: R$ 39,90 (economize R$ 3,00)
                </div>
              </div>
            )}
            <p style={{ margin: '0 0 14px 0', fontSize: '13px', color: '#94A3B8', lineHeight: 1.5 }}>
              <strong style={{ color: '#F8FAFC' }}>Acesso avulso por 30 dias • sem renovação automática.</strong>{' '}
              Destrava 100% do ambiente <strong style={{ color: '#F8FAFC' }}>Meu Trabalho</strong>{' '}
              {paymentMethod === 'CREDIT_CARD' ? 'no cartão de crédito (1x)' : 'via PIX'}, incluindo os 2 módulos extras:
            </p>
            <ul style={{ margin: '0 0 20px 0', paddingLeft: '18px', fontSize: '13px', color: '#E2E8F0', lineHeight: 1.8, flex: 1 }}>
              <li>Prospecção & Mercado B2B (leads + IA)</li>
              <li>Biblioteca & Playbooks Comerciais</li>
              <li>Até 100 consultas de IA/mês</li>
            </ul>
            <button
              type="button"
              disabled={loadingPlan !== null || currentPlan === 'pro_lifetime'}
              onClick={() => handleCheckout('essential_monthly')}
              style={{
                width: '100%',
                padding: '12px',
                borderRadius: '9px',
                border: '1px solid #3B5B78',
                backgroundColor: currentPlan === 'essential_monthly' ? '#1E293B' : 'transparent',
                color: '#F8FAFC',
                fontWeight: 700,
                fontSize: '13px',
                cursor: loadingPlan || currentPlan === 'pro_lifetime' ? 'not-allowed' : 'pointer',
                opacity: loadingPlan !== null || currentPlan === 'pro_lifetime' ? 0.65 : 1,
              }}
            >
              {currentPlan === 'essential_monthly'
                ? paymentMethod === 'CREDIT_CARD'
                  ? 'Renovar +30 dias no Cartão (R$ 42,90)'
                  : 'Renovar por +30 dias via PIX (R$ 39,90)'
                : loadingPlan === 'essential_monthly'
                ? paymentMethod === 'CREDIT_CARD'
                  ? 'Processando Cartão...'
                  : 'Gerando PIX PagBank...'
                : paymentMethod === 'CREDIT_CARD'
                ? 'Pagar Plano Essencial no Cartão (R$ 42,90)'
                : 'Pagar Plano Essencial via PIX (R$ 39,90)'}
            </button>
          </div>

          {/* Plano Completo Vitalício */}
          {(() => {
            const lifetimeInstallmentLabel =
              installments === 3
                ? '3x de R$ 43,30'
                : installments === 2
                ? '2x de R$ 64,95'
                : '1x de R$ 129,90';
            return (
          <div
            style={{
              backgroundColor: '#090B0E',
              border: '2px solid #4A7296',
              borderRadius: '14px',
              padding: '22px',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 0 28px rgba(74, 114, 150, 0.22)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' }}>
              <div style={{ fontSize: '11px', fontWeight: 700, color: '#4A7296', textTransform: 'uppercase' }}>
                {paymentMethod === 'CREDIT_CARD'
                  ? `Plano Completo Vitalício • Cartão (${installments}x)`
                  : 'Plano Completo Vitalício • Pagamento Único PIX'}
              </div>
              {paymentMethod === 'PIX' && (
                <span
                  style={{
                    fontSize: '10.5px',
                    fontWeight: 700,
                    color: '#34D399',
                    backgroundColor: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    borderRadius: '999px',
                    padding: '2px 8px',
                  }}
                >
                  Economia no PIX
                </span>
              )}
            </div>
            {paymentMethod === 'PIX' ? (
              <div style={{ marginBottom: '10px' }}>
                <div style={{ fontSize: '12.5px', color: '#64748B', textDecoration: 'line-through' }}>
                  de R$ 129,90
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                  <span style={{ fontSize: '30px', fontWeight: 800, color: '#F8FAFC' }}>R$ 119,90</span>
                  <span style={{ fontSize: '13px', color: '#94A3B8' }}>único no PIX</span>
                </div>
              </div>
            ) : (
              <div style={{ marginBottom: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '26px', fontWeight: 800, color: '#F8FAFC' }}>{lifetimeInstallmentLabel}</span>
                  {installments > 1 && (
                    <span style={{ fontSize: '12.5px', color: '#94A3B8' }}>(R$ 129,90 total)</span>
                  )}
                </div>
                <div style={{ fontSize: '12px', color: '#34D399', marginTop: '3px' }}>
                  No PIX à vista: R$ 119,90 (economize R$ 10,00)
                </div>
              </div>
            )}
            <p style={{ margin: '0 0 14px 0', fontSize: '13px', color: '#94A3B8', lineHeight: 1.5 }}>
              Libera tudo sem mensalidade: <strong style={{ color: '#F8FAFC' }}>Meu Trabalho completo + Minha Empresa completo</strong>.
            </p>
            <ul style={{ margin: '0 0 20px 0', paddingLeft: '18px', fontSize: '13px', color: '#F8FAFC', lineHeight: 1.8, flex: 1 }}>
              <li>Tudo do Plano Essencial em Meu Trabalho</li>
              <li>Ambiente Minha Empresa + Gestão B2B</li>
              <li>Centro de Inteligência Financeira & Margem</li>
              <li>Até 150 consultas IA/mês + atualizações futuras</li>
            </ul>
            <button
              type="button"
              disabled={loadingPlan !== null || currentPlan === 'pro_lifetime'}
              onClick={() => handleCheckout('pro_lifetime')}
              style={{
                width: '100%',
                padding: '12px',
                borderRadius: '9px',
                border: '1px solid #4A7296',
                backgroundColor: '#2C4863',
                color: '#FFFFFF',
                fontWeight: 700,
                fontSize: '13px',
                cursor: loadingPlan || currentPlan === 'pro_lifetime' ? 'not-allowed' : 'pointer',
                opacity: loadingPlan !== null || currentPlan === 'pro_lifetime' ? 0.65 : 1,
              }}
            >
              {currentPlan === 'pro_lifetime'
                ? 'Plano Vitalício Ativo'
                : loadingPlan === 'pro_lifetime'
                ? paymentMethod === 'CREDIT_CARD'
                  ? 'Processando Cartão...'
                  : 'Gerando PIX PagBank...'
                : paymentMethod === 'CREDIT_CARD'
                ? `Pagar Vitalício no Cartão (${lifetimeInstallmentLabel})`
                : 'Pagar Vitalício via PIX (R$ 119,90)'}
            </button>
          </div>
            );
          })()}
        </div>
      </div>

      <PixPaymentModal
        isOpen={Boolean(pixData)}
        data={pixData}
        isAnonymous={isAnonymous}
        onClose={() => {
          setPixData(null);
          if (isAnonymous && typeof sessionStorage !== 'undefined') {
            try {
              sessionStorage.removeItem('opensketch_pending_pix_checkout');
            } catch {
              // Ignorar erro de storage
            }
          }
        }}
        onManualRefresh={() => {
          onClose();
        }}
        onActivationConfirmed={(token, email) => {
          setPixData(null);
          if (isAnonymous && typeof sessionStorage !== 'undefined') {
            try {
              sessionStorage.removeItem('opensketch_pending_pix_checkout');
            } catch {
              // Ignorar erro de storage
            }
          }
          onActivationConfirmed?.(token, email || customerEmail.trim().toLowerCase() || undefined);
        }}
      />
    </div>
  );
};
