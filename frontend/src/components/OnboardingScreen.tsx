import React, { useState, useRef, useEffect, useMemo } from 'react';
import { WorkspaceContext } from './HeaderNavigation';
import { AppStorage, normalizeWorkspaceEnv } from '../services/app-storage';
import { getFirebaseAuthClient } from '../services/firebase-client';
import { CloudSyncService } from '../services/cloud-sync-service';
import {
  PROFESSIONS_CONFIG,
  FALLBACK_FREE_PROFESSION_AREAS,
  normalizeProfessionText,
  resolveProfessionConfig,
  sanitizeCustomProfessionText,
  ProfessionConfig,
  ClientRegistrationMode,
} from '../config/professionsConfig';

interface OnboardingScreenProps {
  context: WorkspaceContext;
  userEmail: string;
  onComplete: () => void | Promise<void>;
  onBackToEnvironmentSelection?: () => void;
}

export type CatalogItem = ProfessionConfig;
export const BRAZILIAN_PROFESSIONS_CATALOG = PROFESSIONS_CONFIG;

export const OnboardingScreen: React.FC<OnboardingScreenProps> = ({
  context,
  userEmail,
  onComplete,
  onBackToEnvironmentSelection,
}) => {
  const isCorporate = context.type === 'CORPORATE';
  const environmentLabel = isCorporate ? 'Minha Empresa' : 'Meu Trabalho';
  const accentColor = isCorporate ? '#3D5A73' : '#10B981';
  const badgeBg = isCorporate ? 'rgba(61, 90, 115, 0.25)' : 'rgba(16, 185, 129, 0.18)';
  const badgeText = isCorporate ? '#93C5FD' : '#6EE7B7';

  const [step, setStep] = useState<1 | 2>(1);
  const [professionInput, setProfessionInput] = useState('');
  const [selectedProfession, setSelectedProfession] = useState('');
  const [areaInput, setAreaInput] = useState('');
  const [modeOverride, setModeOverride] = useState<ClientRegistrationMode | null>(null);
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const professionInputRef = useRef<HTMLInputElement>(null);
  const areaInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step === 1) {
      professionInputRef.current?.focus();
    } else {
      areaInputRef.current?.focus();
    }
  }, [step]);

  const filteredProfessions = useMemo(() => {
    const query = normalizeProfessionText(professionInput);
    if (!query) return PROFESSIONS_CONFIG;
    return PROFESSIONS_CONFIG.filter((item) => {
      const matchTitle = normalizeProfessionText(item.title).includes(query);
      const matchSubtitle = normalizeProfessionText(item.subtitle).includes(query);
      const matchAreas = item.areas.some((a) => normalizeProfessionText(a).includes(query));
      return matchTitle || matchSubtitle || matchAreas;
    });
  }, [professionInput]);

  const resolvedPreview = useMemo(() => {
    return resolveProfessionConfig(selectedProfession || professionInput, areaInput, modeOverride);
  }, [selectedProfession, professionInput, areaInput, modeOverride]);

  const currentCatalogMatch = resolvedPreview.config;

  const availableAreas = useMemo(() => {
    return currentCatalogMatch?.areas || FALLBACK_FREE_PROFESSION_AREAS;
  }, [currentCatalogMatch]);

  const handleSelectProfession = (title: string) => {
    setProfessionInput(title);
    setSelectedProfession(title);
    setAreaInput('');
    setModeOverride(null);
  };

  const handleContinueToStep2 = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const chosen = sanitizeCustomProfessionText(professionInput || selectedProfession, 100);
    if (!chosen) return;
    setProfessionInput(chosen);
    setSelectedProfession(chosen);
    setStep(2);
  };

  const handleFinish = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting) return;
    const finalProfession = sanitizeCustomProfessionText(selectedProfession || professionInput, 100);
    const finalArea = sanitizeCustomProfessionText(areaInput, 120) || availableAreas[0] || finalProfession;
    if (!finalProfession || !finalArea) return;

    setIsSubmitting(true);
    try {
      AppStorage.completeOnboarding(context.type, finalProfession, finalArea, modeOverride);

      const authUid = getFirebaseAuthClient()?.currentUser?.uid;
      if (authUid) {
        CloudSyncService.schedulePush(authUid, normalizeWorkspaceEnv(context.type), true);
      }

      await onComplete();
    } finally {
      setIsSubmitting(false);
    }
  };

  const canContinueStep1 = Boolean((professionInput || selectedProfession).trim());
  const canFinishStep2 = Boolean(areaInput.trim());

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100dvh',
        backgroundColor: '#121417',
        color: '#D9DEE4',
        padding: '28px 20px',
        boxSizing: 'border-box',
        position: 'relative',
        overflowY: 'auto',
      }}
    >
      {/* Top Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          maxWidth: '720px',
          margin: '0 auto 28px auto',
          width: '100%',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <img
            src="/assets/opensketch-logo.svg"
            alt="opensketch"
            style={{ height: '28px', width: 'auto' }}
          />
          <div style={{ width: '1px', height: '20px', backgroundColor: '#272C34' }} />
          <span
            style={{
              fontSize: '12.5px',
              fontWeight: 600,
              padding: '4px 12px',
              borderRadius: '8px',
              backgroundColor: badgeBg,
              color: badgeText,
              border: `1px solid ${accentColor}`,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <span>{isCorporate ? '🏢' : '👤'}</span>
            <span>{environmentLabel}</span>
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12.5px', color: '#8A96A3', wordBreak: 'break-all' }}>{userEmail}</span>
          {onBackToEnvironmentSelection && (
            <button
              type="button"
              onClick={onBackToEnvironmentSelection}
              style={{
                background: 'none',
                border: '1px solid #272C34',
                color: '#8A96A3',
                borderRadius: '8px',
                padding: '6px 12px',
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              Trocar ambiente
            </button>
          )}
        </div>
      </div>

      {/* Main Content Container */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          maxWidth: '720px',
          width: '100%',
          margin: '0 auto',
        }}
      >
        {/* Step Indicator */}
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '5px 14px',
            borderRadius: '999px',
            backgroundColor: badgeBg,
            border: `1px solid ${accentColor}`,
            color: badgeText,
            fontSize: '12px',
            fontWeight: 700,
            marginBottom: '16px',
          }}
        >
          <span>Etapa {step} de 2</span>
          <span>•</span>
          <span>{step === 1 ? 'Profissão' : 'Área de Atuação'}</span>
        </div>

        {step === 1 ? (
          /* ================= TELA 1: QUAL É A SUA PROFISSÃO? ================= */
          <form onSubmit={handleContinueToStep2} style={{ width: '100%' }}>
            <h1
              style={{
                fontSize: '28px',
                fontWeight: 700,
                margin: '0 0 10px 0',
                color: '#FFFFFF',
                textAlign: 'center',
                letterSpacing: '-0.02em',
              }}
            >
              Qual é a sua profissão?
            </h1>
            <p
              style={{
                margin: '0 auto 24px auto',
                fontSize: '14.5px',
                color: '#8A96A3',
                lineHeight: 1.5,
                maxWidth: '540px',
                textAlign: 'center',
              }}
            >
              Escolha no catálogo completo abaixo ou digite uma profissão personalizada para adaptarmos o Copiloto IA e as ferramentas para <strong>{environmentLabel}</strong>.
            </p>

            {/* Campo de Busca / Profissão Customizada */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                backgroundColor: '#1C1E22',
                border: isInputFocused ? `2px solid ${accentColor}` : '1px solid #2C4257',
                borderRadius: '12px',
                padding: '4px 16px',
                marginBottom: '14px',
              }}
            >
              <span style={{ fontSize: '18px', marginRight: '10px', color: '#8A96A3' }}>🔍</span>
              <input
                id="profession-input"
                ref={professionInputRef}
                type="text"
                maxLength={100}
                value={professionInput}
                onChange={(e) => {
                  const val = e.target.value.slice(0, 100);
                  setProfessionInput(val);
                  setSelectedProfession(val);
                }}
                onFocus={() => setIsInputFocused(true)}
                onBlur={() => setIsInputFocused(false)}
                placeholder="Busque ou digite sua profissão (ex: Corretor de Imóveis, Advocacia...)"
                style={{
                  flex: 1,
                  minHeight: '46px',
                  backgroundColor: 'transparent',
                  border: 'none',
                  color: '#FFFFFF',
                  fontSize: '15px',
                  fontWeight: 500,
                  outline: 'none',
                }}
              />
              {professionInput && (
                <button
                  type="button"
                  onClick={() => {
                    setProfessionInput('');
                    setSelectedProfession('');
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#8A96A3',
                    fontSize: '16px',
                    cursor: 'pointer',
                    padding: '8px',
                  }}
                  title="Limpar busca"
                  aria-label="Limpar busca"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Lista Rolável com Catálogo Completo */}
            <div
              style={{
                backgroundColor: '#16191E',
                border: '1px solid #272C34',
                borderRadius: '12px',
                padding: '8px',
                maxHeight: '340px',
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                marginBottom: '22px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 10px',
                }}
              >
                <span
                  style={{
                    fontSize: '11px',
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    fontWeight: 600,
                    color: '#8A96A3',
                  }}
                >
                  Catálogo de Profissões ({filteredProfessions.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setProfessionInput('');
                    setSelectedProfession('');
                    setModeOverride(null);
                    professionInputRef.current?.focus();
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#7DD3FC',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  ✏️ Outra profissão (digitar manualmente)
                </button>
              </div>

              {filteredProfessions.length === 0 ? (
                <div style={{ padding: '16px 12px', fontSize: '13px', color: '#94A3B8', textAlign: 'center' }}>
                  Nenhuma profissão encontrada no catálogo. Clique em <strong>Continuar</strong> para usar “{professionInput.trim()}” como profissão personalizada.
                </div>
              ) : (
                filteredProfessions.map((item, idx) => {
                  const isSelected = normalizeProfessionText(item.title) === normalizeProfessionText(professionInput);
                  const isHovered = hoveredIndex === idx;
                  return (
                    <button
                      type="button"
                      key={item.title}
                      onClick={() => handleSelectProfession(item.title)}
                      onMouseEnter={() => setHoveredIndex(idx)}
                      onMouseLeave={() => setHoveredIndex(null)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '10px 14px',
                        borderRadius: '8px',
                        backgroundColor: isSelected ? badgeBg : isHovered ? '#1F242C' : 'transparent',
                        border: isSelected ? `1px solid ${accentColor}` : '1px solid transparent',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                        <span style={{ fontSize: '18px', flexShrink: 0 }}>{item.icon}</span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '14px', fontWeight: 600, color: '#D9DEE4' }}>
                            {item.title}
                          </div>
                          <div style={{ fontSize: '12px', color: '#8A96A3' }}>
                            {item.subtitle}
                          </div>
                        </div>
                      </div>
                      <span style={{ fontSize: '12px', color: isSelected ? badgeText : accentColor, fontWeight: 600, flexShrink: 0 }}>
                        {isSelected ? '✓ Selecionada' : 'Selecionar'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <button
              type="submit"
              disabled={!canContinueStep1}
              style={{
                width: '100%',
                minHeight: '50px',
                padding: '14px 28px',
                backgroundColor: canContinueStep1 ? accentColor : '#1C1E22',
                color: canContinueStep1 ? '#FFFFFF' : '#8A96A3',
                border: canContinueStep1 ? 'none' : '1px solid #272C34',
                borderRadius: '12px',
                fontSize: '16px',
                fontWeight: 600,
                cursor: canContinueStep1 ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '10px',
              }}
            >
              <span>Continuar</span>
              <span>→</span>
            </button>
          </form>
        ) : (
          /* ================= TELA 2: QUAL É A SUA ÁREA DE ATUAÇÃO? ================= */
          <form onSubmit={handleFinish} style={{ width: '100%' }}>
            {/* Card/Badge da Profissão Selecionada + Botão Trocar */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '12px',
                backgroundColor: '#16191E',
                border: `1px solid ${accentColor}`,
                borderRadius: '12px',
                padding: '12px 16px',
                marginBottom: '22px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '20px' }}>{currentCatalogMatch?.icon || '💼'}</span>
                <div>
                  <div style={{ fontSize: '11px', textTransform: 'uppercase', color: '#8A96A3', fontWeight: 700 }}>
                    Profissão Selecionada
                  </div>
                  <div style={{ fontSize: '15px', fontWeight: 700, color: '#F8FAFC' }}>
                    {selectedProfession}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStep(1)}
                style={{
                  backgroundColor: '#1C1E22',
                  border: '1px solid #334155',
                  color: '#CBD5E1',
                  borderRadius: '8px',
                  padding: '7px 14px',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ← Trocar profissão
              </button>
            </div>

            <h1
              style={{
                fontSize: '28px',
                fontWeight: 700,
                margin: '0 0 10px 0',
                color: '#FFFFFF',
                textAlign: 'center',
                letterSpacing: '-0.02em',
              }}
            >
              Qual é a sua área de atuação?
            </h1>
            <p
              style={{
                margin: '0 auto 22px auto',
                fontSize: '14.5px',
                color: '#8A96A3',
                lineHeight: 1.5,
                maxWidth: '540px',
                textAlign: 'center',
              }}
            >
              Selecione uma especialidade abaixo ou digite a sua área para que os agentes de IA gerem argumentos, metas e abordagens específicas.
            </p>

            {/* Campo da Área Personalizada */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                backgroundColor: '#1C1E22',
                border: isInputFocused ? `2px solid ${accentColor}` : '1px solid #2C4257',
                borderRadius: '12px',
                padding: '4px 16px',
                marginBottom: '16px',
              }}
            >
              <span style={{ fontSize: '18px', marginRight: '10px', color: '#8A96A3' }}>🎯</span>
              <input
                id="area-input"
                ref={areaInputRef}
                type="text"
                maxLength={120}
                value={areaInput}
                onChange={(e) => setAreaInput(e.target.value.slice(0, 120))}
                onFocus={() => setIsInputFocused(true)}
                onBlur={() => setIsInputFocused(false)}
                placeholder="Selecione uma pílula abaixo ou digite sua área específica..."
                style={{
                  flex: 1,
                  minHeight: '46px',
                  backgroundColor: 'transparent',
                  border: 'none',
                  color: '#FFFFFF',
                  fontSize: '15px',
                  fontWeight: 500,
                  outline: 'none',
                }}
              />
              {areaInput && (
                <button
                  type="button"
                  onClick={() => setAreaInput('')}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#8A96A3',
                    fontSize: '16px',
                    cursor: 'pointer',
                    padding: '8px',
                  }}
                  title="Limpar área"
                  aria-label="Limpar área"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Caixa Rolável com Pílulas (Pills) das Áreas da Profissão */}
            <div
              style={{
                backgroundColor: '#16191E',
                border: '1px solid #272C34',
                borderRadius: '12px',
                padding: '14px',
                maxHeight: '240px',
                overflowY: 'auto',
                marginBottom: '24px',
              }}
            >
              <div
                style={{
                  fontSize: '11px',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  fontWeight: 600,
                  color: '#8A96A3',
                  marginBottom: '10px',
                }}
              >
                Áreas de Atuação em {selectedProfession}:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {availableAreas.map((area) => {
                  const isActive = normalizeProfessionText(areaInput) === normalizeProfessionText(area);
                  return (
                    <button
                      key={area}
                      type="button"
                      onClick={() => setAreaInput(area)}
                      style={{
                        padding: '8px 14px',
                        borderRadius: '999px',
                        fontSize: '13px',
                        fontWeight: isActive ? 700 : 500,
                        backgroundColor: isActive ? accentColor : '#1C1E22',
                        color: isActive ? '#FFFFFF' : '#CBD5E1',
                        border: isActive ? `1px solid ${accentColor}` : '1px solid #2C333D',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      {isActive ? `✓ ${area}` : area}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setAreaInput('');
                    areaInputRef.current?.focus();
                  }}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '999px',
                    fontSize: '13px',
                    fontWeight: 600,
                    backgroundColor: 'transparent',
                    color: '#7DD3FC',
                    border: '1px dashed #38BDF8',
                    cursor: 'pointer',
                  }}
                >
                  ✏️ Outro subnicho (digitar manualmente)
                </button>
              </div>
            </div>

            <div
              style={{
                marginBottom: '18px',
                padding: '10px 14px',
                borderRadius: '10px',
                backgroundColor: '#16191E',
                border: '1px solid #272C34',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                fontSize: '12px',
                color: '#94A3B8',
              }}
            >
              <span>
                Cadastro de clientes detectado:{' '}
                <strong style={{ color: resolvedPreview.clientRegistrationMode === 'full' ? '#93C5FD' : '#6EE7B7' }}>
                  {resolvedPreview.clientRegistrationMode === 'full' ? 'Ficha Completa' : 'Ficha Rápida'}
                </strong>{' '}
                ({resolvedPreview.isModeOverridden ? 'manual' : 'automático'})
              </span>
              <button
                type="button"
                onClick={() => {
                  const nextMode: ClientRegistrationMode =
                    resolvedPreview.clientRegistrationMode === 'full' ? 'rapid' : 'full';
                  setModeOverride(nextMode === resolvedPreview.detectedClientRegistrationMode ? null : nextMode);
                }}
                style={{
                  background: 'none',
                  border: '1px solid #334155',
                  borderRadius: '6px',
                  color: '#E2E8F0',
                  fontSize: '11.5px',
                  padding: '3px 9px',
                  cursor: 'pointer',
                }}
              >
                Alternar para {resolvedPreview.clientRegistrationMode === 'full' ? 'Ficha Rápida' : 'Ficha Completa'}
              </button>
            </div>

            <button
              type="submit"
              disabled={!canFinishStep2 || isSubmitting}
              style={{
                width: '100%',
                minHeight: '52px',
                padding: '14px 28px',
                backgroundColor: canFinishStep2 ? accentColor : '#1C1E22',
                color: canFinishStep2 ? '#FFFFFF' : '#8A96A3',
                border: canFinishStep2 ? 'none' : '1px solid #272C34',
                borderRadius: '12px',
                fontSize: '16px',
                fontWeight: 600,
                cursor: isSubmitting ? 'wait' : canFinishStep2 ? 'pointer' : 'not-allowed',
                opacity: isSubmitting ? 0.75 : 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '10px',
              }}
            >
              <span>{isSubmitting ? 'Salvando configuração...' : `Concluir e Acessar ${environmentLabel}`}</span>
              {!isSubmitting && <span>→</span>}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
