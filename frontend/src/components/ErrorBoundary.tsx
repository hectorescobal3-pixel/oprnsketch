import React from 'react';
import { logClientWarning } from '../utils/safe-log';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Erro inesperado ao renderizar a interface.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const isDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
    if (isDev) {
      console.error('[OPENsketch ErrorBoundary]', error, info.componentStack);
    } else {
      logClientWarning('ErrorBoundary.render', error);
    }
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          style={{
            minHeight: '100vh',
            backgroundColor: '#090B0E',
            color: '#F8FAFC',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            fontFamily: 'Inter, system-ui, sans-serif',
          }}
        >
          <div
            style={{
              maxWidth: '460px',
              width: '100%',
              backgroundColor: '#11151C',
              border: '1px solid #2A2F38',
              borderRadius: '14px',
              padding: '28px',
              textAlign: 'center',
            }}
          >
            <h2 style={{ margin: '0 0 10px 0', fontSize: '18px', fontWeight: 700 }}>
              Algo deu errado ao renderizar esta tela.
            </h2>
            <p style={{ margin: '0 0 20px 0', fontSize: '13px', color: '#94A3B8', lineHeight: 1.5 }}>
              Recarregue a aplicação para restaurar sua sessão com segurança.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '10px 20px',
                borderRadius: '8px',
                border: '1px solid #4A7296',
                backgroundColor: '#2C4863',
                color: '#FFFFFF',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Recarregar Aplicação
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
