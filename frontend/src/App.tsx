import React, { useState, useEffect } from 'react';
import { PlatformSplashScreen } from './components/PlatformSplashScreen';
import { EnvironmentSelectionScreen } from './components/EnvironmentSelectionScreen';
import { HeaderNavigation, WorkspaceContext } from './components/HeaderNavigation';
import { Sidebar, NavigationModuleId } from './components/Sidebar';
import { HomeOperationsCenter } from './components/HomeOperationsCenter';
import { EnvironmentTransitionOverlay } from './components/EnvironmentTransitionOverlay';
import type { PublicPageRoute, PlanType } from './components/LandingPage';
import type { PixPaymentData } from './components/PixPaymentModal';

const AuthScreen = React.lazy(() => import('./components/AuthScreen').then((m) => ({ default: m.AuthScreen })));
const RegisterScreen = React.lazy(() => import('./components/RegisterScreen').then((m) => ({ default: m.RegisterScreen })));
const OnboardingScreen = React.lazy(() => import('./components/OnboardingScreen').then((m) => ({ default: m.OnboardingScreen })));
const SplitViewScreen = React.lazy(() => import('./components/SplitViewScreen').then((m) => ({ default: m.SplitViewScreen })));
const PublicLegalPage = React.lazy(() => import('./components/LegalModal').then((m) => ({ default: m.PublicLegalPage })));
const LandingPage = React.lazy(() => import('./components/LandingPage').then((m) => ({ default: m.LandingPage })));
const UpgradeCheckoutModal = React.lazy(() => import('./components/UpgradeCheckoutModal').then((m) => ({ default: m.UpgradeCheckoutModal })));
const PixPaymentModal = React.lazy(() => import('./components/PixPaymentModal').then((m) => ({ default: m.PixPaymentModal })));
import {
  SubscriptionPlan,
  clearCachedOwnerState,
  clearCachedPlanForUid,
  createAnonymousPagBankCheckout,
  getApiBaseUrl,
  getCachedOwnerUnlockState,
  getCachedPlanForUid,
  initDefaultFreeUserPlan,
  isMasterOwnerEmail,
  subscribeUserPlanRealtime,
  terminateCurrentUserAccount,
  validatePaidActivation,
} from './services/user-plan-service';
import {
  getCurrentFirebaseIdToken,
  getFirebaseAuthClient,
  signOutFirebase,
  subscribeFirebaseAuthState,
} from './services/firebase-client';
import { CloudSyncService } from './services/cloud-sync-service';
import { useToast } from './hooks/useToast';

// Import Native Independent Views for each Module (Eliminating all generic placeholders)
const ClientesView = React.lazy(() => import('./views/ClientesView').then((m) => ({ default: m.ClientesView })));
const AnunciosView = React.lazy(() => import('./views/AnunciosView').then((m) => ({ default: m.AnunciosView })));
const MetasObjetivosView = React.lazy(() => import('./views/MetasObjetivosView').then((m) => ({ default: m.MetasObjetivosView })));
const BibliotecaView = React.lazy(() => import('./views/BibliotecaView').then((m) => ({ default: m.BibliotecaView })));
const ConfiguracoesView = React.lazy(() => import('./views/ConfiguracoesView').then((m) => ({ default: m.ConfiguracoesView })));
const ProspeccaoView = React.lazy(() => import('./views/ProspeccaoView').then((m) => ({ default: m.ProspeccaoView })));
const FinanceiroView = React.lazy(() => import('./views/FinanceiroView').then((m) => ({ default: m.FinanceiroView })));
const MinhaEquipeView = React.lazy(() => import('./views/MinhaEquipeView').then((m) => ({ default: m.MinhaEquipeView })));

const ModuleLoadingFallback: React.FC = () => (
  <div
    style={{
      flex: 1,
      minHeight: '220px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: '#94A3B8',
      fontSize: '13px',
      fontWeight: 500,
    }}
  >
    Carregando módulo...
  </div>
);

import { ExtractedInvoiceData } from './types/invoice';
import { AppStorage, normalizeWorkspaceEnv } from './services/app-storage';
import {
  validateAndParseUserSession,
  validateAndParseWorkspaceContext,
} from './security/session-validator';
import './styles/design-tokens.css';
import { asErrorLike, logClientWarning } from './utils/safe-log';

const MOCK_INVOICE_DATA: ExtractedInvoiceData = {
  invoice_number: 'NFC-e 000.419.823',
  issuer_name: 'REDE DE SUPRIMENTOS TECNICOS LTDA',
  issuer_tax_id: '18.492.012/0001-84',
  issued_at: '2026-11-17',
  total_amount: 147.80,
  currency: 'BRL',
  confidence_score: 0.98,
  items: [
    {
      item_index: 1,
      description: 'Cabo de Rede Patch Cord Cat6 2.5m Blindado',
      quantity: 2,
      unit_price: 24.90,
      total_price: 49.80,
      sku_code: 'CAB-CAT6-25M',
    },
    {
      item_index: 2,
      description: 'Fita Termo-retrátil Industrial 12mm Prata',
      quantity: 1,
      unit_price: 38.00,
      total_price: 38.00,
      sku_code: 'FIT-TERMO-12MM',
    },
    {
      item_index: 3,
      description: 'Organizador de Cabos Espiral 50mm 5 Metros',
      quantity: 1,
      unit_price: 60.00,
      total_price: 60.00,
      sku_code: 'ORG-ESP-50MM',
    },
  ],
};

