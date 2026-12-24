import React, { useState } from 'react';
import { formatCpfCnpj, validateCpfCnpj } from '../security/cpf-cnpj-validator';
import { bindCurrentUserCpf, UserPlanDocument } from '../services/user-plan-service';
import { toFriendlyNetworkErrorMessage } from '../utils/safe-log';

interface CpfBindingScreenProps {
  userEmail: string;
  userName?: string;
  onBound: (doc: UserPlanDocument) => void;
  onLogout: () => void;
}

export const CpfBindingScreen: React.FC<CpfBindingScreenProps> = ({
  userEmail,
  userName,
  onBound,
  onLogout,
}) => {
  const [cpfInput, setCpfInput] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const cleanDigits = cpfInput.replace(/\D/g, '').slice(0, 11);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 11);
    setCpfInput(formatCpfCnpj(digitsOnly));
    if (errorMessage) setErrorMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (cleanDigits.length !== 11) {
      setErrorMessage('Informe os 11 dígitos do seu CPF.');
      return;
    }

    const validation = validateCpfCnpj(cleanDigits);
    if (validation.status !== 'valid' || validation.type !== 'CPF') {
      setErrorMessage(validation.message || 'CPF inválido. Verifique os dígitos informados.');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const updatedDoc = await bindCurrentUserCpf(cleanDigits);
      onBound(updatedDoc);
    } catch (err: unknown) {
      setErrorMessage(
        toFriendlyNetworkErrorMessage(err, 'Não foi possível vincular seu CPF. Tente novamente.')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100dvh',
        backgroundColor: '#0B1219',
        color: '#E2E8F0',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 16px',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '440px',
          backgroundColor: '#111B27',
          border: '1px solid #243447',
          borderRadius: '16px',
          padding: '28px 24px',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.45)',
        }}
      >
        <div style={{ marginBottom: '20px' }}>
          <span
            style={{
              display: 'inline-block',
              fontSize: '11px',
              fontWeight: 700,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
              color: '#7DD3FC',
              backgroundColor: 'rgba(56, 189, 248, 0.12)',
              border: '1px solid rgba(56, 189, 248, 0.25)',
              borderRadius: '999px',
              padding: '4px 10px',
              marginBottom: '12px',
            }}
          >
            Identificação Única da Conta
          </span>
          <h1 style={{ fontSize: '21px', fontWeight: 700, color: '#F8FAFC', margin: '0 0 8px 0' }}>
            Vincule seu CPF para continuar
          </h1>
          <p style={{ fontSize: '13.5px', color: '#94A3B8', lineHeight: 1.55, margin: 0 }}>
            Olá{userName ? `, ${userName}` : ''}! Para proteger sua conta ({userEmail}) e garantir o vínculo único do seu plano, informe seu CPF abaixo.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <label
            htmlFor="cpf-binding-input"
            style={{
              display: 'block',
              fontSize: '12.5px',
              fontWeight: 600,
              color: '#CBD5E1',
              marginBottom: '6px',
            }}
          >
            CPF do titular (somente números)
          </label>
          <input
            id="cpf-binding-input"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="000.000.000-00"
            value={cpfInput}
            onChange={handleChange}
            disabled={isSubmitting}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '12px 14px',
              fontSize: '15px',
              color: '#F8FAFC',
              backgroundColor: '#0B1219',
              border: `1px solid ${errorMessage ? '#F87171' : '#334155'}`,
              borderRadius: '10px',
              outline: 'none',
              marginBottom: '10px',
            }}
          />

          {errorMessage && (
            <div
              role="alert"
              style={{
                backgroundColor: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                color: '#FCA5A5',
                borderRadius: '10px',
                padding: '10px 12px',
                fontSize: '13px',
                lineHeight: 1.45,
                marginBottom: '14px',
              }}
            >
              {errorMessage}
            </div>
          )}

          <p style={{ fontSize: '12px', color: '#64748B', lineHeight: 1.45, margin: '0 0 18px 0' }}>
            Seu CPF é armazenado de forma criptografada, vinculado permanentemente a esta conta e nunca será alterado depois.
          </p>

          <button
            type="submit"
            disabled={isSubmitting || cleanDigits.length !== 11}
            style={{
              width: '100%',
              padding: '12px 16px',
              backgroundColor: isSubmitting || cleanDigits.length !== 11 ? '#1E3A5F' : '#2563EB',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '10px',
              fontSize: '14px',
              fontWeight: 700,
              cursor: isSubmitting || cleanDigits.length !== 11 ? 'not-allowed' : 'pointer',
              opacity: isSubmitting || cleanDigits.length !== 11 ? 0.7 : 1,
              marginBottom: '12px',
            }}
          >
            {isSubmitting ? 'Validando e vinculando...' : 'Confirmar CPF e Entrar'}
          </button>
        </form>

        <button
          type="button"
          onClick={onLogout}
          disabled={isSubmitting}
          style={{
            width: '100%',
            padding: '10px 14px',
            backgroundColor: 'transparent',
            color: '#94A3B8',
            border: '1px solid #243447',
            borderRadius: '10px',
            fontSize: '13px',
            fontWeight: 600,
            cursor: isSubmitting ? 'not-allowed' : 'pointer',
          }}
        >
          Trocar de conta / Sair
        </button>
      </div>
    </div>
  );
};
