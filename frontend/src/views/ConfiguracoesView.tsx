import React, { useState, useEffect, useRef } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import {
  AppStorage,
  TAX_REGIME_OPTIONS,
  UserProfileData,
  getCnpjTecnicoRateByProfession,
  normalizeWorkspaceEnv,
} from '../services/app-storage';
import { CloudSyncService } from '../services/cloud-sync-service';
import { sanitizeAndCompressImage } from '../security/file-security';
import { validateCpfCnpj } from '../security/cpf-cnpj-validator';
import { sanitizePlainText, sanitizeEmail, sanitizePhone, escapeHtml } from '../security/sanitizer';

function formatCnpjMask(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 14);
  if (digits.length <= 2) return digits;
  if (digits.length <= 5) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  if (digits.length <= 8) return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5)}`;
  if (digits.length <= 12) return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8)}`;
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12, 14)}`;
}
import { LegalModal, LegalTab } from '../components/LegalModal';
import { AiConversationalService } from '../services/ai-conversational-service';
import { fetchWithAuthRetry, getFirebaseAuthClient } from '../services/firebase-client';
import { updateProfile } from 'firebase/auth';
import {
  clearByokGeminiKey,
} from '../services/byok-key-store';
import { AccountTerminationResult, SubscriptionPlan, getApiBaseUrl } from '../services/user-plan-service';
import {
  PROFESSIONS_CONFIG,
  FALLBACK_FREE_PROFESSION_AREAS,
  resolveProfessionConfig,
  sanitizeCustomProfessionText,
} from '../config/professionsConfig';
import { useToast } from '../hooks/useToast';
import { logClientWarning } from '../utils/safe-log';

interface ConfiguracoesViewProps {
  context: WorkspaceContext;
  onSwitchContext: (newContext: WorkspaceContext) => void;
  theme?: 'dark' | 'light';
  onToggleTheme?: (newTheme: 'dark' | 'light') => void;
  userEmail: string;
  userPlan?: SubscriptionPlan;
  isOwner?: boolean;
  onRequestUpgrade?: (requiredPlan: 'essential_monthly' | 'pro_lifetime', featureName?: string | null) => void;
  onDeactivateCurrentProfile?: () => void | Promise<void>;
  onTerminateFullAccount?: () => Promise<AccountTerminationResult> | void;
}

export const ConfiguracoesView: React.FC<ConfiguracoesViewProps> = ({
  context,
  onSwitchContext: _onSwitchContext,
  theme = 'dark',
  onToggleTheme,
  userEmail,
  userPlan = 'free',
  isOwner = false,
  onRequestUpgrade,
  onDeactivateCurrentProfile,
  onTerminateFullAccount,
}) => {
  const isCorporate = context.type === 'CORPORATE';
  const isLight = theme === 'light';
  const currentEnv = normalizeWorkspaceEnv(context.type);
  const currentLabel = isCorporate ? 'Minha Empresa' : 'Meu Trabalho';
  const otherLabel = isCorporate ? 'Meu Trabalho' : 'Minha Empresa';
  const otherType = isCorporate ? 'PERSONAL' : 'CORPORATE';
  const isOtherActive = AppStorage.isOnboardingCompleted(otherType);

  // Modal de confirmação de encerramento (50+)
  const [confirmModalMode, setConfirmModalMode] = useState<'NONE' | 'PROFILE' | 'FULL_ACCOUNT'>('NONE');
  const [confirmTypedText, setConfirmTypedText] = useState<string>('');
  const [isTerminatingAction, setIsTerminatingAction] = useState<boolean>(false);
  const [terminateErrorMsg, setTerminateErrorMsg] = useState<string | null>(null);
  const [legalModalTab, setLegalModalTab] = useState<LegalTab | null>(null);
  const [supportEmailCopied, setSupportEmailCopied] = useState<boolean>(false);

  // Profile data state
  const [profile, setProfile] = useState<UserProfileData>({
    fullName: isCorporate ? 'Minha Empresa' : '',
    username: isCorporate ? '@minhaempresa' : '@usuario',
    profession: '',
    email: userEmail,
    coverImage: null,
    profilePhoto: null,
  });

  // Toast & Edit Mode State
  const { toastMessage, showToast } = useToast(3200);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [isSavingProfile, setIsSavingProfile] = useState<boolean>(false);
  const [forceCustomProfession, setForceCustomProfession] = useState<boolean>(false);
  const [forceCustomArea, setForceCustomArea] = useState<boolean>(false);
  const userTouchedFormRef = useRef<boolean>(false);
  const [activeTeamCode, setActiveTeamCode] = useState<string | null>(null);
  const [activeTeamCodeProfession, setActiveTeamCodeProfession] = useState<string>('');
  const [codeExpiresAt, setCodeExpiresAt] = useState<number | null>(null);
  const [codeRemainingSec, setCodeRemainingSec] = useState<number>(0);
  const [codeCopied, setCodeCopied] = useState<boolean>(false);
  const [linkCodeInput, setLinkCodeInput] = useState<string>('');
  const [linkUsernameInput, setLinkUsernameInput] = useState<string>('');
  const [linkStatusMessage, setLinkStatusMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [isGeneratingCode, setIsGeneratingCode] = useState<boolean>(false);
  const [isLinkingCompany, setIsLinkingCompany] = useState<boolean>(false);
  const [isLookingUpCode, setIsLookingUpCode] = useState<boolean>(false);
  const [lookupCompanyInfo, setLookupCompanyInfo] = useState<{
    companyUsername: string;
    companyName: string;
    companyProfession?: string;
    companyProfessionLabel?: string;
  } | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const lastLookedUpCodeRef = useRef<string>('');

  const normalizeProfCompare = (raw?: string): string =>
    String(raw || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  // Lookup automático da empresa assim que o usuário digitar/colar código ESC-XXXXXXXXXXXX válido
  useEffect(() => {
    if (isCorporate) return;
    const normalized = linkCodeInput.trim().toUpperCase();
    if (!/^ESC-[A-F0-9]{12}$/.test(normalized)) {
      if (lookupCompanyInfo || lookupError) {
        setLookupCompanyInfo(null);
        setLookupError(null);
      }
      lastLookedUpCodeRef.current = '';
      return;
    }
    if (lastLookedUpCodeRef.current === normalized) return;

    let cancelled = false;
    lastLookedUpCodeRef.current = normalized;
    setIsLookingUpCode(true);
    setLookupError(null);

    (async () => {
      try {
        const apiBase = getApiBaseUrl();
        if (!apiBase || !getFirebaseAuthClient()?.currentUser) return;
        const resp = await fetchWithAuthRetry(`${apiBase}/api/team/link-code/lookup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: normalized }),
        });
        if (cancelled) return;
        const payload = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          companyUsername?: string;
          companyName?: string;
          companyProfession?: string;
          companyProfessionLabel?: string;
          message?: string;
        };
        if (resp.ok && payload.ok && payload.companyUsername) {
          setLookupCompanyInfo({
            companyUsername: payload.companyUsername,
            companyName: payload.companyName || payload.companyUsername,
            companyProfession: payload.companyProfession || '',
            companyProfessionLabel: payload.companyProfessionLabel || '',
          });
          setLinkUsernameInput(payload.companyUsername);
          setLookupError(null);
        } else {
          setLookupCompanyInfo(null);
          setLookupError(payload.message || 'Código inválido ou expirado.');
        }
      } catch (err: unknown) {
        if (!cancelled) {
          logClientWarning('ConfiguracoesView.lookupTeamLinkCode', err);
          setLookupCompanyInfo(null);
        }
      } finally {
        if (!cancelled) setIsLookingUpCode(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [linkCodeInput, isCorporate]);

  // BYOK Gemini API Key (cifrada no backend AES-256-GCM) & Monthly AI Quota State
  const [userGeminiKey, setUserGeminiKey] = useState<string>('');
  const [hasSavedByokKey, setHasSavedByokKey] = useState<boolean>(false);
  const [maskedByokKey, setMaskedByokKey] = useState<string | null>(null);
  const [isSavingByok, setIsSavingByok] = useState<boolean>(false);
  const [aiQuota, setAiQuota] = useState<{
    plan: 'free' | 'essential_monthly' | 'pro_lifetime';
    used: number;
    limit: number;
    remaining: number;
    resetMonth: string;
    byokActive: boolean;
  }>({
    plan: 'pro_lifetime',
    used: 0,
    limit: 150,
    remaining: 150,
    resetMonth: '',
    byokActive: false,
  });

  useEffect(() => {
    // Limpa qualquer chave legada em texto puro do navegador (agora cifrada apenas no backend)
    clearByokGeminiKey();
    let mounted = true;
    AiConversationalService.fetchAiQuotaStatus().then((q) => {
      if (mounted) setAiQuota(q);
    });
    if (isOwner) {
      fetchWithAuthRetry(`${getApiBaseUrl()}/api/ai/byok`, { method: 'GET' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { configured?: boolean; maskedKey?: string | null } | null) => {
          if (!mounted || !data) return;
          setHasSavedByokKey(Boolean(data.configured));
          setMaskedByokKey(data.maskedKey || null);
        })
        .catch(() => undefined);
    }
    return () => {
      mounted = false;
    };
  }, [hasSavedByokKey, context.type, isOwner]);

  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const fullNameInputRef = useRef<HTMLInputElement | null>(null);



  // Reload profile whenever the active workspace context changes
  useEffect(() => {
    const loaded = AppStorage.getProfile(context.type);
    const authEmail = getFirebaseAuthClient()?.currentUser?.email || userEmail || '';
    const isPlaceholderEmail =
      !loaded.email?.trim() ||
      loaded.email === 'hector.julian@escorp.systems' ||
      loaded.email === 'contato@minhaempresa.com.br';
    const isMasterAccount = isOwner;
    const shouldPrefillEscorp =
      isMasterAccount &&
      isCorporate &&
      (!loaded.fullName?.trim() || loaded.fullName === 'Minha Empresa Ltda' || loaded.fullName === 'Minha Empresa');
    const hydratedProfile: UserProfileData = shouldPrefillEscorp
      ? {
          ...loaded,
          fullName: 'ESCORP I.D.S.',
          username: '@escorpids',
          profession: loaded.profession?.trim() || 'Inteligência Comercial & Tecnologia',
          segment: loaded.segment?.trim() || 'SaaS B2B & Copiloto IA',
          email: authEmail || loaded.email,
        }
      : {
          ...loaded,
          email: isPlaceholderEmail && authEmail ? authEmail : loaded.email,
        };
    if (shouldPrefillEscorp) {
      AppStorage.saveProfile('CORPORATE', hydratedProfile);
    }

    setProfile(hydratedProfile);
    // Estado inicial sempre zerado ao abrir Configurações
    setActiveTeamCode(null);
    setCodeExpiresAt(null);
    setCodeRemainingSec(0);
    setCodeCopied(false);
    setLinkCodeInput('');
    setLinkUsernameInput(hydratedProfile.linkedCompany?.companyUsername || '');
    setLinkStatusMessage(null);
    setLookupCompanyInfo(null);
    setLookupError(null);
    lastLookedUpCodeRef.current = '';
    userTouchedFormRef.current = false;
    setIsEditing(!Boolean(hydratedProfile.fullName?.trim() && hydratedProfile.profession?.trim()));

    const authUid = getFirebaseAuthClient()?.currentUser?.uid;
    if (authUid) {
      void CloudSyncService.pullWorkspaceFromCloud(authUid, isCorporate ? 'empresa' : 'individual');
    }
  }, [context.type, userEmail, isOwner, isCorporate]);

  useEffect(() => {
    const syncFromCloudIfIdle = () => {
      if (userTouchedFormRef.current) return;
      const latest = AppStorage.getProfile(context.type);
      const authEmail = getFirebaseAuthClient()?.currentUser?.email || userEmail || '';
      const hydrated: UserProfileData = {
        ...latest,
        email: latest.email?.trim() ? latest.email : authEmail,
      };
      setProfile(hydrated);
      setLinkUsernameInput(hydrated.linkedCompany?.companyUsername || '');
      if (hydrated.fullName?.trim() && hydrated.profession?.trim()) {
        setIsEditing(false);
        setForceCustomProfession(false);
        setForceCustomArea(false);
      }
    };

    const onWindowFocus = () => {
      const authUid = getFirebaseAuthClient()?.currentUser?.uid;
      if (authUid && !userTouchedFormRef.current) {
        void CloudSyncService.pullWorkspaceFromCloud(authUid, isCorporate ? 'empresa' : 'individual');
      }
    };

    window.addEventListener('opensketch:cloud-synced', syncFromCloudIfIdle);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('opensketch:cloud-synced', syncFromCloudIfIdle);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [context.type, userEmail, isCorporate]);

  // Timer regressivo de 60 segundos com auto-destruição aos 00:00
  useEffect(() => {
    if (!activeTeamCode || !codeExpiresAt) return;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((codeExpiresAt - Date.now()) / 1000));
      setCodeRemainingSec(remaining);
      if (remaining <= 0) {
        AppStorage.clearCompanyTeamLinkCode();
        setActiveTeamCode(null);
        setCodeExpiresAt(null);
        setCodeCopied(false);
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [activeTeamCode, codeExpiresAt, profile.username]);

  useEffect(() => {
    if (confirmModalMode === 'NONE') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setConfirmModalMode('NONE');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmModalMode]);


  // Cover image change with Security Armor (1200x400 max)
  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!isEditing) return;
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const validated = await sanitizeAndCompressImage(file, 1200, 0.82);
      // Redimensiona proporcionalmente para capa (máx 1200x400)
      const img = new Image();
      const finalCover = await new Promise<string>((resolve) => {
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const ratio = Math.min(1200 / img.width, 400 / img.height, 1);
          canvas.width = Math.max(1, Math.round(img.width * ratio));
          canvas.height = Math.max(1, Math.round(img.height * ratio));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(validated);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/webp', 0.82) || canvas.toDataURL('image/jpeg', 0.82));
        };
        img.onerror = () => resolve(validated);
        img.src = validated;
      });
      setProfile((prev) => ({ ...prev, coverImage: finalCover, coverUrl: finalCover }));
      showToast('✓ Preview da capa atualizado! Clique em "Salvar Dados do Perfil" para gravar.');
    } catch (err: unknown) {
      const msg = err instanceof Error && err.message ? err.message : 'Arquivo não permitido. Envie apenas fotos válidas JPG, PNG ou WEBP.';
      showToast(msg, 4500);
    }
  };

  // Profile photo change with Security Armor (256x256 max)
  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!isEditing) return;
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const compressed = await sanitizeAndCompressImage(file, 256, 0.85);
      setProfile((prev) => ({ ...prev, profilePhoto: compressed, avatarUrl: compressed }));
      showToast('✓ Preview da foto atualizado! Clique em "Salvar Dados do Perfil" para gravar.');
    } catch (err: unknown) {
      const msg = err instanceof Error && err.message ? err.message : 'Arquivo não permitido. Envie apenas fotos válidas JPG, PNG ou WEBP.';
      showToast(msg, 4500);
    }
  };

  // Save profile fields with sanitization and verified cloud sync
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isEditing || isSavingProfile) return;

    const activeTaxRegime = isCorporate ? profile.taxRegime || 'informal' : undefined;
    const requiresCnpj = isCorporate && activeTaxRegime !== 'informal';
    const cleanCnpjDigits = (profile.companyCnpj || '').replace(/\D/g, '').slice(0, 14);
    if (requiresCnpj) {
      const cnpjCheck = validateCpfCnpj(cleanCnpjDigits);
      if (cleanCnpjDigits.length !== 14 || cnpjCheck.status !== 'valid' || cnpjCheck.type !== 'CNPJ') {
        showToast('⚠️ Informe um Número do CNPJ válido com 14 dígitos antes de salvar.', 4500);
        return;
      }
    }

    setIsSavingProfile(true);
    try {
      const normalizedCover = profile.coverUrl || profile.coverImage || null;
      const normalizedAvatar = profile.avatarUrl || profile.profilePhoto || null;
      const cleanProfession = sanitizeCustomProfessionText(sanitizePlainText(profile.profession), 100);
      const cleanSegment = profile.segment
        ? sanitizeCustomProfessionText(sanitizePlainText(profile.segment), 120)
        : '';
      const cleanPhone = profile.phone ? sanitizePhone(profile.phone) : '';
      const sanitizedProfile: UserProfileData = {
        ...profile,
        fullName: sanitizePlainText(profile.fullName) || (isCorporate ? 'Minha Empresa' : 'Meu Trabalho'),
        username: sanitizePlainText(profile.username) || '@usuario',
        profession: cleanProfession,
        segment: cleanSegment,
        clientRegistrationModeOverride:
          profile.clientRegistrationModeOverride === 'full' || profile.clientRegistrationModeOverride === 'rapid'
            ? profile.clientRegistrationModeOverride
            : null,
        phone: cleanPhone,
        email: sanitizeEmail(profile.email) || userEmail,
        ...(isCorporate
          ? {
              taxRegime: activeTaxRegime,
              defaultTaxRate:
                activeTaxRegime === 'cnpj_tecnico'
                  ? getCnpjTecnicoRateByProfession(cleanProfession, cleanSegment).ratePct
                  : profile.defaultTaxRate,
              companyCnpj: requiresCnpj ? formatCnpjMask(cleanCnpjDigits) : '',
            }
          : {
              companyCnpj: undefined,
            }),
        coverImage: normalizedCover,
        coverUrl: null,
        profilePhoto: normalizedAvatar,
        avatarUrl: null,
        onboardingCompleted: Boolean(cleanProfession.trim()),
        profileUpdatedAt: Date.now(),
      };

      // Valida unicidade/posse do @ corporativo no backend antes de salvar
      if (isCorporate && getFirebaseAuthClient()?.currentUser && getApiBaseUrl()) {
        try {
          const claimRes = await fetchWithAuthRetry(`${getApiBaseUrl()}/api/team/handle/claim`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              companyUsername: sanitizedProfile.username,
              companyName: sanitizedProfile.fullName,
            }),
          });
          const claimData = (await claimRes.json().catch(() => ({}))) as {
            companyUsername?: string;
            message?: string;
          };
          if (!claimRes.ok) {
            showToast(
              claimData.message ||
                'Este nome de usuário (@) já está em uso ou é inválido. Escolha outro @ exclusivo.',
              5000
            );
            return;
          }
          if (claimData.companyUsername) {
            sanitizedProfile.username = claimData.companyUsername;
          }
        } catch (err: unknown) {
          logClientWarning('ConfiguracoesView.claimHandle', err);
        }
      }
      AppStorage.saveProfile(context.type, sanitizedProfile);
      // Sincroniza displayName no Firebase Auth quando o usuário edita o nome pessoal em Configurações
      if (!isCorporate && sanitizedProfile.fullName && !/^(meu trabalho|usu[aá]rio)$/i.test(sanitizedProfile.fullName.trim())) {
        try {
          const authUser = getFirebaseAuthClient()?.currentUser;
          if (authUser && authUser.displayName !== sanitizedProfile.fullName) {
            await updateProfile(authUser, { displayName: sanitizedProfile.fullName });
          }
        } catch {
          // Melhor esforço — não bloqueia o salvamento do perfil no Firestore
        }
      }
      const synced = await CloudSyncService.pushCurrentWorkspaceNow(context.type);
      const confirmedProfile = AppStorage.getProfile(context.type);
      setProfile(confirmedProfile);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('opensketch:profile-updated', { detail: confirmedProfile }));
      }
      userTouchedFormRef.current = false;
      setForceCustomProfession(false);
      setForceCustomArea(false);
      setIsEditing(false);
      if (synced) {
        showToast('✓ Perfil atualizado e sincronizado na nuvem!');
      } else {
        showToast(
          '⚠️ Perfil salvo neste dispositivo, mas não foi possível sincronizar na nuvem agora. Verifique sua conexão.',
          5000
        );
      }
    } finally {
      setIsSavingProfile(false);
    }
  };

  // "Baixar meus dados" - downloads exclusively active environment data
  const handleDownloadActiveData = () => {
    const clients = AppStorage.getClients(context.type);
    const documents = AppStorage.getDocuments(context.type);
    const metas = AppStorage.getMetas(context.type);
    const ads = AppStorage.getAds(context.type);
    const financeSim = AppStorage.getFinancialSim(context.type);
    const teamMembers = isCorporate ? AppStorage.getTeamMembers() : [];
    const leads = isCorporate ? AppStorage.getLeads() : [];
    const dateStr = new Date().toLocaleString('pt-BR');

    const htmlContent = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Meus Dados (${isCorporate ? 'Minha Empresa' : 'Meu Trabalho'}) — opensketch</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 40px; color: #1E293B; background: #F8FAFC; line-height: 1.6; }
    .container { max-width: 900px; margin: 0 auto; background: #FFFFFF; padding: 40px; border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.06); }
    h1 { color: #0F172A; border-bottom: 2px solid #E2E8F0; padding-bottom: 12px; margin-bottom: 20px; font-size: 26px; }
    h2 { color: #1E40AF; margin-top: 32px; border-bottom: 1px solid #E2E8F0; padding-bottom: 8px; font-size: 18px; }
    table { width: 100%; border-collapse: collapse; margin-top: 14px; margin-bottom: 24px; font-size: 14px; }
    th, td { border: 1px solid #E2E8F0; padding: 10px 14px; text-align: left; }
    th { background-color: #F1F5F9; color: #475569; font-weight: 600; }
    .header-info { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; background: #F8FAFC; padding: 16px; border-radius: 8px; margin-bottom: 24px; font-size: 14px; }
    .badge { display: inline-block; padding: 3px 8px; border-radius: 4px; font-size: 12px; font-weight: 600; background: #E0E7FF; color: #3730A3; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Relatório de Dados — opensketch (ESCORP IDS)</h1>
    <div class="header-info">
      <div><strong>Ambiente de Origem:</strong> ${isCorporate ? 'Minha Empresa (Corporativo)' : 'Meu Trabalho (Individual)'}</div>
      <div><strong>Nome do Perfil:</strong> ${escapeHtml(profile.fullName)} (${escapeHtml(profile.username)})</div>
      <div><strong>E-mail:</strong> ${escapeHtml(profile.email)}</div>
      <div><strong>Profissão / Ramo:</strong> ${escapeHtml(profile.profession)}</div>
      <div><strong>Data de Exportação:</strong> ${escapeHtml(dateStr)}</div>
    </div>

    <h2>1. Clientes Cadastrados (${clients.length})</h2>
    ${
      clients.length === 0
        ? '<p>Nenhum cliente cadastrado neste ambiente.</p>'
        : `<table>
            <thead>
              <tr>
                <th>Nome / Razão Social</th>
                <th>Telefone</th>
                <th>E-mail</th>
                <th>Documento</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${clients
                .map(
                  (c) => `
                <tr>
                  <td><strong>${escapeHtml(c.name)}</strong></td>
                  <td>${escapeHtml(c.phone || '-')}</td>
                  <td>${escapeHtml(c.email || '-')}</td>
                  <td>${escapeHtml(c.documentTaxId || '-')}</td>
                  <td><span class="badge">${escapeHtml(c.status)}</span></td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>`
    }

    <h2>2. Anúncios e Criativos (${ads.length})</h2>
    ${
      ads.length === 0
        ? '<p>Nenhum anúncio cadastrado neste ambiente.</p>'
        : `<table>
            <thead>
              <tr>
                <th>Título da Ideia</th>
                <th>Formato</th>
                <th>Legenda / Roteiro</th>
                <th>Data</th>
              </tr>
            </thead>
            <tbody>
              ${ads
                .map(
                  (a) => `
                <tr>
                  <td><strong>${escapeHtml(a.title)}</strong></td>
                  <td>${escapeHtml(a.aspectRatioLabel || a.format)}</td>
                  <td>${escapeHtml(a.caption || '-')}</td>
                  <td>${escapeHtml(a.lastUpdated)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>`
    }

    <h2>3. Progresso e Metas do Trabalho</h2>
    <table>
      <thead>
        <tr>
          <th>Objetivo Ativo</th>
          <th>Progresso Concluído</th>
          <th>Ciclo</th>
          <th>Prazo</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>${escapeHtml(metas.goalTitle || 'Meta Geral')}</strong></td>
          <td><strong style="color: #059669; font-size: 16px;">${Math.min(
            100,
            Math.round((metas.realizadoTotal / (metas.metaTotal || 100)) * 100)
          )}%</strong></td>
          <td>${escapeHtml(metas.cycleName)}</td>
          <td>${escapeHtml(metas.deadline)}</td>
        </tr>
      </tbody>
    </table>

    <h2>4. Arquivos na Biblioteca (${documents.length})</h2>
    ${
      documents.length === 0
        ? '<p>Nenhum arquivo na biblioteca deste ambiente.</p>'
        : `<table>
            <thead>
              <tr>
                <th>Identificador</th>
                <th>Nome do Arquivo</th>
                <th>Categoria</th>
                <th>Tamanho</th>
                <th>Data de Inclusão</th>
              </tr>
            </thead>
            <tbody>
              ${documents
                .map(
                  (d) => `
                <tr>
                  <td>${escapeHtml(d.id)}</td>
                  <td><strong>${escapeHtml(d.fileName)}</strong></td>
                  <td>${escapeHtml(d.category)}</td>
                  <td>${(d.fileSizeBytes / 1024).toFixed(1)} KB</td>
                  <td>${escapeHtml(d.uploadedAt)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>`
    }

    <h2>5. Simulação Financeira (${financeSim.hasSimulated === 'true' ? 'Salva' : 'Sem simulação ativa'})</h2>
    ${
      financeSim.hasSimulated === 'true'
        ? `<table>
            <thead>
              <tr>
                <th>Campo</th>
                <th>Valor</th>
              </tr>
            </thead>
            <tbody>
              ${Object.entries(financeSim)
                .filter(([, val]) => val !== undefined && val !== '')
                .map(
                  ([k, val]) => `
                <tr>
                  <td><strong>${escapeHtml(k)}</strong></td>
                  <td>${escapeHtml(String(val))}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>`
        : '<p>Nenhuma simulação financeira ativa registrada neste ambiente.</p>'
    }
    ${
      isCorporate
        ? `
    <h2>6. Equipe Corporativa (${teamMembers.length})</h2>
    ${
      teamMembers.length === 0
        ? '<p>Nenhum colaborador cadastrado.</p>'
        : `<table>
            <thead>
              <tr>
                <th>Nome</th>
                <th>Função</th>
                <th>Status</th>
                <th>Comissão (%)</th>
              </tr>
            </thead>
            <tbody>
              ${teamMembers
                .map(
                  (m) => `
                <tr>
                  <td><strong>${escapeHtml(m.name)}</strong></td>
                  <td>${escapeHtml(m.profession || m.handleOrEmail || '-')}</td>
                  <td>${escapeHtml(m.status || '-')}</td>
                  <td>${escapeHtml(String(m.commissionPct ?? 0))}%</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>`
    }

    <h2>7. Leads B2B Prospectados (${leads.length})</h2>
    ${
      leads.length === 0
        ? '<p>Nenhum lead B2B salvo neste ambiente.</p>'
        : `<table>
            <thead>
              <tr>
                <th>Empresa</th>
                <th>Segmento</th>
                <th>Região</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${leads
                .map(
                  (l) => `
                <tr>
                  <td><strong>${escapeHtml(l.companyName)}</strong></td>
                  <td>${escapeHtml(l.segment || '-')}</td>
                  <td>${escapeHtml(l.region || '-')}</td>
                  <td>${escapeHtml(l.status || '-')}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>`
    }`
        : ''
    }
  </div>
</body>
</html>`;

    const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meus-dados-opensketch-${currentEnv}-${Date.now()}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`✓ Arquivo "meus-dados-opensketch-${currentEnv}.html" baixado!`);
  };

  const supportEmail = 'suporte@escorpids.com.br';
  const supportSubject = 'Suporte opensketch — Solicitação de Ajuda';
  const supportBody = `Olá, equipe de suporte do opensketch!\n\nPreciso de ajuda com a plataforma. Seguem os detalhes:\n\n- Ambiente utilizado (Meu Trabalho ou Minha Empresa): \n- O que está acontecendo / Minha dúvida: \n\nAguardo retorno. Obrigado(a)!`;
  const supportMailtoUrl = `mailto:${supportEmail}?subject=${encodeURIComponent(supportSubject)}&body=${encodeURIComponent(supportBody)}`;

  // Theme styling helpers
  const cardBg = isLight ? '#FFFFFF' : '#1C1E22';
  const borderColor = isLight ? '#E2E8F0' : '#272C34';
  const textColor = isLight ? '#0F172A' : '#D9DEE4';
  const mutedText = isLight ? '#64748B' : '#8A96A3';
  const inputBg = isLight ? '#F1F5F9' : '#121417';

  return (
    <div className="responsive-view-container" style={{ flex: 1, overflowY: 'auto', boxSizing: 'border-box' }}>
      {/* Toast Feedback */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="responsive-toast"
          style={{
            position: 'fixed',
            bottom: '28px',
            right: '28px',
            backgroundColor: isLight ? '#FFFFFF' : '#1C1E22',
            border: '1px solid #10B981',
            borderRadius: '10px',
            padding: '14px 22px',
            color: isLight ? '#0F172A' : '#D9DEE4',
            fontSize: '14px',
            fontWeight: 500,
            boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span style={{ color: '#10B981', fontSize: '18px' }}>✓</span>
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Hidden file inputs */}
      <input
        ref={coverInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={handleCoverUpload}
      />
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={handlePhotoUpload}
      />

      {/* Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '28px',
          borderBottom: `1px solid ${borderColor}`,
          paddingBottom: '20px',
        }}
      >
        <div>
          <h1 style={{ margin: '0 0 6px 0', fontSize: '24px', fontWeight: 700, color: textColor }}>
            Configurações e Perfil
          </h1>
          <p style={{ margin: 0, fontSize: '14px', color: mutedText }}>
            Centralize suas preferências, edite os dados do seu perfil e gerencie suas configurações com segurança.
          </p>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '28px', maxWidth: '880px' }}>
        {/* ================= 1. IDENTIDADE VISUAL: CAPA E FOTO DE PERFIL ================= */}
        <div
          style={{
            backgroundColor: cardBg,
            border: `1px solid ${borderColor}`,
            borderRadius: '16px',
            padding: '24px 28px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.06)',
          }}
        >
          <style>{`
            .opensketch-profile-input:-webkit-autofill,
            .opensketch-profile-input:-webkit-autofill:hover,
            .opensketch-profile-input:-webkit-autofill:focus,
            .opensketch-profile-input:-webkit-autofill:active {
              -webkit-box-shadow: 0 0 0 1000px ${inputBg} inset !important;
              box-shadow: 0 0 0 1000px ${inputBg} inset !important;
              -webkit-text-fill-color: ${textColor} !important;
              caret-color: ${textColor} !important;
              transition: background-color 9999s ease-out 0s;
            }
          `}</style>
          <h2 style={{ margin: '0 0 6px 0', fontSize: '17px', fontWeight: 600, color: textColor }}>
            Foto de Perfil e Imagem de Capa ({isCorporate ? 'Minha Empresa' : 'Meu Trabalho'})
          </h2>
          <p style={{ margin: '0 0 20px 0', fontSize: '13px', color: mutedText }}>
            Personalize a imagem de capa e a foto deste ambiente. As fotos ficam salvas exclusivamente aqui.
          </p>

          {/* Banner de Capa */}
          <div style={{ position: 'relative', marginBottom: '60px' }}>
            <div
              style={{
                width: '100%',
                height: '180px',
                borderRadius: '14px',
                border: `1px solid ${borderColor}`,
                overflow: 'hidden',
                position: 'relative',
                backgroundColor: isCorporate ? '#1B2430' : '#1A2228',
                backgroundImage: (profile.coverUrl || profile.coverImage)
                  ? `url(${profile.coverUrl || profile.coverImage})`
                  : isCorporate
                  ? 'linear-gradient(135deg, #1C232B 0%, #253342 60%, #3D5A73 100%)'
                  : 'linear-gradient(135deg, #1C232B 0%, #203831 60%, #10B981 100%)',
                backgroundSize: 'cover',
                backgroundPosition: 'center',
              }}
            >
              <button
                type="button"
                disabled={!isEditing}
                onClick={() => isEditing && coverInputRef.current?.click()}
                title={isEditing ? 'Escolha uma imagem do computador para a capa deste ambiente' : 'Clique em "Editar Perfil" abaixo para alterar a capa'}
                style={{
                  position: 'absolute',
                  top: '14px',
                  right: '14px',
                  backgroundColor: 'rgba(18, 20, 23, 0.75)',
                  backdropFilter: 'blur(6px)',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  color: '#FFFFFF',
                  borderRadius: '8px',
                  padding: '8px 14px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: isEditing ? 'pointer' : 'not-allowed',
                  opacity: isEditing ? 1 : 0.48,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>📷</span>
                <span>Alterar Capa</span>
              </button>
            </div>

            {/* Foto de Perfil sobreposta */}
            <div
              style={{
                position: 'absolute',
                bottom: '-40px',
                left: '16px',
                right: '16px',
                display: 'flex',
                alignItems: 'flex-end',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <div
                style={{
                  width: '94px',
                  height: '94px',
                  borderRadius: '50%',
                  backgroundColor: isCorporate ? '#3D5A73' : '#2C4257',
                  border: `4px solid ${cardBg}`,
                  boxShadow: '0 6px 18px rgba(0,0,0,0.3)',
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {(profile.avatarUrl || profile.profilePhoto) ? (
                  <img
                    src={profile.avatarUrl || profile.profilePhoto || ''}
                    alt="Foto de Perfil"
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  <span style={{ fontSize: '32px', fontWeight: 700, color: '#FFFFFF' }}>
                    {profile.fullName.slice(0, 2).toUpperCase()}
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={!isEditing}
                onClick={() => isEditing && photoInputRef.current?.click()}
                title={isEditing ? 'Escolha uma foto para este ambiente' : 'Clique em "Editar Perfil" abaixo para trocar a foto'}
                style={{
                  backgroundColor: isLight ? '#FFFFFF' : '#1C1E22',
                  border: `1px solid ${borderColor}`,
                  color: textColor,
                  borderRadius: '8px',
                  padding: '6px 14px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: isEditing ? 'pointer' : 'not-allowed',
                  opacity: isEditing ? 1 : 0.48,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
                }}
              >
                <span>📷</span>
                <span>Trocar Foto de Perfil</span>
              </button>
            </div>
          </div>
        </div>

        {/* ================= 3. DADOS PESSOAIS E CADASTRAIS ================= */}
        <div
          style={{
            backgroundColor: cardBg,
            border: `1px solid ${borderColor}`,
            borderRadius: '16px',
            padding: '24px 28px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.06)',
          }}
        >
          <style>{`
            .opensketch-profile-input:-webkit-autofill,
            .opensketch-profile-input:-webkit-autofill:hover,
            .opensketch-profile-input:-webkit-autofill:focus,
            .opensketch-profile-input:-webkit-autofill:active {
              -webkit-box-shadow: 0 0 0 1000px ${inputBg} inset !important;
              box-shadow: 0 0 0 1000px ${inputBg} inset !important;
              -webkit-text-fill-color: ${textColor} !important;
              caret-color: ${textColor} !important;
              transition: background-color 9999s ease-out 0s;
            }
          `}</style>
          <h2 style={{ margin: '0 0 6px 0', fontSize: '17px', fontWeight: 600, color: textColor }}>
            Dados Cadastrais do Perfil
          </h2>
          <p style={{ margin: '0 0 20px 0', fontSize: '13px', color: mutedText }}>
            Informações salvas e apresentadas exclusivamente no contexto de {isCorporate ? 'Minha Empresa' : 'Meu Trabalho'}.
          </p>

          <form onSubmit={handleSaveProfile} onChange={() => { userTouchedFormRef.current = true; }}>
            {(() => {
              const fieldStyle: React.CSSProperties = {
                width: '100%',
                padding: '11px 14px',
                backgroundColor: inputBg,
                border: `1px solid ${isEditing ? '#4A7296' : borderColor}`,
                borderRadius: '8px',
                color: textColor,
                fontSize: '14px',
                outline: 'none',
                boxSizing: 'border-box',
                opacity: isEditing ? 1 : 0.72,
                cursor: isEditing ? 'text' : 'not-allowed',
                transition: 'border-color 0.15s ease, opacity 0.15s ease',
              };
              return (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '16px', marginBottom: '20px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: mutedText, marginBottom: '6px' }}>
                      Nome Completo / Razão Social
                    </label>
                    <input
                      ref={fullNameInputRef}
                      type="text"
                      required
                      disabled={!isEditing}
                      value={profile.fullName}
                      onChange={(e) => setProfile({ ...profile, fullName: e.target.value })}
                      style={fieldStyle}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: mutedText, marginBottom: '6px' }}>
                      Nome de Usuário (@)
                    </label>
                    <input
                      type="text"
                      required
                      disabled={!isEditing}
                      value={profile.username}
                      onChange={(e) => setProfile({ ...profile, username: e.target.value })}
                      style={fieldStyle}
                    />
                  </div>

                  {(() => {
                    const resolvedProf = resolveProfessionConfig(
                      profile.profession,
                      profile.segment,
                      profile.clientRegistrationModeOverride
                    );
                    const catalogMatch = forceCustomProfession ? null : resolvedProf.config;
                    const availableAreas = catalogMatch?.areas || FALLBACK_FREE_PROFESSION_AREAS;
                    const isCustomProfession =
                      forceCustomProfession || (!catalogMatch && Boolean(profile.profession?.trim()));
                    const selectProfessionValue = isCustomProfession
                      ? '__custom__'
                      : catalogMatch
                      ? catalogMatch.title
                      : '';
                    const matchedArea = availableAreas.find(
                      (a) => a.toLowerCase() === (profile.segment || '').trim().toLowerCase()
                    );
                    const isCustomArea =
                      forceCustomArea || (Boolean(profile.segment?.trim()) && !matchedArea);
                    const selectAreaValue = isCustomArea
                      ? '__custom_area__'
                      : matchedArea || '';

                    return (
                      <>
                        <div>
                          <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: mutedText, marginBottom: '6px' }}>
                            {isCorporate ? 'Atividade Principal da Empresa' : 'Profissão / Ocupação Principal'}
                          </label>
                          <select
                            disabled={!isEditing}
                            value={selectProfessionValue}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === '__custom__') {
                                setForceCustomProfession(true);
                                setProfile({
                                  ...profile,
                                  profession: isCustomProfession ? profile.profession : '',
                                  clientRegistrationModeOverride: null,
                                });
                                return;
                              }
                              setForceCustomProfession(false);
                              setForceCustomArea(false);
                              const nextCfg = PROFESSIONS_CONFIG.find((p) => p.title === val);
                              setProfile({
                                ...profile,
                                profession: val,
                                segment: nextCfg?.areas[0] || '',
                                clientRegistrationModeOverride: null,
                              });
                            }}
                            style={{ ...fieldStyle, marginBottom: isCustomProfession ? '8px' : 0 }}
                          >
                            <option value="">Selecione uma profissão...</option>
                            {PROFESSIONS_CONFIG.map((item) => (
                              <option key={item.id} value={item.title}>
                                {item.icon} {item.title}
                              </option>
                            ))}
                            <option value="__custom__">Outra profissão (digitar manualmente)</option>
                          </select>
                          {isCustomProfession && (
                            <input
                              type="text"
                              required
                              maxLength={100}
                              disabled={!isEditing}
                              value={profile.profession}
                              onChange={(e) =>
                                setProfile({
                                  ...profile,
                                  profession: e.target.value.slice(0, 100),
                                  clientRegistrationModeOverride: null,
                                })
                              }
                              placeholder={
                                isCorporate
                                  ? 'Ex: Perícia Contábil, Despachante Imobiliário...'
                                  : 'Digite sua profissão (ex: Perito Judicial, Barbeiro...)'
                              }
                              style={{ ...fieldStyle, marginTop: '8px' }}
                            />
                          )}
                          <div
                            style={{
                              marginTop: '8px',
                              fontSize: '11.5px',
                              color: mutedText,
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              gap: '8px',
                            }}
                          >
                            <span>
                              Modo de cadastro de clientes:{' '}
                              <strong style={{ color: resolvedProf.clientRegistrationMode === 'full' ? '#93C5FD' : '#6EE7B7' }}>
                                {resolvedProf.clientRegistrationMode === 'full'
                                  ? 'Ficha Completa (Nome, Tel, E-mail, CPF/CNPJ, Endereço)'
                                  : 'Ficha Rápida (Nome e Telefone / WhatsApp)'}
                              </strong>{' '}
                              <span style={{ opacity: 0.8 }}>
                                ({resolvedProf.isModeOverridden ? 'manual' : 'automático'})
                              </span>
                            </span>
                            {isEditing && (
                              <button
                                type="button"
                                onClick={() => {
                                  const nextMode = resolvedProf.clientRegistrationMode === 'full' ? 'rapid' : 'full';
                                  setProfile({
                                    ...profile,
                                    clientRegistrationModeOverride:
                                      nextMode === resolvedProf.detectedClientRegistrationMode ? null : nextMode,
                                  });
                                }}
                                style={{
                                  background: 'none',
                                  border: `1px solid ${borderColor}`,
                                  borderRadius: '6px',
                                  color: textColor,
                                  fontSize: '11px',
                                  padding: '2px 8px',
                                  cursor: 'pointer',
                                }}
                              >
                                Alternar para {resolvedProf.clientRegistrationMode === 'full' ? 'Ficha Rápida' : 'Ficha Completa'}
                              </button>
                            )}
                          </div>
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: mutedText, marginBottom: '6px' }}>
                            Área de Atuação / Subnicho
                          </label>
                          <select
                            disabled={!isEditing}
                            value={selectAreaValue}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === '__custom_area__') {
                                setForceCustomArea(true);
                                setProfile({ ...profile, segment: isCustomArea ? profile.segment : '' });
                                return;
                              }
                              setForceCustomArea(false);
                              setProfile({ ...profile, segment: val });
                            }}
                            style={fieldStyle}
                          >
                            <option value="">Selecione o subnicho...</option>
                            {availableAreas.map((area) => (
                              <option key={area} value={area}>
                                {area}
                              </option>
                            ))}
                            <option value="__custom_area__">Outro subnicho (digitar manualmente)</option>
                          </select>
                          {isCustomArea && (
                            <input
                              type="text"
                              required
                              maxLength={120}
                              disabled={!isEditing}
                              value={profile.segment || ''}
                              onChange={(e) =>
                                setProfile({
                                  ...profile,
                                  segment: e.target.value.slice(0, 120),
                                })
                              }
                              placeholder="Digite seu subnicho ou especialidade..."
                              style={{ ...fieldStyle, marginTop: '8px' }}
                            />
                          )}
                        </div>
                      </>
                    );
                  })()}

                  {isCorporate && (
                    <div>
                      <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: mutedText, marginBottom: '6px' }}>
                        Regime Tributário Padrão da Empresa (Alíquota de Imposto)
                      </label>
                      <select
                        disabled={!isEditing}
                        value={profile.taxRegime || 'informal'}
                        onChange={(e) => {
                          const selected = TAX_REGIME_OPTIONS.find((r) => r.id === e.target.value);
                          if (!selected) return;
                          const resolvedRate =
                            selected.id === 'cnpj_tecnico'
                              ? getCnpjTecnicoRateByProfession(profile.profession, profile.segment).ratePct
                              : selected.rate;
                          setProfile({
                            ...profile,
                            taxRegime: selected.id,
                            defaultTaxRate: resolvedRate,
                            ...(selected.id === 'informal' ? { companyCnpj: '' } : {}),
                          });
                        }}
                        style={{
                          ...fieldStyle,
                          cursor: isEditing ? 'pointer' : 'not-allowed',
                        }}
                      >
                        {TAX_REGIME_OPTIONS.map((regime) => (
                          <option key={regime.id} value={regime.id}>
                            {regime.label}
                          </option>
                        ))}
                      </select>
                      {profile.taxRegime === 'cnpj_tecnico' ? (() => {
                        const cnpjTecInfo = getCnpjTecnicoRateByProfession(profile.profession, profile.segment);
                        return (
                          <div style={{ fontSize: '11.5px', color: '#93C5FD', marginTop: '6px', lineHeight: 1.45 }}>
                            Referência 2027 para sua profissão ({cnpjTecInfo.reductionLabel}): ~
                            {cnpjTecInfo.ratePct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%
                            {' '}nominal (CBS/IBS) — editável na calculadora; IRPF/INSS seguem à parte no CPF.
                          </div>
                        );
                      })() : (
                        <div style={{ fontSize: '11.5px', color: mutedText, marginTop: '6px' }}>
                          Essa alíquota ({typeof profile.defaultTaxRate === 'number' ? `${profile.defaultTaxRate.toLocaleString('pt-BR')}%` : '0%'}) já vem preenchida automaticamente na calculadora do Centro de Inteligência.
                        </div>
                      )}

                      {(profile.taxRegime || 'informal') !== 'informal' && (() => {
                        const rawDigits = (profile.companyCnpj || '').replace(/\D/g, '');
                        const cnpjValidation = rawDigits.length > 0 ? validateCpfCnpj(rawDigits) : null;
                        const isInvalidCnpj =
                          rawDigits.length > 0 &&
                          (rawDigits.length < 14 || cnpjValidation?.status !== 'valid' || cnpjValidation?.type !== 'CNPJ');
                        return (
                          <div style={{ marginTop: '12px' }}>
                            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: mutedText, marginBottom: '6px' }}>
                              Número do CNPJ *
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              required
                              maxLength={18}
                              disabled={!isEditing}
                              value={formatCnpjMask(profile.companyCnpj || '')}
                              onChange={(e) =>
                                setProfile({
                                  ...profile,
                                  companyCnpj: formatCnpjMask(e.target.value),
                                })
                              }
                              placeholder="00.000.000/0000-00"
                              style={{
                                ...fieldStyle,
                                borderColor: isInvalidCnpj && rawDigits.length === 14 ? '#EF4444' : borderColor,
                              }}
                            />
                            {rawDigits.length > 0 && (
                              <div
                                style={{
                                  fontSize: '11.5px',
                                  marginTop: '4px',
                                  color:
                                    rawDigits.length === 14 && cnpjValidation?.status === 'valid' && cnpjValidation?.type === 'CNPJ'
                                      ? '#10B981'
                                      : rawDigits.length === 14
                                      ? '#F87171'
                                      : mutedText,
                                }}
                              >
                                {rawDigits.length === 14 && cnpjValidation?.status === 'valid' && cnpjValidation?.type === 'CNPJ'
                                  ? '✓ CNPJ válido'
                                  : rawDigits.length === 14
                                  ? 'CNPJ inválido — confira os dígitos verificadores.'
                                  : `${rawDigits.length}/14 dígitos informados`}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: mutedText, marginBottom: '6px' }}>
                      E-mail de Contato
                    </label>
                    <input
                      className="opensketch-profile-input"
                      type="email"
                      required
                      disabled={!isEditing}
                      value={profile.email}
                      onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                      style={fieldStyle}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: mutedText, marginBottom: '6px' }}>
                      Telefone / WhatsApp
                    </label>
                    <input
                      className="opensketch-profile-input"
                      type="text"
                      disabled={!isEditing}
                      value={profile.phone || ''}
                      onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                      placeholder="(11) 98765-4321"
                      style={fieldStyle}
                    />
                  </div>

                  {isCorporate ? (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <label style={{ fontSize: '13px', fontWeight: 600, color: mutedText }}>
                          Código de Vínculo da Equipe
                        </label>
                        {activeTeamCode && codeRemainingSec > 0 && (
                          <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#F59E0B', fontVariantNumeric: 'tabular-nums' }}>
                            Expira em 00:{String(codeRemainingSec).padStart(2, '0')}
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <input
                          type="text"
                          readOnly
                          value={activeTeamCode || '--------'}
                          style={{
                            ...fieldStyle,
                            flex: '1 1 130px',
                            minWidth: '130px',
                            opacity: 1,
                            cursor: 'default',
                            fontFamily: 'monospace',
                            fontWeight: 700,
                            letterSpacing: '0.14em',
                            color: activeTeamCode ? '#93C5FD' : mutedText,
                          }}
                        />
                        {activeTeamCode && codeRemainingSec > 0 && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(activeTeamCode);
                                setCodeCopied(true);
                                setTimeout(() => setCodeCopied(false), 2500);
                              } catch (err: unknown) {
      logClientWarning('ConfiguracoesView.clipboard', err);
    }
                            }}
                            title="Copiar código"
                            style={{
                              height: '42px',
                              padding: '0 12px',
                              borderRadius: '8px',
                              border: `1px solid ${borderColor}`,
                              backgroundColor: inputBg,
                              color: codeCopied ? '#10B981' : textColor,
                              fontSize: '12px',
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {codeCopied ? '✓' : 'Copiar'}
                          </button>
                        )}
                        {activeTeamCode && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const apiBase = getApiBaseUrl();
                                if (apiBase && getFirebaseAuthClient()?.currentUser) {
                                  await fetchWithAuthRetry(
                                    `${apiBase}/api/team/link-code?companyUsername=${encodeURIComponent(profile.username || '')}`,
                                    { method: 'DELETE' }
                                  );
                                }
                                AppStorage.clearCompanyTeamLinkCode();
                                setActiveTeamCode('');
                                setCodeExpiresAt(0);
                                setCodeRemainingSec(0);
                                setCodeCopied(false);
                                showToast('✓ Código de vínculo revogado imediatamente!');
                              } catch (err: unknown) {
                                logClientWarning('ConfiguracoesView.revokeTeamLinkCode', err);
                                showToast('Não foi possível revogar o código no servidor.');
                              }
                            }}
                            style={{
                              height: '42px',
                              padding: '0 12px',
                              borderRadius: '8px',
                              border: '1px solid #7F1D1D',
                              backgroundColor: 'rgba(239, 68, 68, 0.14)',
                              color: '#FCA5A5',
                              fontSize: '12px',
                              fontWeight: 700,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Revogar Código
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isGeneratingCode}
                          onClick={async () => {
                            if (isGeneratingCode) return;
                            setIsGeneratingCode(true);
                            try {
                              const apiBase = getApiBaseUrl();
                              if (!apiBase || !getFirebaseAuthClient()?.currentUser) {
                                showToast('Conecte-se à internet e faça login para gerar um código seguro no servidor.');
                                return;
                              }
                              const res = await fetchWithAuthRetry(`${apiBase}/api/team/link-code`, {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                },
                                body: JSON.stringify({
                                  companyUsername: profile.username,
                                  companyName: profile.fullName,
                                  profession: profile.profession || '',
                                  subniche: profile.segment || '',
                                }),
                              });
                              const data = (await res.json().catch(() => ({}))) as {
                                code?: string;
                                companyProfessionLabel?: string;
                                expiresAt?: number;
                                ttlSeconds?: number;
                                message?: string;
                              };
                              if (res.ok && data.code && data.expiresAt) {
                                setActiveTeamCode(data.code);
                                setActiveTeamCodeProfession(data.companyProfessionLabel || profile.profession || '');
                                setCodeExpiresAt(data.expiresAt);
                                setCodeRemainingSec(data.ttlSeconds || 90);
                                setCodeCopied(false);
                                showToast(`✓ Código temporário gerado (válido por ${data.ttlSeconds || 90}s): ${data.code}`);
                                return;
                              }
                              showToast(data.message || `Não foi possível gerar o código (HTTP ${res.status}).`);
                            } catch (err: unknown) {
                              logClientWarning('ConfiguracoesView.generateTeamLinkCode', err);
                              showToast('Não foi possível gerar o código agora. Verifique sua conexão e tente novamente.');
                            } finally {
                              setIsGeneratingCode(false);
                            }
                          }}
                          style={{
                            height: '42px',
                            padding: '0 12px',
                            borderRadius: '8px',
                            border: '1px solid #4A7296',
                            backgroundColor: '#2C4863',
                            color: '#FFFFFF',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: isGeneratingCode ? 'wait' : 'pointer',
                            opacity: isGeneratingCode ? 0.7 : 1,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {isGeneratingCode ? 'Gerando...' : 'Gerar Código'}
                        </button>
                      </div>
                      <div style={{ fontSize: '11.5px', color: mutedText, marginTop: '6px' }}>
                        {activeTeamCode ? (
                          <>
                            <div>
                              Uso único e válido por 90 segundos. Compartilhe este código e o seu @ com o colaborador.
                            </div>
                            {(activeTeamCodeProfession || profile.profession) && (
                              <div style={{ color: '#93C5FD', marginTop: '4px', fontWeight: 600 }}>
                                Válido apenas para colaboradores da profissão:{' '}
                                <strong>{activeTeamCodeProfession || profile.profession}</strong>
                              </div>
                            )}
                          </>
                        ) : (
                          'Nenhum código ativo. Clique em "Gerar Código" para criar um token criptográfico de uso único (90 segundos).'
                        )}
                      </div>
                    </div>
                  ) : (
                    <div
                      style={{
                        gridColumn: '1 / -1',
                        padding: '16px',
                        borderRadius: '10px',
                        border: `1px solid ${borderColor}`,
                        backgroundColor: inputBg,
                      }}
                    >
                      <div style={{ fontSize: '13.5px', fontWeight: 700, color: textColor, marginBottom: '10px' }}>
                        Vincular a uma Empresa
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: '420px' }}>
                        <div>
                          <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: mutedText, marginBottom: '4px' }}>
                            Código da Empresa
                          </label>
                          <input
                            className="opensketch-profile-input"
                            type="text"
                            value={linkCodeInput}
                            onChange={(e) => setLinkCodeInput(e.target.value.toUpperCase())}
                            placeholder="Cole o código Ex: ESC-A1B2C3D4E5F6"
                            style={{ ...fieldStyle, opacity: 1, cursor: 'text', fontFamily: 'monospace' }}
                          />
                          {isLookingUpCode && (
                            <div style={{ fontSize: '11.5px', color: '#93C5FD', marginTop: '4px' }}>
                              ⏳ Identificando empresa pelo código...
                            </div>
                          )}
                          {lookupCompanyInfo && !isLookingUpCode && (
                            <div style={{ fontSize: '11.5px', color: '#10B981', fontWeight: 600, marginTop: '4px', lineHeight: 1.5 }}>
                              <div>
                                ✓ Empresa identificada: {lookupCompanyInfo.companyName} ({lookupCompanyInfo.companyUsername})
                              </div>
                              {lookupCompanyInfo.companyProfessionLabel && (
                                <div style={{ color: '#93C5FD', marginTop: '2px' }}>
                                  Profissão exigida: <strong>{lookupCompanyInfo.companyProfessionLabel}</strong>
                                </div>
                              )}
                            </div>
                          )}
                          {lookupCompanyInfo &&
                            !isLookingUpCode &&
                            Boolean(lookupCompanyInfo.companyProfession || lookupCompanyInfo.companyProfessionLabel) &&
                            normalizeProfCompare(profile.profession) !==
                              normalizeProfCompare(lookupCompanyInfo.companyProfession || lookupCompanyInfo.companyProfessionLabel) && (
                              <div
                                role="alert"
                                style={{
                                  marginTop: '8px',
                                  padding: '8px 10px',
                                  borderRadius: '8px',
                                  backgroundColor: 'rgba(239, 68, 68, 0.12)',
                                  border: '1px solid #EF4444',
                                  color: '#FECACA',
                                  fontSize: '11.5px',
                                  lineHeight: 1.45,
                                }}
                              >
                                ⚠️ Este código é exclusivo para a profissão{' '}
                                <strong>{lookupCompanyInfo.companyProfessionLabel || lookupCompanyInfo.companyProfession}</strong>.
                                Sua profissão atual em Meu Trabalho é{' '}
                                <strong>{profile.profession || 'não definida'}</strong>. Altere sua profissão para continuar.
                              </div>
                            )}
                          {lookupError && !isLookingUpCode && (
                            <div style={{ fontSize: '11.5px', color: '#F87171', marginTop: '4px' }}>
                              {lookupError}
                            </div>
                          )}
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: mutedText, marginBottom: '4px' }}>
                            @ da Empresa {lookupCompanyInfo ? '(preenchido automaticamente)' : '(opcional)'}
                          </label>
                          <input
                            className="opensketch-profile-input"
                            type="text"
                            readOnly={Boolean(lookupCompanyInfo)}
                            value={linkUsernameInput}
                            onChange={(e) => setLinkUsernameInput(e.target.value)}
                            placeholder="Preenchido automaticamente ao colar o código"
                            style={{
                              ...fieldStyle,
                              opacity: lookupCompanyInfo ? 0.9 : 1,
                              cursor: lookupCompanyInfo ? 'default' : 'text',
                              borderColor: lookupCompanyInfo ? '#10B981' : borderColor,
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          disabled={
                            isLinkingCompany ||
                            Boolean(
                              lookupCompanyInfo &&
                                (lookupCompanyInfo.companyProfession || lookupCompanyInfo.companyProfessionLabel) &&
                                normalizeProfCompare(profile.profession) !==
                                  normalizeProfCompare(
                                    lookupCompanyInfo.companyProfession || lookupCompanyInfo.companyProfessionLabel
                                  )
                            )
                          }
                          onClick={async () => {
                            if (isLinkingCompany) return;
                            setIsLinkingCompany(true);
                            setLinkStatusMessage(null);
                            try {
                              const apiBase = getApiBaseUrl();
                              if (!apiBase || !getFirebaseAuthClient()?.currentUser) {
                                setLinkStatusMessage({
                                  ok: false,
                                  text: 'É necessário estar conectado e autenticado para validar o código no servidor.',
                                });
                                return;
                              }
                              const bodyPayload: {
                                code: string;
                                companyUsername?: string;
                                memberProfession?: string;
                              } = {
                                code: linkCodeInput.trim().toUpperCase(),
                                memberProfession: profile.profession || '',
                              };
                              if (linkUsernameInput.trim()) {
                                bodyPayload.companyUsername = linkUsernameInput.trim();
                              }
                              const resp = await fetchWithAuthRetry(`${apiBase}/api/team/link-account`, {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                },
                                body: JSON.stringify(bodyPayload),
                              });
                              const payload = (await resp.json().catch(() => ({}))) as {
                                ok?: boolean;
                                message?: string;
                                linkedCompany?: UserProfileData['linkedCompany'];
                              };
                              if (resp.ok && payload.ok && payload.linkedCompany) {
                                const currentPersonal = AppStorage.getProfile('PERSONAL');
                                const saved = AppStorage.saveProfile('PERSONAL', {
                                  ...currentPersonal,
                                  linkedCompany: payload.linkedCompany,
                                });
                                setProfile((prev) => ({ ...prev, linkedCompany: saved.linkedCompany }));
                                setLinkUsernameInput(saved.linkedCompany?.companyUsername || '');
                                setLinkCodeInput('');
                                setLookupCompanyInfo(null);
                                setLookupError(null);
                                lastLookedUpCodeRef.current = '';
                                window.dispatchEvent(new Event('opensketch:profile-updated'));
                                setLinkStatusMessage({
                                  ok: true,
                                  text: payload.message || '✓ Conta vinculada com sucesso!',
                                });
                                showToast(payload.message || '✓ Conta vinculada com sucesso!');
                                return;
                              }
                              setLinkStatusMessage({
                                ok: false,
                                text: payload.message || `Código inválido ou expirado (HTTP ${resp.status}).`,
                              });
                            } catch (err: unknown) {
                              logClientWarning('ConfiguracoesView.linkPersonalToCompany', err);
                              setLinkStatusMessage({
                                ok: false,
                                text: 'Sem conexão com a internet. Verifique sua rede e tente novamente.',
                              });
                            } finally {
                              setIsLinkingCompany(false);
                            }
                          }}
                          style={{
                            width: 'fit-content',
                            padding: '10px 16px',
                            borderRadius: '8px',
                            border: '1px solid #4A7296',
                            backgroundColor: '#2C4863',
                            color: '#FFFFFF',
                            fontSize: '12.5px',
                            fontWeight: 700,
                            cursor: isLinkingCompany ? 'wait' : 'pointer',
                            opacity: isLinkingCompany ? 0.7 : 1,
                          }}
                        >
                          {isLinkingCompany ? 'Vinculando...' : 'Vincular Metas'}
                        </button>
                        {linkStatusMessage && (
                          <div style={{ fontSize: '12px', color: linkStatusMessage.ok ? '#10B981' : '#F87171' }}>
                            {linkStatusMessage.text}
                          </div>
                        )}
                        {profile.linkedCompany && (
                          <div style={{ fontSize: '12px', color: '#93C5FD' }}>
                            Vínculo ativo: <strong>{profile.linkedCompany.companyName}</strong> ({profile.linkedCompany.companyUsername})
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {isEditing ? (
              <button
                key="btn-save-profile"
                type="submit"
                disabled={isSavingProfile}
                style={{
                  width: 'fit-content',
                  height: '36px',
                  padding: '6px 16px',
                  backgroundColor: '#2563EB',
                  border: 'none',
                  color: '#FFFFFF',
                  borderRadius: '7px',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  cursor: isSavingProfile ? 'wait' : 'pointer',
                  opacity: isSavingProfile ? 0.72 : 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 8px rgba(37,99,235,0.28)',
                }}
              >
                <span>💾</span>
                <span>{isSavingProfile ? 'Salvando na nuvem...' : 'Salvar Dados do Perfil'}</span>
              </button>
            ) : (
              <button
                key="btn-edit-profile"
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  userTouchedFormRef.current = true;
                  setIsEditing(true);
                  setTimeout(() => fullNameInputRef.current?.focus(), 0);
                }}
                style={{
                  width: 'fit-content',
                  height: '36px',
                  padding: '6px 16px',
                  backgroundColor: '#3D5A73',
                  border: 'none',
                  color: '#FFFFFF',
                  borderRadius: '7px',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 6px rgba(61,90,115,0.2)',
                }}
              >
                <span>✏️</span>
                <span>Editar Perfil</span>
              </button>
            )}
          </form>
        </div>

        {/* ================= 4. APARÊNCIA, CÓPIA DE DADOS E SUPORTE ================= */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: '20px' }}>
          {/* Aparência */}
          <div
            style={{
              backgroundColor: cardBg,
              border: `1px solid ${borderColor}`,
              borderRadius: '16px',
              padding: '22px 24px',
              boxShadow: '0 4px 16px rgba(0,0,0,0.06)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
            }}
          >
            <div>
              <h2 style={{ margin: '0 0 4px 0', fontSize: '16px', fontWeight: 600, color: textColor }}>
                Aparência do Sistema
              </h2>
              <p style={{ margin: '0 0 14px 0', fontSize: '13px', color: mutedText }}>
                Escolha o tema com alto contraste e máximo conforto para a visão.
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => onToggleTheme && onToggleTheme('dark')}
                style={{
                  height: '34px',
                  padding: '6px 14px',
                  backgroundColor: !isLight ? '#121417' : '#F1F5F9',
                  border: !isLight ? '1.5px solid #3D5A73' : `1px solid ${borderColor}`,
                  borderRadius: '7px',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '12px',
                  fontWeight: 600,
                  color: !isLight ? '#FFFFFF' : '#0F172A',
                }}
              >
                <span>🌙</span>
                <span>Modo Escuro</span>
              </button>

              <button
                type="button"
                onClick={() => onToggleTheme && onToggleTheme('light')}
                style={{
                  height: '34px',
                  padding: '6px 14px',
                  backgroundColor: isLight ? '#F8FAFC' : '#121417',
                  border: isLight ? '1.5px solid #2563EB' : `1px solid ${borderColor}`,
                  borderRadius: '7px',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '12px',
                  fontWeight: 600,
                  color: isLight ? '#0F172A' : '#D9DEE4',
                }}
              >
                <span>☀️</span>
                <span>Modo Claro</span>
              </button>
            </div>
          </div>

          {/* Baixar Dados */}
          <div
            style={{
              backgroundColor: cardBg,
              border: `1px solid ${borderColor}`,
              borderRadius: '16px',
              padding: '22px 24px',
              boxShadow: '0 4px 16px rgba(0,0,0,0.06)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
            }}
          >
            <div>
              <h2 style={{ margin: '0 0 4px 0', fontSize: '16px', fontWeight: 600, color: textColor }}>
                Cópia dos Meus Dados
              </h2>
              <p style={{ margin: '0 0 14px 0', fontSize: '13px', color: mutedText, lineHeight: '1.4' }}>
                Baixe um arquivo organizado contendo exclusivamente os registros deste ambiente ativo ({isCorporate ? 'Empresa' : 'Individual'}).
              </p>
            </div>

            <button
              type="button"
              onClick={handleDownloadActiveData}
              style={{
                width: 'fit-content',
                height: '34px',
                padding: '6px 14px',
                backgroundColor: inputBg,
                border: `1px solid ${borderColor}`,
                color: textColor,
                borderRadius: '7px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <span>📥</span>
              <span>Baixar meus dados</span>
            </button>
          </div>
        </div>

        {/* ================= 5. SUPORTE DIRETO POR E-MAIL ================= */}
        <div
          style={{
            backgroundColor: cardBg,
            border: `1px solid ${borderColor}`,
            borderRadius: '16px',
            padding: '22px 28px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.06)',
          }}
        >
          <h2 style={{ margin: '0 0 4px 0', fontSize: '16px', fontWeight: 600, color: textColor }}>
            Precisa de Ajuda? Fale com a Gente
          </h2>
          <p style={{ margin: '0 0 14px 0', fontSize: '13px', color: mutedText }}>
            Nossa equipe oficial de atendimento está à disposição para tirar qualquer dúvida sobre a plataforma.
          </p>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                backgroundColor: inputBg,
                padding: '8px 14px',
                borderRadius: '7px',
                border: `1px solid ${borderColor}`,
                minHeight: '34px',
                maxWidth: '100%',
                wordBreak: 'break-all',
              }}
            >
              <span style={{ fontSize: '15px' }}>✉️</span>
              <span style={{ fontSize: '13px', fontWeight: 600, color: textColor }}>
                {supportEmail}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(supportEmail);
                    setSupportEmailCopied(true);
                    showToast(`✓ E-mail ${supportEmail} copiado!`);
                    setTimeout(() => setSupportEmailCopied(false), 2500);
                  } catch {
                    showToast(`Copie manualmente: ${supportEmail}`);
                  }
                }}
                style={{
                  height: '34px',
                  padding: '0 14px',
                  backgroundColor: inputBg,
                  border: `1px solid ${borderColor}`,
                  color: textColor,
                  borderRadius: '7px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>{supportEmailCopied ? '✓' : '📋'}</span>
                <span>{supportEmailCopied ? 'E-mail copiado!' : 'Copiar e-mail'}</span>
              </button>

              <a
                href={supportMailtoUrl}
                style={{
                  height: '34px',
                  padding: '0 14px',
                  backgroundColor: '#059669',
                  color: '#FFFFFF',
                  borderRadius: '7px',
                  fontSize: '12px',
                  fontWeight: 600,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>✉️</span>
                <span>Falar com o Suporte</span>
              </a>
            </div>
          </div>

          <div
            style={{
              marginTop: '16px',
              paddingTop: '14px',
              borderTop: `1px solid ${borderColor}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '10px',
            }}
          >
            <span style={{ fontSize: '12px', color: mutedText }}>
              Documentos Legais & LGPD (ESCORP IDS):
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setLegalModalTab('privacidade')}
                style={{
                  height: '34px',
                  padding: '6px 14px',
                  backgroundColor: inputBg,
                  border: `1px solid ${borderColor}`,
                  color: textColor,
                  borderRadius: '7px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>🛡️</span>
                <span>Política de Privacidade</span>
              </button>
              <button
                type="button"
                onClick={() => setLegalModalTab('termos')}
                style={{
                  height: '34px',
                  padding: '6px 14px',
                  backgroundColor: inputBg,
                  border: `1px solid ${borderColor}`,
                  color: textColor,
                  borderRadius: '7px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>📄</span>
                <span>Termos de Uso</span>
              </button>
            </div>
          </div>
        </div>

        {/* ================= 5.4. MEU PLANO & UPGRADE ================= */}
        <div
          style={{
            backgroundColor: cardBg,
            border: `1px solid ${borderColor}`,
            borderRadius: '16px',
            padding: '24px 28px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.06)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', marginBottom: '10px' }}>
            <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 600, color: textColor }}>
              Meu Plano & Upgrade
            </h2>
            <span
              style={{
                padding: '5px 12px',
                borderRadius: '999px',
                fontSize: '12px',
                fontWeight: 700,
                backgroundColor:
                  isOwner || userPlan === 'pro_lifetime'
                    ? 'rgba(16, 185, 129, 0.14)'
                    : userPlan === 'essential_monthly'
                    ? 'rgba(59, 91, 120, 0.22)'
                    : 'rgba(148, 163, 184, 0.14)',
                border:
                  isOwner || userPlan === 'pro_lifetime'
                    ? '1px solid #10B981'
                    : userPlan === 'essential_monthly'
                    ? '1px solid #4A7296'
                    : `1px solid ${borderColor}`,
                color: isOwner || userPlan === 'pro_lifetime' ? '#10B981' : textColor,
              }}
            >
              {isOwner
                ? 'Proprietário Master • Acesso Vitalício'
                : userPlan === 'pro_lifetime'
                ? 'Plano Completo Vitalício'
                : userPlan === 'essential_monthly'
                ? 'Plano Essencial Mensal (30 dias)'
                : 'Plano Gratuito (Meu Trabalho Base)'}
            </span>
          </div>
          <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: mutedText, lineHeight: 1.55 }}>
            {isOwner || userPlan === 'pro_lifetime'
              ? 'Todos os módulos do Meu Trabalho e Minha Empresa estão liberados permanentemente na sua conta.'
              : userPlan === 'essential_monthly'
              ? 'Você tem acesso aos módulos do Meu Trabalho (Prospecção & Biblioteca). Renove via PIX ou faça upgrade para o Plano Completo Vitalício.'
              : 'Você está usando a opção gratuita. Desbloqueie Prospecção & Mercado B2B, Biblioteca completa e o ambiente Minha Empresa via PIX ou Cartão.'}
          </p>
          {!isOwner && userPlan !== 'pro_lifetime' && onRequestUpgrade && (
            <button
              type="button"
              onClick={() =>
                onRequestUpgrade(
                  userPlan === 'essential_monthly' ? 'pro_lifetime' : 'essential_monthly',
                  null
                )
              }
              style={{
                padding: '10px 18px',
                borderRadius: '9px',
                border: '1px solid #4A7296',
                backgroundColor: '#2C4863',
                color: '#FFFFFF',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {userPlan === 'essential_monthly'
                ? 'Fazer Upgrade para o Vitalício ou Renovar'
                : 'Ver Planos & Fazer Upgrade'}
            </button>
          )}
        </div>

        {/* ================= 5.5. FRANQUIA MENSAL DE IA & CHAVE PRÓPRIA (BYOK - EXCLUSIVO OWNER) ================= */}
        {isOwner && (
        <div
          style={{
            backgroundColor: cardBg,
            border: `1px solid ${borderColor}`,
            borderRadius: '16px',
            padding: '24px 28px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.06)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', marginBottom: '10px' }}>
            <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 600, color: textColor }}>
              Consumo de IA & Chave Própria (BYOK)
            </h2>
            <span
              style={{
                padding: '5px 12px',
                borderRadius: '999px',
                fontSize: '12px',
                fontWeight: 700,
                backgroundColor: hasSavedByokKey ? 'rgba(16, 185, 129, 0.14)' : 'rgba(59, 91, 120, 0.2)',
                border: hasSavedByokKey ? '1px solid #10B981' : '1px solid #4A7296',
                color: hasSavedByokKey ? '#10B981' : textColor,
              }}
            >
              {hasSavedByokKey
                ? 'Uso Ilimitado Ativo (Chave Própria)'
                : `${aiQuota.remaining}/${aiQuota.limit} consultas IA este mês`}
            </span>
          </div>
          <p style={{ margin: '0 0 12px 0', fontSize: '14px', color: mutedText, lineHeight: 1.55 }}>
            Sua chave própria da API do Google Gemini é validada no servidor e armazenada cifrada em repouso (AES-256-GCM), nunca exposta novamente em texto puro no navegador.
          </p>

          {hasSavedByokKey && maskedByokKey && (
            <div
              style={{
                marginBottom: '12px',
                padding: '8px 12px',
                borderRadius: '8px',
                backgroundColor: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                color: isLight ? '#065F46' : '#A7F3D0',
                fontSize: '12px',
                fontWeight: 600,
              }}
            >
              Chave cifrada ativa no servidor: <code style={{ fontFamily: 'monospace' }}>{maskedByokKey}</code> (para substituir, cole uma nova chave abaixo).
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
            <input
              type="password"
              autoComplete="off"
              value={userGeminiKey}
              onChange={(e) => setUserGeminiKey(e.target.value)}
              placeholder={hasSavedByokKey ? 'Cole uma nova chave para substituir (AIzaSy...)' : 'Cole sua chave Google Gemini (ex: AIzaSy...)'}
              style={{
                flex: '1 1 220px',
                minWidth: 0,
                padding: '10px 12px',
                borderRadius: '8px',
                border: `1px solid ${borderColor}`,
                backgroundColor: inputBg,
                color: textColor,
                fontSize: '13px',
                outline: 'none',
              }}
            />
            <button
              type="button"
              disabled={isSavingByok}
              onClick={async () => {
                const trimmed = userGeminiKey.trim();
                if (!/^AIza[0-9A-Za-z_-]{16,100}$/.test(trimmed)) {
                  showToast('Informe uma chave Google Gemini válida (começando com AIza...).');
                  return;
                }
                setIsSavingByok(true);
                try {
                  const res = await fetchWithAuthRetry(`${getApiBaseUrl()}/api/ai/byok`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ apiKey: trimmed }),
                  });
                  const data = (await res.json().catch(() => ({}))) as {
                    configured?: boolean;
                    maskedKey?: string | null;
                    message?: string;
                  };
                  if (!res.ok) {
                    showToast(data.message || `Falha ao validar/salvar chave (HTTP ${res.status}).`, 5000);
                    return;
                  }
                  clearByokGeminiKey();
                  setUserGeminiKey('');
                  setHasSavedByokKey(Boolean(data.configured));
                  setMaskedByokKey(data.maskedKey || null);
                  showToast('✓ Chave Gemini validada e salva com criptografia AES-256-GCM no servidor!');
                } catch {
                  showToast('Não foi possível conectar ao servidor para salvar a chave.', 4500);
                } finally {
                  setIsSavingByok(false);
                }
              }}
              style={{
                height: '38px',
                padding: '0 16px',
                borderRadius: '8px',
                border: '1px solid #4A7296',
                backgroundColor: '#2C4863',
                color: '#FFFFFF',
                fontSize: '12px',
                fontWeight: 700,
                cursor: isSavingByok ? 'wait' : 'pointer',
                opacity: isSavingByok ? 0.7 : 1,
              }}
            >
              {isSavingByok ? 'Validando...' : 'Salvar Chave'}
            </button>
            {hasSavedByokKey && (
              <button
                type="button"
                disabled={isSavingByok}
                onClick={async () => {
                  setIsSavingByok(true);
                  try {
                    const res = await fetchWithAuthRetry(`${getApiBaseUrl()}/api/ai/byok`, {
                      method: 'DELETE',
                    });
                    if (!res.ok) {
                      showToast('Não foi possível remover a chave no servidor agora.', 4000);
                      return;
                    }
                    clearByokGeminiKey();
                    setUserGeminiKey('');
                    setHasSavedByokKey(false);
                    setMaskedByokKey(null);
                    showToast('Chave própria removida do servidor. Voltando para a franquia mensal.');
                  } catch {
                    showToast('Erro de rede ao remover a chave.', 4000);
                  } finally {
                    setIsSavingByok(false);
                  }
                }}
                style={{
                  height: '38px',
                  padding: '0 14px',
                  borderRadius: '8px',
                  border: '1px solid #E11D48',
                  backgroundColor: 'transparent',
                  color: isLight ? '#BE123C' : '#FDA4AF',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Remover Chave
              </button>
            )}
          </div>
        </div>
        )}

        {/* ================= 6. ENCERRAMENTO DE PERFIL OU CONTA ================= */}
        <div
          style={{
            backgroundColor: cardBg,
            border: isLight ? '1px solid #FECACA' : '1px solid rgba(225, 29, 72, 0.45)',
            borderRadius: '16px',
            padding: '24px 28px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.06)',
          }}
        >
          <h2 style={{ margin: '0 0 6px 0', fontSize: '17px', fontWeight: 600, color: isLight ? '#9F1239' : '#FDA4AF' }}>
            Gerenciamento & Encerramento de Perfil
          </h2>
          <p style={{ margin: '0 0 20px 0', fontSize: '14px', color: mutedText, lineHeight: 1.5 }}>
            Você pode desativar apenas o perfil <strong>{currentLabel}</strong> mantendo o outro ambiente preservado, ou encerrar a sua conta por completo.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Encerrar Perfil Individual / Corporativo Atual */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '16px',
                padding: '16px 20px',
                backgroundColor: inputBg,
                border: `1px solid ${borderColor}`,
                borderRadius: '12px',
              }}
            >
              <div style={{ flex: 1, minWidth: 'min(100%, 240px)' }}>
                <div style={{ fontSize: '15px', fontWeight: 600, color: textColor, marginBottom: '4px' }}>
                  Encerrar perfil {currentLabel}
                </div>
                <div style={{ fontSize: '13px', color: mutedText, lineHeight: 1.4 }}>
                  {isOtherActive
                    ? `Desativa exclusivamente o ambiente ${currentLabel}. Você continuará operando normalmente em ${otherLabel}.`
                    : `Desativa e limpa os dados locais de ${currentLabel}, retornando à tela inicial de seleção de ambiente.`}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setConfirmTypedText('');
                  setTerminateErrorMsg(null);
                  setConfirmModalMode('PROFILE');
                }}
                style={{
                  height: '34px',
                  padding: '6px 14px',
                  backgroundColor: isLight ? '#FFF1F2' : '#2C141B',
                  border: '1px solid #E11D48',
                  color: isLight ? '#BE123C' : '#FDA4AF',
                  borderRadius: '7px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                Encerrar perfil {currentLabel}
              </button>
            </div>

            {/* Encerrar Conta Completa */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '16px',
                padding: '16px 20px',
                backgroundColor: inputBg,
                border: `1px solid ${borderColor}`,
                borderRadius: '12px',
              }}
            >
              <div style={{ flex: 1, minWidth: 'min(100%, 240px)' }}>
                <div style={{ fontSize: '15px', fontWeight: 600, color: textColor, marginBottom: '4px' }}>
                  Encerrar conta completa
                </div>
                <div style={{ fontSize: '13px', color: mutedText, lineHeight: 1.4 }}>
                  Remove todos os dados armazenados de Meu Trabalho e Minha Empresa e encerra sua sessão no opensketch.
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setConfirmTypedText('');
                  setTerminateErrorMsg(null);
                  setConfirmModalMode('FULL_ACCOUNT');
                }}
                style={{
                  height: '34px',
                  padding: '6px 14px',
                  backgroundColor: '#E11D48',
                  border: 'none',
                  color: '#FFFFFF',
                  borderRadius: '7px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                Encerrar Conta Completa
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ================= MODAL DE CONFIRMAÇÃO ACESSÍVEL (50+) ================= */}
      {confirmModalMode !== 'NONE' && (
        <div
          onClick={() => setConfirmModalMode('NONE')}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.78)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2000,
            padding: '16px',
          }}
        >
          <div
            className="responsive-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-terminate-title"
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: cardBg,
              border: '1px solid #E11D48',
              borderRadius: '16px',
              padding: '28px 24px',
              maxWidth: '480px',
              width: '100%',
              boxShadow: '0 10px 40px rgba(0,0,0,0.65)',
              boxSizing: 'border-box',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
              <span style={{ fontSize: '28px' }}>⚠️</span>
              <h2 id="confirm-terminate-title" style={{ margin: 0, fontSize: '20px', fontWeight: 700, color: textColor }}>
                {confirmModalMode === 'PROFILE'
                  ? `Encerrar perfil ${currentLabel}?`
                  : 'Encerrar conta completa?'}
              </h2>
            </div>

            <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: mutedText, lineHeight: 1.6 }}>
              {confirmModalMode === 'PROFILE' ? (
                isOtherActive ? (
                  <>
                    O perfil <strong>{currentLabel}</strong> será desativado e seus dados (incluindo histórico de chat e registros sensíveis deste ambiente) serão apagados. Você continuará operando normalmente em <strong>{otherLabel}</strong>.
                  </>
                ) : (
                  <>
                    O perfil <strong>{currentLabel}</strong> será desativado e seus dados serão apagados. Como não há outro perfil ativo no momento, você voltará para a tela inicial de seleção de ambiente.
                  </>
                )
              ) : (
                <>
                  Todos os seus dados de <strong>Meu Trabalho</strong> e <strong>Minha Empresa</strong> (clientes, conversas, equipe, arquivos e credenciais) serão permanentemente apagados no servidor e sua sessão será encerrada. Esta ação não pode ser desfeita.
                </>
              )}
            </p>

            {(() => {
              const expectedPhrase = confirmModalMode === 'PROFILE' ? currentLabel : 'ENCERRAR';
              const isPhraseValid =
                confirmTypedText.trim().toLowerCase() === expectedPhrase.toLowerCase();
              return (
                <>
                  <div style={{ marginBottom: '16px' }}>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '12px',
                        fontWeight: 600,
                        color: textColor,
                        marginBottom: '6px',
                      }}
                    >
                      Para confirmar, digite <strong style={{ color: '#E11D48' }}>{expectedPhrase}</strong> abaixo:
                    </label>
                    <input
                      type="text"
                      value={confirmTypedText}
                      disabled={isTerminatingAction}
                      onChange={(e) => setConfirmTypedText(e.target.value)}
                      placeholder={expectedPhrase}
                      autoComplete="off"
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: '8px',
                        border: `1px solid ${isPhraseValid ? '#10B981' : borderColor}`,
                        backgroundColor: inputBg,
                        color: textColor,
                        fontSize: '14px',
                        outline: 'none',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>

                  {terminateErrorMsg && (
                    <div
                      style={{
                        marginBottom: '16px',
                        padding: '10px 12px',
                        borderRadius: '8px',
                        backgroundColor: 'rgba(225, 29, 72, 0.14)',
                        border: '1px solid #E11D48',
                        color: isLight ? '#9F1239' : '#FDA4AF',
                        fontSize: '13px',
                        lineHeight: 1.45,
                      }}
                    >
                      {terminateErrorMsg}
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      disabled={isTerminatingAction}
                      onClick={() => {
                        setConfirmModalMode('NONE');
                        setConfirmTypedText('');
                        setTerminateErrorMsg(null);
                      }}
                      style={{
                        height: '34px',
                        padding: '6px 14px',
                        backgroundColor: 'transparent',
                        border: `1px solid ${borderColor}`,
                        color: textColor,
                        borderRadius: '7px',
                        fontSize: '12px',
                        fontWeight: 500,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={!isPhraseValid || isTerminatingAction}
                      onClick={async () => {
                        if (!isPhraseValid || isTerminatingAction) return;
                        const mode = confirmModalMode;
                        setIsTerminatingAction(true);
                        setTerminateErrorMsg(null);
                        try {
                          if (mode === 'PROFILE') {
                            await onDeactivateCurrentProfile?.();
                            setConfirmModalMode('NONE');
                            setConfirmTypedText('');
                          } else {
                            const res = await onTerminateFullAccount?.();
                            if (res && !res.ok) {
                              setTerminateErrorMsg(
                                res.message ||
                                  'Não foi possível concluir a exclusão no servidor. Faça login novamente e tente de novo.'
                              );
                              return;
                            }
                            setConfirmModalMode('NONE');
                            setConfirmTypedText('');
                          }
                        } finally {
                          setIsTerminatingAction(false);
                        }
                      }}
                      style={{
                        height: '34px',
                        padding: '6px 14px',
                        backgroundColor: '#E11D48',
                        border: 'none',
                        color: '#FFFFFF',
                        borderRadius: '7px',
                        fontSize: '12px',
                        fontWeight: 600,
                        cursor: !isPhraseValid || isTerminatingAction ? 'not-allowed' : 'pointer',
                        opacity: !isPhraseValid || isTerminatingAction ? 0.5 : 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      {isTerminatingAction
                        ? 'Processando...'
                        : confirmModalMode === 'PROFILE'
                        ? `Sim, Encerrar ${currentLabel}`
                        : 'Sim, Encerrar Conta'}
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      <LegalModal
        isOpen={legalModalTab !== null}
        initialTab={legalModalTab || 'privacidade'}
        onClose={() => setLegalModalTab(null)}
        isLight={isLight}
      />
    </div>
  );
};