export const App: React.FC = () => {
  // 0. Theme State: 'dark' | 'light'
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('opensketch_theme') as 'dark' | 'light') || 'dark';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.body.setAttribute('data-theme', theme);
  }, [theme]);

  // 1. Initial Splash Screen State
  const [isInitializing, setIsInitializing] = useState<boolean>(true);

  // 1.1 Roteamento Público: '/', '/recursos', '/blog', '/planos', '/entrar', '/cadastro', '/criar-conta', '/ativar-conta', '/privacidade', '/termos'
  type AppPublicRoute =
    | PublicPageRoute
    | '/entrar'
    | '/cadastro'
    | '/criar-conta'
    | '/ativar-conta'
    | '/privacidade'
    | '/termos';

  const normalizePublicRoute = (pathname: string): AppPublicRoute => {
    const clean = pathname.toLowerCase().replace(/\/+$/, '') || '/';
    if (clean === '/como-funciona') {
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', '/blog');
      }
      return '/blog';
    }
    if (
      clean === '/recursos' ||
      clean === '/blog' ||
      clean === '/planos' ||
      clean === '/entrar' ||
      clean === '/cadastro' ||
      clean === '/criar-conta' ||
      clean === '/ativar-conta' ||
      clean === '/privacidade' ||
      clean === '/termos'
    ) {
      return clean;
    }
    return '/';
  };

  const [publicRoute, setPublicRoute] = useState<AppPublicRoute>(() => {
    return typeof window !== 'undefined' ? normalizePublicRoute(window.location.pathname) : '/';
  });

  // 2. Authentication State with Persistence across Page Reloads (F5) & Defense in Depth
  const [currentUser, setCurrentUser] = useState<{ uid?: string; email: string; name: string } | null>(() => {
    const raw = localStorage.getItem('opensketch_current_user');
    const validated = validateAndParseUserSession(raw);
    if (!validated) {
      AppStorage.setActiveUserUid('anon');
      return null;
    }
    try {
      const parsed = raw ? JSON.parse(raw) : null;
      const uid = typeof parsed?.uid === 'string' && parsed.uid ? parsed.uid : getFirebaseAuthClient()?.currentUser?.uid;
      AppStorage.setActiveUserUid(uid || validated.email.toLowerCase());
      return uid ? { ...validated, uid } : validated;
    } catch {
      AppStorage.setActiveUserUid(validated.email.toLowerCase());
      return validated;
    }
  });

  const [isOwner, setIsOwner] = useState<boolean>(() => {
    if (getCachedOwnerUnlockState()) return true;
    return isMasterOwnerEmail(currentUser?.email) || isMasterOwnerEmail(getFirebaseAuthClient()?.currentUser?.email);
  });
  const [userPlan, setUserPlan] = useState<SubscriptionPlan>(() => {
    if (
      getCachedOwnerUnlockState() ||
      isMasterOwnerEmail(currentUser?.email) ||
      isMasterOwnerEmail(getFirebaseAuthClient()?.currentUser?.email)
    ) {
      return 'pro_lifetime';
    }
    try {
      const raw = localStorage.getItem('opensketch_current_user');
      const parsed = raw ? JSON.parse(raw) : null;
      const uid = typeof parsed?.uid === 'string' && parsed.uid ? parsed.uid : getFirebaseAuthClient()?.currentUser?.uid;
      return getCachedPlanForUid(uid) || 'free';
    } catch {
      return 'free';
    }
  });

  const [upgradeModal, setUpgradeModal] = useState<{
    isOpen: boolean;
    highlightPlan: 'essential_monthly' | 'pro_lifetime';
    featureName: string | null;
  }>({
    isOpen: false,
    highlightPlan: 'pro_lifetime',
    featureName: null,
  });

  const openUpgradeModal = (
    highlightPlan: 'essential_monthly' | 'pro_lifetime' = 'pro_lifetime',
    featureName: string | null = null
  ) => {
    setUpgradeModal({ isOpen: true, highlightPlan, featureName });
  };

  const PENDING_ANON_PIX_STORAGE_KEY = 'opensketch_pending_pix_checkout';
  const [landingCheckoutLoading, setLandingCheckoutLoading] = useState<PlanType | null>(null);
  const [landingCheckoutError, setLandingCheckoutError] = useState<string | null>(null);
  const [landingPixData, setLandingPixData] = useState<PixPaymentData | null>(null);
  const [landingPixEmail, setLandingPixEmail] = useState<string>('');
  const [anonCheckoutForm, setAnonCheckoutForm] = useState<{
    isOpen: boolean;
    plan: 'essential_monthly' | 'pro_lifetime';
    email: string;
    cpf: string;
    name: string;
    error: string | null;
  }>({
    isOpen: false,
    plan: 'essential_monthly',
    email: '',
    cpf: '',
    name: '',
    error: null,
  });

  const formatAnonCpfCnpj = (value: string): string => {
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

  const handleLandingPlanSelect = (plan: PlanType) => {
    setLandingCheckoutError(null);
    if (plan === 'gratuito') {
      try {
        localStorage.removeItem('opensketch_pending_checkout_plan');
      } catch (err: unknown) {
        logClientWarning('App.op_8187', err);
      }
      navigatePublic('/cadastro');
      return;
    }

    const mapped: 'essential_monthly' | 'pro_lifetime' =
      plan === 'essencial' ? 'essential_monthly' : 'pro_lifetime';

    setAnonCheckoutForm((prev) => ({
      ...prev,
      isOpen: true,
      plan: mapped,
      error: null,
    }));
  };

  const handleAnonPrePixSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = anonCheckoutForm.email.trim().toLowerCase();
    const cleanCpf = anonCheckoutForm.cpf.replace(/\D/g, '');
    const cleanName = anonCheckoutForm.name.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAnonCheckoutForm((prev) => ({
        ...prev,
        error: 'Informe um e-mail válido para receber a confirmação e liberar seu acesso.',
      }));
      return;
    }
    if (cleanCpf.length !== 11 && cleanCpf.length !== 14) {
      setAnonCheckoutForm((prev) => ({
        ...prev,
        error: 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido para gerar o PIX no PagBank.',
      }));
      return;
    }

    const planTypeForLoading: PlanType =
      anonCheckoutForm.plan === 'essential_monthly' ? 'essencial' : 'vitalicio';
    setLandingCheckoutLoading(planTypeForLoading);
    setAnonCheckoutForm((prev) => ({ ...prev, error: null }));

    try {
      const result = await createAnonymousPagBankCheckout(anonCheckoutForm.plan, {
        email: cleanEmail,
        name: cleanName || undefined,
        cpf: cleanCpf,
        paymentMethod: 'PIX',
      });
      if (result.pixCopyPaste) {
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(
              PENDING_ANON_PIX_STORAGE_KEY,
              JSON.stringify({
                referenceId: result.referenceId,
                email: cleanEmail,
                plan: result.plan,
                createdAt: Date.now(),
              })
            );
          }
        } catch (err: unknown) {
          logClientWarning('App.savePendingAnonPix', err);
        }
        setAnonCheckoutForm((prev) => ({ ...prev, isOpen: false, error: null }));
        setLandingPixEmail(cleanEmail);
        setLandingPixData({
          plan: result.plan,
          amountCents: result.amountCents,
          referenceId: result.referenceId,
          orderId: result.orderId || result.checkoutId,
          pixCopyPaste: result.pixCopyPaste,
          pixQrCodeUrl: result.pixQrCodeUrl || null,
          pixExpiresAt: result.pixExpiresAt || null,
        });
        return;
      }
      if (result.checkoutUrl) {
        window.location.href = result.checkoutUrl;
        return;
      }
      const msg = result.message || 'Não foi possível gerar o pagamento PIX no PagBank.';
      setAnonCheckoutForm((prev) => ({ ...prev, error: msg }));
      setLandingCheckoutError(msg);
      showToast(msg, 5000);
    } catch (rawErr: unknown) {
      const err = asErrorLike(rawErr);
      const msg = err.message || 'Erro ao iniciar o checkout do PagBank.';
      setAnonCheckoutForm((prev) => ({ ...prev, error: msg }));
      setLandingCheckoutError(msg);
      showToast(msg, 5000);
    } finally {
      setLandingCheckoutLoading(null);
    }
  };

  useEffect(() => {
    if (currentUser || landingPixData) return;
    if (typeof window === 'undefined' || typeof sessionStorage === 'undefined') return;

    let cancelled = false;
    const checkPendingSessionPix = async () => {
      try {
        const raw = sessionStorage.getItem(PENDING_ANON_PIX_STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw) as {
          referenceId?: string;
          email?: string;
          createdAt?: number;
        };
        if (!parsed?.referenceId) return;
        if (parsed.createdAt && Date.now() - parsed.createdAt > 45 * 60 * 1000) {
          sessionStorage.removeItem(PENDING_ANON_PIX_STORAGE_KEY);
          return;
        }
        const status = await validatePaidActivation({ ref: parsed.referenceId });
        if (!cancelled && status.valid && status.activationToken) {
          sessionStorage.removeItem(PENDING_ANON_PIX_STORAGE_KEY);
          const qs = new URLSearchParams({ token: status.activationToken });
          const resolvedEmail = (status.email || parsed.email || '').trim();
          if (resolvedEmail) qs.set('email', resolvedEmail);
          window.history.pushState({}, '', `/criar-conta?${qs.toString()}`);
          setPublicRoute('/criar-conta');
        }
      } catch (err: unknown) {
        logClientWarning('App.recoverPendingAnonPix', err);
      }
    };

    void checkPendingSessionPix();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkPendingSessionPix();
      }
    };
    const handleFocus = () => {
      void checkPendingSessionPix();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [currentUser, landingPixData]);

  useEffect(() => {
    const handlePopState = () => {
      if (typeof window !== 'undefined') {
        setPublicRoute(normalizePublicRoute(window.location.pathname));
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!anonCheckoutForm.isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && landingCheckoutLoading === null) {
        setAnonCheckoutForm((prev) => ({ ...prev, isOpen: false }));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [anonCheckoutForm.isOpen, landingCheckoutLoading]);

  useEffect(() => {
    if (typeof document === 'undefined' || currentUser) return;
    const seoByRoute: Record<string, { title: string; description: string; canonical: string }> = {
      '/': {
        title: 'opensketch — Assistente Comercial e Gestão Inteligente | ESCORP I.D.S.',
        description:
          'Plataforma de inteligência comercial, gestão de vendas, cálculo de margem, comissões e operação assistida por agentes de IA da ESCORP I.D.S.',
        canonical: 'https://opensketch-e7eb1.web.app/',
      },
      '/recursos': {
        title: 'Recursos e Módulos | opensketch • ESCORP I.D.S.',
        description:
          'Conheça o Copiloto IA, CRM de Clientes, Prospecção B2B, Centro de Inteligência Financeira e Gestão de Equipe do opensketch.',
        canonical: 'https://opensketch-e7eb1.web.app/recursos',
      },
      '/blog': {
        title: 'Blog e Guias Comerciais | opensketch • ESCORP I.D.S.',
        description:
          'Artigos práticos sobre margem líquida, comissão de vendedores, caderno digital e prospecção B2B inteligente.',
        canonical: 'https://opensketch-e7eb1.web.app/blog',
      },
      '/planos': {
        title: 'Planos e Preços | opensketch • ESCORP I.D.S.',
        description:
          'Compare os planos Gratuito, Essencial Mensal (R$ 39,99) e Completo Vitalício (R$ 119,99) do opensketch.',
        canonical: 'https://opensketch-e7eb1.web.app/planos',
      },
      '/entrar': {
        title: 'Entrar na Plataforma | opensketch • ESCORP I.D.S.',
        description: 'Acesse sua conta no opensketch para gerenciar clientes, vendas, metas e agentes de IA.',
        canonical: 'https://opensketch-e7eb1.web.app/entrar',
      },
      '/cadastro': {
        title: 'Criar Conta | opensketch • ESCORP I.D.S.',
        description: 'Crie sua conta no opensketch e comece a organizar vendas, clientes e comissões em minutos.',
        canonical: 'https://opensketch-e7eb1.web.app/cadastro',
      },
    };
    const meta = seoByRoute[publicRoute] || seoByRoute['/'];
    document.title = meta.title;
    const descEl = document.querySelector('meta[name="description"]');
    if (descEl) descEl.setAttribute('content', meta.description);
    const canonEl = document.querySelector('link[rel="canonical"]');
    if (canonEl) canonEl.setAttribute('href', meta.canonical);
  }, [publicRoute, currentUser]);

  const navigatePublic = (route: AppPublicRoute) => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', route);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    setPublicRoute(route);
  };

  // Sincronização imediata via Firebase Auth onAuthStateChanged -> UID + POST /api/users/me/init
  useEffect(() => {
    const unsubscribeAuth = subscribeFirebaseAuthState(async (fbUser) => {
      if (!fbUser) {
        AppStorage.setActiveUserUid('anon');
        return;
      }
      AppStorage.setActiveUserUid(fbUser.uid);
      const isActivatingPaid =
        typeof window !== 'undefined' &&
        (window.location.pathname.includes('/criar-conta') || window.location.pathname.includes('/ativar-conta')) &&
        (window.location.search.includes('token=') || window.location.search.includes('ref='));
      if (isActivatingPaid) return;
      const wsStatus = await CloudSyncService.fetchWorkspacesStatus(fbUser.uid);
      const isMasterFbUser = isMasterOwnerEmail(fbUser.email);
      if (isMasterFbUser) {
        AppStorage.seedMasterAccountDefaults(fbUser.uid);
        setIsOwner(true);
        setUserPlan('pro_lifetime');
        if (wsStatus.corporate !== 'closed') {
          setIsOnboardingActive(false);
          saveWorkspaceContext({
            type: 'CORPORATE',
            organizationName: 'ESCORP I.D.S.',
            role: 'ADMIN',
          });
        } else if (wsStatus.personal !== 'closed') {
          setIsOnboardingActive(false);
          saveWorkspaceContext({ type: 'PERSONAL' });
        } else {
          setIsEnvironmentSelected(false);
          setIsOnboardingActive(false);
        }
      } else {
        const activeKey = context.type === 'CORPORATE' ? 'corporate' : 'personal';
        if (wsStatus[activeKey] === 'closed') {
          if (wsStatus.personal !== 'closed') {
            saveWorkspaceContext({ type: 'PERSONAL' });
          } else if (wsStatus.corporate !== 'closed') {
            saveWorkspaceContext({ type: 'CORPORATE' });
          } else {
            setIsEnvironmentSelected(false);
          }
        }
      }
      setCurrentUser((prev) => {
        if (prev?.uid && prev.uid !== fbUser.uid) {
          if (!isMasterFbUser) {
            setIsEnvironmentSelected(false);
            setIsOnboardingActive(false);
          }
          setActiveModule('inicio');
          setChatResetKey((k) => k + 1);
        }
        if (prev?.uid === fbUser.uid && prev?.email === fbUser.email) return prev;
        const nextUser = {
          email: fbUser.email || prev?.email || '',
          name: prev?.name || fbUser.name || '',
          uid: fbUser.uid,
        };
        try {
          localStorage.setItem('opensketch_current_user', JSON.stringify(nextUser));
        } catch (err: unknown) {
      logClientWarning('App.op_14621', err);
    }
        return nextUser;
      });
      const cachedForUid = getCachedPlanForUid(fbUser.uid);
      if (cachedForUid && cachedForUid !== 'free') {
        setUserPlan(cachedForUid);
      }
      if (isMasterFbUser) {
        try {
          localStorage.removeItem('opensketch_user_plan');
          localStorage.removeItem('opensketch_ai_quota_snapshot');
          localStorage.removeItem('opensketch_pending_checkout_plan');
        } catch (err: unknown) {
      logClientWarning('App.op_15391', err);
    }
      }
    });
    return () => unsubscribeAuth();
  }, []);

  // Listener em tempo real (Firestore onSnapshot + SSE) em users/{uid}
  useEffect(() => {
    if (!currentUser?.email) return;
    const isActivatingPaid =
      typeof window !== 'undefined' &&
      (window.location.pathname.includes('/criar-conta') || window.location.pathname.includes('/ativar-conta')) &&
      (window.location.search.includes('token=') || window.location.search.includes('ref='));
    const resolvedUid = currentUser.uid || getFirebaseAuthClient()?.currentUser?.uid;
    const targetUid = resolvedUid || currentUser.email.toLowerCase();
    if (!isActivatingPaid) {
      initDefaultFreeUserPlan({
        uid: resolvedUid,
        email: currentUser.email,
        name: currentUser.name,
      }).then((doc) => {
        const ownerActive = Boolean(doc.isOwner || doc.role === 'owner');
        setIsOwner(ownerActive);
        if (ownerActive) {
          try {
            localStorage.removeItem('opensketch_user_plan');
            localStorage.removeItem('opensketch_ai_quota_snapshot');
            localStorage.removeItem('opensketch_pending_checkout_plan');
          } catch (err: unknown) {
      logClientWarning('App.op_16568', err);
    }
        }
        const nextPlan = ownerActive ? 'pro_lifetime' : doc.plan;
        setUserPlan((prev) => {
          if (nextPlan === 'free' && prev !== 'free' && !resolvedUid) {
            return prev;
          }
          return nextPlan;
        });
      });
    }
    const unsubscribe = subscribeUserPlanRealtime(targetUid, (doc) => {
      const ownerActive = Boolean(doc.isOwner || doc.role === 'owner');
      const resolved = ownerActive ? 'pro_lifetime' : doc.plan;
      setIsOwner(ownerActive);
      setUserPlan((prev) => {
        if (prev !== resolved && resolved !== 'free') {
          setUpgradeModal((m) => ({ ...m, isOpen: false }));
          showToast(
            ownerActive
              ? '✓ Acesso Owner Master ativo! Todos os módulos e cota ilimitada liberados.'
              : resolved === 'pro_lifetime'
              ? '✓ Plano Completo Vitalício confirmado! Todos os módulos foram desbloqueados.'
              : '✓ Plano Essencial Mensal confirmado! Módulos extras de Meu Trabalho desbloqueados.'
          );
        }
        return resolved;
      });
    }, currentUser.email);

    let stopWorkspaceSync: (() => void) | null = null;
    if (resolvedUid) {
      AppStorage.registerCloudSyncHook((uid, env, immediate) => {
        CloudSyncService.schedulePush(uid, env, immediate);
      });
      void CloudSyncService.pullAllWorkspaces(resolvedUid);
      stopWorkspaceSync = CloudSyncService.startRealtimeSync(resolvedUid);
    }

    return () => {
      unsubscribe();
      stopWorkspaceSync?.();
    };
  }, [currentUser?.uid, currentUser?.email]);

  const saveUserSession = (user: { uid?: string; email: string; name: string } | null) => {
    if (user) {
      const validated = validateAndParseUserSession(JSON.stringify(user));
      if (validated) {
        const sessionObj = user.uid ? { ...validated, uid: user.uid } : validated;
        AppStorage.setActiveUserUid(user.uid || validated.email.toLowerCase());
        setCurrentUser(sessionObj);
        localStorage.setItem('opensketch_current_user', JSON.stringify(sessionObj));
      } else {
        AppStorage.setActiveUserUid('anon');
        setCurrentUser(null);
        localStorage.removeItem('opensketch_current_user');
      }
    } else {
      clearCachedPlanForUid(currentUser?.uid);
      AppStorage.clearAllLocalSessionData();
      AppStorage.setActiveUserUid('anon');
      setCurrentUser(null);
      localStorage.removeItem('opensketch_current_user');
      localStorage.removeItem('opensketch_environment_selected');
      localStorage.removeItem('opensketch_active_context');
    }
  };

  // 3. Environment Selection & Onboarding States with Persistence
  const [isEnvironmentSelected, setIsEnvironmentSelected] = useState<boolean>(() => {
    try {
      return localStorage.getItem('opensketch_environment_selected') === 'true';
    } catch {
      return false;
    }
  });
  const [context, setContext] = useState<WorkspaceContext>(() => {
    return validateAndParseWorkspaceContext(localStorage.getItem('opensketch_active_context'));
  });

  const [isOnboardingActive, setIsOnboardingActive] = useState<boolean>(() => {
    try {
      if (isMasterOwnerEmail(currentUser?.email) || isOwner) return false;
      const activeCtx = validateAndParseWorkspaceContext(localStorage.getItem('opensketch_active_context'));
      const envSelected = localStorage.getItem('opensketch_environment_selected') === 'true';
      if (envSelected && activeCtx) {
        return !AppStorage.isOnboardingCompleted(activeCtx.type);
      }
      return false;
    } catch {
      return false;
    }
  });

  const [cloudSyncVersion, setCloudSyncVersion] = useState<number>(0);

  useEffect(() => {
    const onCloudSynced = () => {
      setCloudSyncVersion((v) => v + 1);
    };
    const onCloudSyncError = (ev: Event) => {
      const detail = (ev as CustomEvent<{ message?: string }>).detail;
      if (detail?.message) {
        showToast(detail.message);
      }
    };
    const onProfileUpdated = () => {
      setCloudSyncVersion((v) => v + 1);
    };
    window.addEventListener('opensketch:cloud-synced', onCloudSynced);
    window.addEventListener('opensketch:profile-updated', onProfileUpdated);
    window.addEventListener('opensketch:cloud-sync-error', onCloudSyncError);
    const onWorkspacesStatusChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ status?: { personal: string; corporate: string } }>).detail;
      const st = detail?.status;
      if (!st) return;
      const activeKey = context.type === 'CORPORATE' ? 'corporate' : 'personal';
      if (st[activeKey] === 'closed') {
        const otherType = context.type === 'CORPORATE' ? 'PERSONAL' : 'CORPORATE';
        const otherKey = otherType === 'CORPORATE' ? 'corporate' : 'personal';
        if (st[otherKey] !== 'closed') {
          saveWorkspaceContext({ type: otherType });
          setActiveModule('inicio');
        } else {
          setIsEnvironmentSelected(false);
        }
      }
    };
    window.addEventListener('opensketch:workspaces-status-changed', onWorkspacesStatusChanged);
    return () => {
      window.removeEventListener('opensketch:cloud-synced', onCloudSynced);
      window.removeEventListener('opensketch:profile-updated', onProfileUpdated);
      window.removeEventListener('opensketch:cloud-sync-error', onCloudSyncError);
      window.removeEventListener('opensketch:workspaces-status-changed', onWorkspacesStatusChanged);
    };
  }, [context.type]);

  const saveWorkspaceContext = (ctx: WorkspaceContext) => {
    const validated = validateAndParseWorkspaceContext(JSON.stringify(ctx));
    setContext(validated);
    localStorage.setItem('opensketch_active_context', JSON.stringify(validated));
    localStorage.setItem('opensketch_environment_selected', 'true');
    setIsEnvironmentSelected(true);
    setChatResetKey((k) => k + 1);
    const resolvedUid = currentUser?.uid || getFirebaseAuthClient()?.currentUser?.uid;
    if (resolvedUid) {
      void CloudSyncService.pullWorkspaceFromCloud(
        resolvedUid,
        validated.type === 'CORPORATE' ? 'empresa' : 'individual'
      );
    }
  };

  // 4. Navigation & Transition State
  const [activeModule, setActiveModule] = useState<NavigationModuleId>('inicio');
  const [chatResetKey, setChatResetKey] = useState<number>(0);

  useEffect(() => {
    if (context.type !== 'CORPORATE' && activeModule === 'equipe') {
      setActiveModule('inicio');
    }
  }, [context.type, activeModule]);

  useEffect(() => {
    if (!currentUser || isOwner) return;
    if (userPlan !== 'pro_lifetime' && context.type !== 'PERSONAL') {
      saveWorkspaceContext({ type: 'PERSONAL' });
    } else if (userPlan === 'free' && !isEnvironmentSelected) {
      localStorage.setItem('opensketch_environment_selected', 'true');
      setIsEnvironmentSelected(true);
    }
    if (userPlan === 'free' && activeModule === 'prospeccao') {
      setActiveModule('inicio');
    }
  }, [currentUser, isOwner, userPlan, context.type, isEnvironmentSelected, activeModule]);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [pendingContext, setPendingContext] = useState<WorkspaceContext | null>(null);

  // 4.1 Responsive Mobile Navigation State
  const [isMobileView, setIsMobileView] = useState<boolean>(() => {
    return typeof window !== 'undefined' ? window.innerWidth <= 768 : false;
  });
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);

  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth <= 768;
      setIsMobileView(mobile);
      if (!mobile) {
        setIsMobileMenuOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // 5. Ingestion & Split-View State
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [activeDocumentUrl, setActiveDocumentUrl] = useState<string | null>(null);
  const [activeExtraction, setActiveExtraction] = useState<ExtractedInvoiceData | null>(null);
  const { toastMessage: notification, showToast } = useToast(3500);

  // Storage Warning & Offline Resilience Listeners
  useEffect(() => {
    const handleStorageWarning = (e: Event) => {
      const customEvent = e as CustomEvent<{ message: string }>;
      if (customEvent.detail?.message) {
        showToast(`⚠️ ${customEvent.detail.message}`, 6500);
      }
    };
    const handleOffline = () => {
      showToast('⚡ Modo Offline: Você está sem conexão com a internet, mas seus dados locais e navegação continuam funcionando normalmente.');
    };
    const handleOnline = () => {
      showToast('✓ Conexão com a internet restabelecida.');
    };
    window.addEventListener('opensketch:storage-warning', handleStorageWarning);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('opensketch:storage-warning', handleStorageWarning);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  /**
   * ENVIRONMENT SWITCHING & ONBOARDING RULE:
   * - Transition to "Minha Empresa": Executes animated logo/fade transition overlay.
   * - Return to "Meu Trabalho": Direct and immediate without animation overlay.
   * - Intercepts first access if onboarding has not been completed for that profile.
   */
  const handleSelectEnvironment = (selectedContext: WorkspaceContext) => {
    const resolvedUid = currentUser?.uid || getFirebaseAuthClient()?.currentUser?.uid;
    const isClosed = CloudSyncService.isWorkspaceClosed(resolvedUid, selectedContext.type);
    const masterActive = isMasterOwnerEmail(currentUser?.email) || isOwner;
    if (isClosed) {
      saveWorkspaceContext({ type: selectedContext.type });
      setIsOnboardingActive(true);
      setActiveModule('inicio');
      return;
    }
    if (selectedContext.type === 'CORPORATE') {
      if (masterActive) {
        saveWorkspaceContext({ ...selectedContext, organizationName: 'ESCORP I.D.S.', role: 'ADMIN' });
        setIsOnboardingActive(false);
        setActiveModule('inicio');
        return;
      }
      setPendingContext(selectedContext);
      setIsTransitioning(true);
    } else {
      saveWorkspaceContext(selectedContext);
      if (!masterActive && !AppStorage.isOnboardingCompleted('PERSONAL')) {
        setIsOnboardingActive(true);
      } else {
        setIsOnboardingActive(false);
        setActiveModule('inicio');
        showToast('Ambiente ativo: Meu Trabalho (Individual)');
      }
    }
  };

  const handleSwitchContext = (newContext: WorkspaceContext) => {
    const resolvedUid = currentUser?.uid || getFirebaseAuthClient()?.currentUser?.uid;
    const isClosed = CloudSyncService.isWorkspaceClosed(resolvedUid, newContext.type);
    const masterActive = isMasterOwnerEmail(currentUser?.email) || isOwner;
    if (isClosed) {
      saveWorkspaceContext({ type: newContext.type });
      if (newContext.type === 'PERSONAL' && (activeModule === 'prospeccao' || activeModule === 'equipe')) {
        setActiveModule('inicio');
      }
      setIsOnboardingActive(true);
      return;
    }
    if (newContext.type === 'CORPORATE') {
      setPendingContext(newContext);
      setIsTransitioning(true);
    } else {
      saveWorkspaceContext(newContext);
      if (activeModule === 'prospeccao' || activeModule === 'equipe') {
        setActiveModule('inicio');
      }
      if (!masterActive && !AppStorage.isOnboardingCompleted('PERSONAL')) {
        setIsOnboardingActive(true);
      } else {
        setIsOnboardingActive(false);
        showToast('Ambiente ativo: Meu Trabalho (Individual)');
      }
    }
  };

  const handleTransitionOverlayFinished = () => {
    const resolvedUid = currentUser?.uid || getFirebaseAuthClient()?.currentUser?.uid;
    const masterActive = isMasterOwnerEmail(currentUser?.email) || isOwner;
    const targetCtx = pendingContext || { type: 'CORPORATE' as const };
    const isClosed = CloudSyncService.isWorkspaceClosed(resolvedUid, targetCtx.type);
    saveWorkspaceContext(targetCtx);
    setPendingContext(null);
    setIsTransitioning(false);

    if (isClosed || (!masterActive && !AppStorage.isOnboardingCompleted(targetCtx.type))) {
      setIsOnboardingActive(true);
    } else {
      setIsOnboardingActive(false);
      setActiveModule('inicio');
      showToast('Ambiente ativo: Minha Empresa (Corporativo)');
    }
  };

  const handleDeactivateCurrentProfile = () => {
    const resolvedUid = currentUser?.uid || getFirebaseAuthClient()?.currentUser?.uid;
    const currentType = context.type;
    const otherType = currentType === 'CORPORATE' ? 'PERSONAL' : 'CORPORATE';
    const currentLabel = currentType === 'CORPORATE' ? 'Minha Empresa' : 'Meu Trabalho';
    const otherLabel = otherType === 'CORPORATE' ? 'Minha Empresa' : 'Meu Trabalho';
    const masterActive = isMasterOwnerEmail(currentUser?.email) || isOwner;

    // Limpa os dados locais e onboarding do ambiente atual e remove da nuvem
    AppStorage.clearEnvironmentData(currentType);
    void CloudSyncService.deleteWorkspaceFromCloud(resolvedUid, currentType);

    const isOtherClosed = CloudSyncService.isWorkspaceClosed(resolvedUid, otherType);

    if (!isOtherClosed) {
      saveWorkspaceContext(
        otherType === 'CORPORATE' && masterActive
          ? { type: 'CORPORATE', organizationName: 'ESCORP I.D.S.', role: 'ADMIN' }
          : { type: otherType }
      );
      setActiveModule('inicio');
      setIsOnboardingActive(!masterActive && !AppStorage.isOnboardingCompleted(otherType));
      showToast(`Perfil ${currentLabel} encerrado. Você está operando agora em ${otherLabel}.`);
    } else {
      localStorage.removeItem('opensketch_environment_selected');
      localStorage.removeItem('opensketch_active_context');
      setIsEnvironmentSelected(false);
      setIsOnboardingActive(false);
      setActiveModule('inicio');
      showToast(`Perfil ${currentLabel} encerrado. Escolha um ambiente para continuar.`);
    }
  };

  const handleTerminateFullAccount = () => {
    const uidToTerminate = currentUser?.uid || getFirebaseAuthClient()?.currentUser?.uid || null;
    CloudSyncService.stopRealtimeSync();
    void terminateCurrentUserAccount(uidToTerminate);
    AppStorage.clearAllUserData();
    clearCachedOwnerState();
    clearCachedPlanForUid(uidToTerminate);
    setIsOwner(false);
    setUserPlan('free');
    saveUserSession(null);
    setIsEnvironmentSelected(false);
    setIsOnboardingActive(false);
    setActiveModule('inicio');
    setChatResetKey((k) => k + 1);
    navigatePublic('/');
  };

  const activeObjectUrlRef = React.useRef<string | null>(null);
  const uploadedFileMetaRef = React.useRef<{ name: string; type: string; size: number } | null>(null);

  const clearActiveDocument = () => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
    uploadedFileMetaRef.current = null;
    setActiveDocumentUrl(null);
    setActiveExtraction(null);
  };

  useEffect(() => {
    return () => {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };
  }, []);

  // Document upload / paste real extraction via /api/clients/extract-document
  const handleFileReceived = async (file: File) => {
    if (file.size > 5 * 1024 * 1024) {
      showToast('Arquivo muito grande. O limite máximo para digitalização é de 5 MB.');
      return;
    }

    setUploadProgress(25);
    const timer = setInterval(() => {
      setUploadProgress((prev) => (prev >= 85 ? 85 : prev + 15));
    }, 180);

    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Falha ao ler o arquivo selecionado.'));
        reader.readAsDataURL(file);
      });

      const idToken = await getCurrentFirebaseIdToken();
      const res = await fetch(`${getApiBaseUrl()}/api/clients/extract-document`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'image/png',
          base64Data,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.fallback || !data?.extracted) {
        showToast(
          data?.message ||
            'Não foi possível extrair os dados do documento. Tente outra imagem mais nítida.'
        );
        return;
      }

      const ext = data.extracted as Record<string, unknown>;
      const parseBrlNumber = (val: unknown): number => {
        if (typeof val === 'number') return Number.isFinite(val) && val >= 0 ? val : 0;
        if (typeof val !== 'string') return 0;
        const cleaned = val.replace(/[^\d.,-]/g, '').trim();
        if (!cleaned) return 0;
        const normalized = cleaned.includes(',')
          ? cleaned.replace(/\./g, '').replace(',', '.')
          : cleaned;
        const n = Number(normalized);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      };

      const parsedTotal = parseBrlNumber(ext.total_amount ?? ext.valor ?? ext.total);
      const rawItems = Array.isArray(ext.items) && ext.items.length > 0 ? ext.items : [];
      const mappedItems = rawItems.length > 0
        ? (rawItems as Array<Record<string, unknown>>).map((it, i: number) => {
            const qty = Number(it?.quantity || 1);
            const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
            const unitPrice = parseBrlNumber(it?.unit_price);
            const totalPrice = parseBrlNumber(it?.total_price) || Number((unitPrice * safeQty).toFixed(2));
            return {
              item_index: Number(it?.item_index ?? i + 1),
              description: String(it?.description || 'Item do documento'),
              quantity: safeQty,
              unit_price: unitPrice || Number((totalPrice / safeQty).toFixed(2)),
              total_price: totalPrice,
              sku_code: it?.sku_code ? String(it.sku_code) : undefined,
            };
          })
        : [
            {
              item_index: 1,
              description: String(ext.contexto || ext.observacoes || ext.segmento || file.name || 'Lançamento digitalizado'),
              quantity: 1,
              unit_price: parsedTotal,
              total_price: parsedTotal,
            },
          ];

      const itemsSum = Number(mappedItems.reduce((acc, it) => acc + it.total_price, 0).toFixed(2));
      const safeTotal = parsedTotal > 0 ? parsedTotal : itemsSum;

      const extractedPayload: ExtractedInvoiceData = {
        invoice_number: String(ext.invoice_number || `DOC-${Date.now().toString().slice(-5)}`),
        issuer_name: String(ext.issuer_name || ext.nome || 'Emitente não identificado'),
        issuer_tax_id: String(ext.issuer_tax_id || ext.cpf || ''),
        issued_at: String(ext.issued_at || new Date().toISOString().slice(0, 10)),
        total_amount: safeTotal,
        currency: 'BRL',
        confidence_score: typeof ext.confidence_score === 'number' ? ext.confidence_score : 0.9,
        items: mappedItems,
      };

      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
      let previewUrl = '/assets/opensketch-brand-reference.jpg';
      if (file.type.startsWith('image/')) {
        previewUrl = URL.createObjectURL(file);
        activeObjectUrlRef.current = previewUrl;
      }
      uploadedFileMetaRef.current = {
        name: file.name,
        type: file.type || 'image/png',
        size: file.size,
      };

      setUploadProgress(100);
      setActiveDocumentUrl(previewUrl);
      setActiveExtraction(extractedPayload);
      showToast('Documento extraído com sucesso! Abrindo Split-View para conferência...');
    } catch (rawErr: unknown) {
      const err = asErrorLike(rawErr);
      showToast(err?.message || 'Erro de comunicação ao extrair o documento.');
    } finally {
      clearInterval(timer);
      setTimeout(() => setUploadProgress(0), 250);
    }
  };

  const handleLoadDemoInvoice = () => {
    setActiveDocumentUrl('/assets/opensketch-brand-reference.jpg');
    setActiveExtraction(MOCK_INVOICE_DATA);
    showToast('Nota demonstrativa aberta no Split-View.');
  };

  const handleConfirmSale = async (data: ExtractedInvoiceData) => {
    await new Promise((res) => setTimeout(res, 500));

    // Save document to Biblioteca
    const fileMeta = uploadedFileMetaRef.current;
    AppStorage.addDocument(context.type, {
      id: `ARQ-${Date.now().toString().slice(-5)}`,
      fileName: fileMeta?.name || `Comprovante_${data.invoice_number.replace(/[^a-zA-Z0-9]/g, '_')}.png`,
      category: 'IMAGE',
      mimeType: fileMeta?.type || 'image/png',
      fileSizeBytes: fileMeta?.size || 0,
      uploadedAt: new Date().toLocaleString('pt-BR'),
      description: `Comprovante registrado para ${data.issuer_name || 'Diversos'}.`,
      aiAccessible: true,
    });

    // Update Realized Revenue in Metas & Objetivos
    AppStorage.addRealizedRevenue(context.type, data.total_amount, 'Vendas Diretas de Produtos');

    if (currentUser?.uid || currentUser?.email) {
      CloudSyncService.schedulePush(
        currentUser.uid || currentUser.email.toLowerCase(),
        normalizeWorkspaceEnv(context.type),
        true
      );
    }

    showToast(
      `Venda ${data.invoice_number} (R$ ${data.total_amount.toFixed(2)}) confirmada sob escopo ${
        context.type === 'CORPORATE' ? 'Minha Empresa' : 'Meu Trabalho'
      }! Catalogado na Biblioteca e Metas atualizadas.`
    );
    clearActiveDocument();
  };

  const activeProfile = AppStorage.getProfile(context.type);
  const activeDisplayName = (activeProfile.fullName || currentUser?.name || '').trim();

  // Render the corresponding native view component strictly decoupling all modules
  const renderActiveModuleView = () => {
    switch (activeModule) {
      case 'inicio':
        return (
          <HomeOperationsCenter
            key={`home-${context.type}-${chatResetKey}`}
            context={context}
            userName={activeDisplayName}
            onFileReceived={handleFileReceived}
            uploadProgress={uploadProgress}
            onLoadDemoInvoice={handleLoadDemoInvoice}
            onNavigateModule={(id) => setActiveModule(id)}
            userPlan={userPlan}
            isOwner={isOwner}
            onRequestUpgrade={openUpgradeModal}
          />
        );
      case 'clientes':
        return <ClientesView context={context} />;
      case 'equipe':
        if (context.type !== 'CORPORATE') {
          return (
            <HomeOperationsCenter
              key={`home-${context.type}-${chatResetKey}`}
              context={context}
              userName={activeDisplayName}
              onFileReceived={handleFileReceived}
              uploadProgress={uploadProgress}
              onLoadDemoInvoice={handleLoadDemoInvoice}
              onNavigateModule={(id) => setActiveModule(id)}
              userPlan={userPlan}
              isOwner={isOwner}
              onRequestUpgrade={openUpgradeModal}
            />
          );
        }
        if (!isOwner && userPlan !== 'pro_lifetime') {
          return (
            <div
              style={{
                flex: 1,
                padding: '48px 24px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                color: '#D9DEE4',
              }}
            >
              <span style={{ fontSize: '48px', marginBottom: '16px' }}>🔒</span>
              <h2 style={{ fontSize: '22px', fontWeight: 700, color: '#F8FAFC', marginBottom: '10px' }}>
                Minha Equipe (Corporativo)
              </h2>
              <p style={{ maxWidth: '480px', color: '#94A3B8', fontSize: '14px', lineHeight: 1.6, marginBottom: '24px' }}>
                Desbloqueie o módulo <strong>Minha Equipe</strong> assinando o <strong>Plano Completo Vitalício (R$ 119,99)</strong>.
              </p>
              <button
                type="button"
                onClick={() => openUpgradeModal('pro_lifetime', 'Minha Equipe')}
                style={{
                  padding: '12px 24px',
                  backgroundColor: '#2C4863',
                  color: '#FFFFFF',
                  border: '1px solid #4A7296',
                  borderRadius: '10px',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Desbloquear Plano Vitalício
              </button>
            </div>
          );
        }
        return <MinhaEquipeView context={context} />;
      case 'anuncios':
        return <AnunciosView context={context} />;
      case 'metas':
        return <MetasObjetivosView context={context} />;
      case 'biblioteca':
        return (
          <BibliotecaView
            context={context}
            userPlan={userPlan}
            isOwner={isOwner}
            onRequestUpgrade={openUpgradeModal}
          />
        );
      case 'perfil':
      case 'configuracoes':
        return (
          <ConfiguracoesView
            context={context}
            onSwitchContext={handleSwitchContext}
            theme={theme}
            onToggleTheme={(newTheme) => {
              setTheme(newTheme);
              localStorage.setItem('opensketch_theme', newTheme);
            }}
            userEmail={currentUser?.email || 'usuario@opensketch.app'}
            isOwner={isOwner}
            onDeactivateCurrentProfile={handleDeactivateCurrentProfile}
            onTerminateFullAccount={handleTerminateFullAccount}
          />
        );
      case 'prospeccao':
        if (!isOwner && userPlan === 'free') {
          return (
            <div
              style={{
                flex: 1,
                padding: '48px 24px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                color: '#D9DEE4',
              }}
            >
              <span style={{ fontSize: '48px', marginBottom: '16px' }}>🔒</span>
              <h2 style={{ fontSize: '22px', fontWeight: 700, color: '#F8FAFC', marginBottom: '10px' }}>
                Prospecção & Mercado B2B
              </h2>
              <p style={{ maxWidth: '480px', color: '#94A3B8', fontSize: '14px', lineHeight: 1.6, marginBottom: '24px' }}>
                Desbloqueie a busca de empresas B2B e geração de scripts com IA assinando o <strong>Plano Essencial (R$ 39,99/mês)</strong> ou o <strong>Plano Completo Vitalício (R$ 119,99)</strong>.
              </p>
              <button
                type="button"
                onClick={() => openUpgradeModal('essential_monthly', 'Prospecção & Mercado B2B')}
                style={{
                  padding: '12px 24px',
                  backgroundColor: '#2C4863',
                  color: '#FFFFFF',
                  border: '1px solid #4A7296',
                  borderRadius: '10px',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Desbloquear Módulo Agora
              </button>
            </div>
          );
        }
        return <ProspeccaoView />;
      case 'financeiro':
        if (!isOwner && userPlan !== 'pro_lifetime' && context.type === 'CORPORATE') {
          return (
            <div
              style={{
                flex: 1,
                padding: '48px 24px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                color: '#D9DEE4',
              }}
            >
              <span style={{ fontSize: '48px', marginBottom: '16px' }}>🔒</span>
              <h2 style={{ fontSize: '22px', fontWeight: 700, color: '#F8FAFC', marginBottom: '10px' }}>
                Centro de Inteligência Financeira & Margem
              </h2>
              <p style={{ maxWidth: '480px', color: '#94A3B8', fontSize: '14px', lineHeight: 1.6, marginBottom: '24px' }}>
                Recurso exclusivo do ambiente <strong>Minha Empresa</strong> no <strong>Plano Completo Vitalício (R$ 119,99 pagamento único)</strong>.
              </p>
              <button
                type="button"
                onClick={() => openUpgradeModal('pro_lifetime', 'Centro de Inteligência Financeira & Margem')}
                style={{
                  padding: '12px 24px',
                  backgroundColor: '#2C4863',
                  color: '#FFFFFF',
                  border: '1px solid #4A7296',
                  borderRadius: '10px',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Desbloquear no Plano Vitalício
              </button>
            </div>
          );
        }
        return <FinanceiroView context={context} />;
      default:
        return (
          <HomeOperationsCenter
            context={context}
            onFileReceived={handleFileReceived}
            uploadProgress={uploadProgress}
            onLoadDemoInvoice={handleLoadDemoInvoice}
            userPlan={userPlan}
            isOwner={isOwner}
            onRequestUpgrade={openUpgradeModal}
          />
        );
    }
  };

  const renderFloatingToast = () =>
    notification ? (
      <div
        role="status"
        aria-live="polite"
        className="responsive-toast"
        style={{
          position: 'fixed',
          bottom: '24px',
          right: '24px',
          backgroundColor: '#1C1E22',
          border: '1px solid #3D5A73',
          boxShadow: '0 4px 20px rgba(0,0,0,0.6)',
          color: '#D9DEE4',
          padding: '12px 20px',
          borderRadius: '8px',
          fontSize: '13px',
          zIndex: 9999,
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
        }}
      >
        <span aria-hidden="true">⚡</span>
        <span>{notification}</span>
      </div>
    ) : null;

  // 0. Public Legal Routes (/privacidade e /termos — acessíveis sem login para validação OAuth)
  if (typeof window !== 'undefined') {
    const currentPath = window.location.pathname.toLowerCase();
    if (currentPath === '/privacidade' || currentPath === '/privacidade/') {
      return (
        <React.Suspense fallback={<ModuleLoadingFallback />}>
          <PublicLegalPage initialTab="privacidade" />
        </React.Suspense>
      );
    }
    if (currentPath === '/termos' || currentPath === '/termos/') {
      return (
        <React.Suspense fallback={<ModuleLoadingFallback />}>
          <PublicLegalPage initialTab="termos" />
        </React.Suspense>
      );
    }
  }

  // 1. Initial Splash Screen
  if (isInitializing) {
    return (
      <PlatformSplashScreen
        onInitializationComplete={() => setIsInitializing(false)}
      />
    );
  }

  // 2. Public Vitrine / Authentication Screens (quando não autenticado)
  if (!currentUser) {
    if (publicRoute === '/privacidade') {
      return (
        <React.Suspense fallback={<ModuleLoadingFallback />}>
          <PublicLegalPage initialTab="privacidade" />
        </React.Suspense>
      );
    }
    if (publicRoute === '/termos') {
      return (
        <React.Suspense fallback={<ModuleLoadingFallback />}>
          <PublicLegalPage initialTab="termos" />
        </React.Suspense>
      );
    }
    if (publicRoute === '/cadastro' || publicRoute === '/criar-conta' || publicRoute === '/ativar-conta') {
      const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const activationToken = searchParams?.get('token');
      const activationRef = searchParams?.get('ref');
      const prefilledEmail = searchParams?.get('email');
      return (
        <>
          <React.Suspense fallback={<ModuleLoadingFallback />}>
            <RegisterScreen
            activationToken={activationToken}
            activationRef={activationRef}
            prefilledEmail={prefilledEmail}
            onRegisterSuccess={(user) => {
              saveUserSession(user);
              handleSelectEnvironment({ type: 'PERSONAL' });
              if (typeof window !== 'undefined') {
                window.history.pushState({}, '', '/');
                const pending = localStorage.getItem('opensketch_pending_checkout_plan');
                if (pending === 'essential_monthly' || pending === 'pro_lifetime') {
                  localStorage.removeItem('opensketch_pending_checkout_plan');
                  openUpgradeModal(pending, null);
                }
              }
            }}
            onNavigateLogin={() => navigatePublic('/entrar')}
            onNavigateHome={() => navigatePublic('/')}
          />
          </React.Suspense>
          {renderFloatingToast()}
        </>
      );
    }

    if (publicRoute === '/entrar') {
      return (
        <>
          <React.Suspense fallback={<ModuleLoadingFallback />}>
            <AuthScreen
            onLoginSuccess={(user) => {
              saveUserSession(user);
              if (isMasterOwnerEmail(user.email)) {
                AppStorage.seedMasterAccountDefaults(user.uid);
                setIsOwner(true);
                setUserPlan('pro_lifetime');
                setIsOnboardingActive(false);
                saveWorkspaceContext({
                  type: 'CORPORATE',
                  organizationName: 'ESCORP I.D.S.',
                  role: 'ADMIN',
                });
              } else {
                handleSelectEnvironment({ type: 'PERSONAL' });
              }
              if (typeof window !== 'undefined') {
                window.history.pushState({}, '', '/');
                const pending = localStorage.getItem('opensketch_pending_checkout_plan');
                if (pending === 'essential_monthly' || pending === 'pro_lifetime') {
                  localStorage.removeItem('opensketch_pending_checkout_plan');
                  openUpgradeModal(pending, null);
                }
              }
            }}
            onNavigateHome={() => navigatePublic('/')}
            onNavigateRegister={() => navigatePublic('/cadastro')}
          />
          </React.Suspense>
          {renderFloatingToast()}
        </>
      );
    }

    const landingRoute: PublicPageRoute =
      publicRoute === '/recursos' || publicRoute === '/blog' || publicRoute === '/planos'
        ? publicRoute
        : '/';

    return (
      <>
        <React.Suspense fallback={<ModuleLoadingFallback />}>
          <LandingPage
          currentRoute={landingRoute}
          onNavigate={navigatePublic}
          onSelectPlan={handleLandingPlanSelect}
          checkoutLoadingPlan={landingCheckoutLoading}
          checkoutError={landingCheckoutError}
        />
        </React.Suspense>
        {anonCheckoutForm.isOpen && (
          <div
            onClick={() => !landingCheckoutLoading && setAnonCheckoutForm((prev) => ({ ...prev, isOpen: false }))}
            style={{
              position: 'fixed',
              inset: 0,
              backgroundColor: 'rgba(5, 7, 10, 0.84)',
              backdropFilter: 'blur(8px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 3400,
              padding: '16px',
            }}
          >
            <form
              className="responsive-modal-card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="anon-checkout-title"
              onSubmit={handleAnonPrePixSubmit}
              onClick={(e) => e.stopPropagation()}
              style={{
                backgroundColor: '#11151C',
                border: '1px solid #3B5B78',
                borderRadius: '18px',
                maxWidth: '440px',
                width: '100%',
                maxHeight: '92vh',
                overflowY: 'auto',
                padding: '26px',
                boxShadow: '0 24px 64px rgba(0, 0, 0, 0.8)',
                color: '#F8FAFC',
                boxSizing: 'border-box',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: '14px' }}>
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
                    Checkout Seguro PagBank • PIX
                  </div>
                  <h2 id="anon-checkout-title" style={{ margin: 0, fontSize: '20px', fontWeight: 700, color: '#F8FAFC' }}>
                    {anonCheckoutForm.plan === 'pro_lifetime'
                      ? 'Plano Completo Vitalício (R$ 119,99)'
                      : 'Plano Essencial Mensal (R$ 39,99/mês)'}
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={landingCheckoutLoading !== null}
                  onClick={() => setAnonCheckoutForm((prev) => ({ ...prev, isOpen: false }))}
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
              <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: '#94A3B8', lineHeight: 1.5 }}>
                Informe seu e-mail e CPF para vincular o plano automaticamente após o pagamento (via senha ou botão Google) e enviar a confirmação por e-mail.
              </p>

              {anonCheckoutForm.error && (
                <div
                  style={{
                    marginBottom: '14px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    backgroundColor: 'rgba(239, 68, 68, 0.14)',
                    border: '1px solid rgba(239, 68, 68, 0.45)',
                    color: '#FCA5A5',
                    fontSize: '12.5px',
                    lineHeight: 1.45,
                  }}
                >
                  {anonCheckoutForm.error}
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '18px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#CBD5E1', marginBottom: '5px' }}>
                    E-mail para acesso *
                  </label>
                  <input
                    type="email"
                    required
                    autoFocus
                    value={anonCheckoutForm.email}
                    onChange={(e) => setAnonCheckoutForm((prev) => ({ ...prev, email: e.target.value }))}
                    placeholder="seu@email.com"
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #2D3540',
                      backgroundColor: '#090B0E',
                      color: '#F8FAFC',
                      fontSize: '14px',
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#CBD5E1', marginBottom: '5px' }}>
                    CPF ou CNPJ *
                  </label>
                  <input
                    type="text"
                    required
                    inputMode="numeric"
                    value={anonCheckoutForm.cpf}
                    onChange={(e) =>
                      setAnonCheckoutForm((prev) => ({ ...prev, cpf: formatAnonCpfCnpj(e.target.value) }))
                    }
                    placeholder="000.000.000-00"
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #2D3540',
                      backgroundColor: '#090B0E',
                      color: '#F8FAFC',
                      fontSize: '14px',
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#CBD5E1', marginBottom: '5px' }}>
                    Nome completo (opcional)
                  </label>
                  <input
                    type="text"
                    value={anonCheckoutForm.name}
                    onChange={(e) => setAnonCheckoutForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="Como deseja ser chamado(a)"
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #2D3540',
                      backgroundColor: '#090B0E',
                      color: '#F8FAFC',
                      fontSize: '14px',
                    }}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={landingCheckoutLoading !== null}
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '10px',
                  border: '1px solid #4A7296',
                  backgroundColor: '#2C4863',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: landingCheckoutLoading ? 'wait' : 'pointer',
                  opacity: landingCheckoutLoading ? 0.72 : 1,
                }}
              >
                {landingCheckoutLoading ? 'Gerando QR Code PIX PagBank...' : 'Gerar QR Code PIX agora'}
              </button>
            </form>
          </div>
        )}
        {renderFloatingToast()}
        {Boolean(landingPixData) && (
          <React.Suspense fallback={null}>
            <PixPaymentModal
          isOpen={Boolean(landingPixData)}
          data={landingPixData}
          isAnonymous={true}
          onClose={() => {
            setLandingPixData(null);
            try {
              if (typeof sessionStorage !== 'undefined') {
                sessionStorage.removeItem(PENDING_ANON_PIX_STORAGE_KEY);
              }
            } catch (err: unknown) {
              logClientWarning('App.clearPendingAnonPixOnClose', err);
            }
          }}
          onActivationConfirmed={(activationToken, email) => {
            setLandingPixData(null);
            try {
              if (typeof sessionStorage !== 'undefined') {
                sessionStorage.removeItem(PENDING_ANON_PIX_STORAGE_KEY);
              }
            } catch (err: unknown) {
              logClientWarning('App.clearPendingAnonPixOnConfirm', err);
            }
            const resolvedEmail = (email || landingPixEmail || '').trim();
            const qs = new URLSearchParams({ token: activationToken });
            if (resolvedEmail) qs.set('email', resolvedEmail);
            if (typeof window !== 'undefined') {
              window.history.pushState({}, '', `/criar-conta?${qs.toString()}`);
            }
            setPublicRoute('/criar-conta');
          }}
        />
          </React.Suspense>
        )}
      </>
    );
  }

  // 3. Guided Onboarding (Passo 3: Questionário de 2 passos exibido APENAS NO PRIMEIRO ACESSO do perfil, nunca para conta mestre)
  const onboardingUid = currentUser?.uid || getFirebaseAuthClient()?.currentUser?.uid;
  const isCurrentWorkspaceClosed = CloudSyncService.isWorkspaceClosed(onboardingUid, context.type);
  if (isOnboardingActive && ((!isOwner && !isMasterOwnerEmail(currentUser?.email)) || isCurrentWorkspaceClosed)) {
    return (
      <>
        <React.Suspense fallback={<ModuleLoadingFallback />}>
          <OnboardingScreen
          context={context}
          userEmail={currentUser.email}
          onComplete={async () => {
            await CloudSyncService.updateWorkspaceStatus(onboardingUid, context.type, 'active');
            void CloudSyncService.pushCurrentWorkspaceNow(context.type);
            setIsOnboardingActive(false);
            setIsEnvironmentSelected(true);
            setActiveModule('inicio');
            showToast(
              `✓ Perfil configurado com sucesso! Bem-vindo ao ${
                context.type === 'CORPORATE' ? 'Minha Empresa' : 'Meu Trabalho'
              }.`
            );
          }}
          onBackToEnvironmentSelection={() => {
            setIsOnboardingActive(false);
            setIsEnvironmentSelected(false);
          }}
        />
        </React.Suspense>
        {renderFloatingToast()}
      </>
    );
  }

  // 4. Environment Selection Screen (Passo 2: Escolha entre Meu Trabalho e Minha Empresa)
  // Usuário no Plano Gratuito entra direto em "Meu Trabalho" no Simulador de Comissão
  if (!isEnvironmentSelected && (isOwner || userPlan !== 'free')) {
    return (
      <>
        {isTransitioning && (
          <EnvironmentTransitionOverlay
            targetEnvironmentName="Minha Empresa"
            onTransitionComplete={handleTransitionOverlayFinished}
          />
        )}
        <EnvironmentSelectionScreen
          userEmail={currentUser.email}
          userPlan={userPlan}
          isOwner={isOwner}
          onRequestUpgrade={(reqPlan, feature) => openUpgradeModal(reqPlan, feature)}
          onSelectEnvironment={(selectedContext) => {
            handleSelectEnvironment(selectedContext);
          }}
        />
        {upgradeModal.isOpen && (
          <React.Suspense fallback={null}>
            <UpgradeCheckoutModal
              isOpen={upgradeModal.isOpen}
              currentPlan={userPlan}
              initialHighlightPlan={upgradeModal.highlightPlan}
              lockedFeatureName={upgradeModal.featureName}
              userName={currentUser.name}
              onClose={() => setUpgradeModal((prev) => ({ ...prev, isOpen: false }))}
            />
          </React.Suspense>
        )}
        {renderFloatingToast()}
      </>
    );
  }

  return (
    <div
      className="app-shell-root"
      style={{
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: theme === 'light' ? '#F3F4F6' : '#121417',
        color: theme === 'light' ? '#111827' : '#D9DEE4',
        overflow: 'hidden',
        transition: 'background-color 0.25s ease, color 0.25s ease',
      }}
    >
      {/* ================= 1. TOPBAR COM LOGO FIXA NO CANTO SUPERIOR ESQUERDO ================= */}
      <HeaderNavigation
        currentContext={context}
        onSwitchContext={handleSwitchContext}
        userEmail={currentUser.email}
        displayName={activeDisplayName}
        userPlan={userPlan}
        isOwner={isOwner}
        onRequestUpgrade={(reqPlan, feature) => openUpgradeModal(reqPlan, feature)}
        onNavigateHome={() => {
          setChatResetKey((k) => k + 1);
          setActiveModule('inicio');
          setIsMobileMenuOpen(false);
        }}
        onToggleMobileMenu={() => setIsMobileMenuOpen((prev) => !prev)}
        onLogout={() => {
          const apiBase = getApiBaseUrl();
          if (apiBase) {
            fetch(`${apiBase}/api/auth/logout`, {
              method: 'POST',
              credentials: 'include',
            }).catch((err: unknown) => logClientWarning('App.handlePlanActivated', err));
          }
          CloudSyncService.stopRealtimeSync();
          signOutFirebase();
          AppStorage.clearAllLocalSessionData();
          AppStorage.setActiveUserUid('anon');
          clearCachedOwnerState();
          clearCachedPlanForUid(currentUser?.uid);
          setIsOwner(false);
          setUserPlan('free');
          setIsOnboardingActive(false);
          setIsEnvironmentSelected(false);
          setActiveModule('inicio');
          setChatResetKey((k) => k + 1);
          saveUserSession(null);
          navigatePublic('/');
        }}
      />

      {/* ================= 2. TRANSIÇÃO ANIMADA DA LOGO (EXCLUSIVA PARA "MINHA EMPRESA") ================= */}
      {isTransitioning && (
        <EnvironmentTransitionOverlay
          targetEnvironmentName="Minha Empresa"
          onTransitionComplete={handleTransitionOverlayFinished}
        />
      )}

      {/* Floating Notification Toast */}
      {renderFloatingToast()}

      {/* ================= 3. SPLIT-VIEW FULLSCREEN WHEN A DOCUMENT IS BEING REVIEWED ================= */}
      {activeDocumentUrl && activeExtraction ? (
        <React.Suspense fallback={<ModuleLoadingFallback />}>
          <SplitViewScreen
          documentImageUrl={activeDocumentUrl}
          initialData={activeExtraction}
          onConfirmSale={handleConfirmSale}
          onCancel={() => {
            clearActiveDocument();
            showToast('Conferência cancelada.');
          }}
        />
        </React.Suspense>
      ) : (
        /* ================= 4. RESPONSIVE GRID (DESKTOP SIDEBAR + MOBILE DRAWER + WORK AREA) ================= */
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden', position: 'relative' }}>
          {/* Column 1: Left Sidebar (Desktop fixed, Mobile sliding drawer) */}
          {(!isMobileView || isMobileMenuOpen) && (
            <div
              style={
                isMobileView
                  ? {
                      position: 'fixed',
                      top: '60px',
                      left: 0,
                      bottom: 0,
                      width: '260px',
                      maxWidth: '85vw',
                      zIndex: 300,
                      boxShadow: '4px 0 24px rgba(0,0,0,0.8)',
                    }
                  : { display: 'flex' }
              }
            >
              <Sidebar
                currentEnvironment={context.type}
                activeModule={activeModule}
                displayName={activeDisplayName}
                userPlan={userPlan}
                isOwner={isOwner}
                onRequestUpgrade={(reqPlan, feature) => openUpgradeModal(reqPlan, feature)}
                onSelectModule={(id) => {
                  if (id === 'inicio') {
                    setChatResetKey((k) => k + 1);
                  }
                  setActiveModule(id);
                  if (isMobileView) setIsMobileMenuOpen(false);
                }}
              />
            </div>
          )}

          {/* Backdrop Overlay for Mobile Drawer */}
          {isMobileView && isMobileMenuOpen && (
            <div
              onClick={() => setIsMobileMenuOpen(false)}
              style={{
                position: 'fixed',
                top: '60px',
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: 'rgba(0,0,0,0.65)',
                backdropFilter: 'blur(3px)',
                zIndex: 299,
              }}
            />
          )}

          {/* Column 2: Expansive Right Dynamic Work Area (100% on Mobile) */}
          <main
            data-sync-version={cloudSyncVersion}
            style={{
              flex: 1,
              display: 'flex',
              overflow: 'hidden',
              backgroundColor: theme === 'light' ? '#F3F4F6' : '#121417',
              width: '100%',
            }}
          >
            <React.Suspense fallback={<ModuleLoadingFallback />}>
              {renderActiveModuleView()}
            </React.Suspense>
          </main>
        </div>
      )}

      {upgradeModal.isOpen && (
        <React.Suspense fallback={null}>
          <UpgradeCheckoutModal
            isOpen={upgradeModal.isOpen}
            currentPlan={userPlan}
            initialHighlightPlan={upgradeModal.highlightPlan}
            lockedFeatureName={upgradeModal.featureName}
            userName={currentUser.name}
            onClose={() => setUpgradeModal((prev) => ({ ...prev, isOpen: false }))}
          />
        </React.Suspense>
      )}
    </div>
  );
};
