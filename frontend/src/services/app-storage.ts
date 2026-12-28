// ==============================================================================
// OPENsketch Application Storage Service
// Implements complete local persistence for Etapa 2 interactive functionality
// Partitioned by Context Scope: 'PERSONAL' vs. 'CORPORATE'
// ==============================================================================

import { getCachedOwnerUnlockState } from './user-plan-service';
import { asErrorLike, logClientWarning } from '../utils/safe-log';

export type ActiveWorkspace = 'individual' | 'empresa';
export type ScopeType = 'PERSONAL' | 'CORPORATE' | 'individual' | 'empresa';

export function normalizeWorkspaceEnv(scope?: ScopeType): ActiveWorkspace {
  if (scope === 'CORPORATE' || scope === 'empresa') return 'empresa';
  return 'individual';
}

export const TAX_REGIME_OPTIONS = [
  { id: 'informal', label: 'Sem CNPJ / Informal (0%)', rate: 0 },
  { id: 'cnpj_tecnico', label: 'CNPJ Técnico / PFAE (CPF — alíquota por profissão, ref. 2027)', rate: 10.5 },
  { id: 'mei', label: 'MEI (0% por venda — DAS fixo)', rate: 0 },
  { id: 'simples', label: 'ME / LTDA • Simples Nacional (6%)', rate: 6 },
  { id: 'presumido', label: 'ME / LTDA • Lucro Presumido (13,33%)', rate: 13.33 },
  { id: 'real', label: 'Lucro Real (18,5%)', rate: 18.5 },
] as const;

export type CnpjTecnicoTier = 'saude_60' | 'liberal_30' | 'geral_cheia';

export interface CnpjTecnicoRateInfo {
  ratePct: number;
  tier: CnpjTecnicoTier;
  reductionLabel: string;
  note: string;
}

/**
 * Estima a faixa nominal de referência (CBS/IBS — transição 2027) para CNPJ Técnico / PFAE
 * com base na profissão e no subnicho cadastrados no perfil da empresa.
 */
export function getCnpjTecnicoRateByProfession(
  profession?: string,
  subniche?: string
): CnpjTecnicoRateInfo {
  const combined = `${profession || ''} ${subniche || ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (
    /(saude|medic|dentist|odonto|psicolog|fisioterap|nutricion|biomed|enferm|fonoaudi|terapia ocup|farmac|veterin|clinica med|clinica odonto|oftalmo|dermato|ortoped|pediatr|cardiolog)/.test(
      combined
    )
  ) {
    return {
      ratePct: 4.2,
      tier: 'saude_60',
      reductionLabel: 'Saúde (redução 60%)',
      note: 'Ref. 2027 (CBS/IBS): Saúde com redução de 60% (~4,2% nominal). Não é DAS fixo; IRPF/INSS seguem no CPF.',
    };
  }

  if (
    /(advog|juridic|direito|contab|contador|auditor|arquitet|engenh|educacao fisica|personal trainer|econom|administra|estatistic|corretor|perit|biolog|quimic|geolog|jornal|relacoes public)/.test(
      combined
    )
  ) {
    return {
      ratePct: 7.35,
      tier: 'liberal_30',
      reductionLabel: 'Profissão liberal regulamentada (redução 30%)',
      note: 'Ref. 2027 (CBS/IBS): Profissão liberal regulamentada com redução de 30% (~7,35% nominal). Não é DAS fixo; IRPF/INSS seguem no CPF.',
    };
  }

  return {
    ratePct: 10.5,
    tier: 'geral_cheia',
    reductionLabel: 'Serviços / autônomos em geral (alíquota cheia)',
    note: 'Ref. 2027 (CBS/IBS): Serviços em geral (~10,5% nominal). Não é DAS fixo; IRPF/INSS seguem no CPF.',
  };
}

export function resolveEffectiveProfileTaxRate(
  profile: Pick<UserProfileData, 'taxRegime' | 'defaultTaxRate' | 'profession' | 'segment'>
): number {
  if (profile.taxRegime === 'cnpj_tecnico') {
    return getCnpjTecnicoRateByProfession(profile.profession, profile.segment).ratePct;
  }
  if (typeof profile.defaultTaxRate === 'number' && Number.isFinite(profile.defaultTaxRate)) {
    return profile.defaultTaxRate;
  }
  const found = TAX_REGIME_OPTIONS.find((r) => r.id === profile.taxRegime);
  return found ? found.rate : 0;
}

export interface UserProfileData {
  ownerUid?: string;
  fullName: string;
  username: string;
  profession: string;
  segment?: string;
  clientRegistrationModeOverride?: 'full' | 'rapid' | null;
  phone?: string;
  email: string;
  taxRegime?: string;
  defaultTaxRate?: number;
  companyCnpj?: string;
  teamLinkCode?: string;
  linkedCompany?: {
    companyUsername: string;
    companyName: string;
    code: string;
    role?: 'colaborador';
    linkedAt: string;
  } | null;
  coverImage?: string | null;
  profilePhoto?: string | null;
  coverUrl?: string | null;
  avatarUrl?: string | null;
  onboardingCompleted?: boolean;
  profileUpdatedAt?: number;
}

export interface ClientRecord {
  id: string;
  name: string;
  documentTaxId: string;
  rg?: string;
  address?: string;
  email: string;
  totalInvoiced: number;
  invoicesCount: number;
  status: 'ATIVO' | 'POTENCIAL' | 'INATIVO';
  lastInvoiceDate: string;
  phone?: string;
  segment?: string;
  notes?: string;
  origin?: 'MANUAL' | 'DOCUMENTO_IA' | 'PROSPECCAO_B2B';
}

export interface AdScriptScenes {
  hook: string;
  development: string;
  cta: string;
}

export interface AdItem {
  id: string;
  title: string;
  format: '9:16' | '1:1' | '16:9';
  objective?: 'organic' | 'paid';
  version?: string;
  status?: 'APROVADO' | 'RASCUNHO' | 'REVISAO';
  impressions?: number;
  ctr?: string;
  lastUpdated: string;
  aspectRatioLabel: string;
  caption?: string;
  scriptScenes?: AdScriptScenes;
  visualDirection?: string;
  imageUrl?: string;
  videoUrl?: string;
}

export interface DistributionItem {
  label: string;
  value: number;
  percentage: number;
  color: string;
  description?: string;
}

export type ProgressEventModule =
  | 'home'
  | 'clientes'
  | 'anuncios'
  | 'prospeccao'
  | 'financeiro'
  | 'biblioteca'
  | 'metas';
export type ProgressStageKey = 'concluidos' | 'andamento' | 'alinhamento' | 'prospeccao';
export type ProgressContextTag =
  | 'fechado'
  | 'falta_alinhar'
  | 'prospectar'
  | 'continuar_prospectando'
  | 'criado'
  | 'atualizado';

export interface ProgressActivityEvent {
  id: string;
  date: string; // YYYY-MM-DD (local)
  timestamp: string; // ISO
  module: ProgressEventModule;
  actionType: string;
  contextTag: ProgressContextTag;
  stageKey: ProgressStageKey;
  summary: string;
}

export interface MetasData {
  metaTotal: number;
  realizadoTotal: number;
  deadline: string;
  cycleName: string;
  distribution: DistributionItem[];
  goalTitle?: string;
  dailyTarget?: number;
  autoProgressPoints?: number;
  activityLog?: ProgressActivityEvent[];
}

export type LibraryCategory = 'IMAGE' | 'VIDEO' | 'PDF';

export interface LibraryDocument {
  id: string;
  fileName: string;
  category: LibraryCategory;
  mimeType: string;
  fileSizeBytes: number;
  uploadedAt: string;
  description?: string;
  contentDataUrl?: string;
  aiAccessible?: boolean;
}

export interface TeamSaleRecord {
  id: string;
  productName: string;
  grossAmount: number;
  commissionRate: number;
  commissionAmount: number;
  soldAt: string;
  status?: 'CONCLUIDA' | 'ESTORNADA';
  cancelledAt?: string;
}

export interface TeamMemberRecord {
  id: string;
  ownerUid?: string;
  linkedMemberUid?: string;
  companyHandle?: string;
  name: string;
  handleOrEmail: string;
  profession?: string;
  status: 'ATIVO' | 'VINCULADO' | 'ARQUIVADO';
  commissionPct: number;
  goalAmount: number;
  weeklyGoal?: number;
  monthlyGoal?: number;
  yearlyGoal?: number;
  goalSalesCount?: number;
  linkedAt: string;
  archivedAt?: string;
  sales: TeamSaleRecord[];
}

export interface B2BLead {
  id: string;
  companyName: string;
  cnpj: string;
  segment: string;
  fitScore: number;
  estimatedVolume: string;
  region: string;
  status: 'NOVO' | 'CONTATADO' | 'QUALIFICADO' | 'CONVERTIDO';
  contactPerson?: string;
  contactEmail?: string;
  contactPhone?: string;
  notes?: string[];
  lastInteraction?: string;
}

const DEFAULT_METAS: MetasData = {
  goalTitle: 'Meta Geral de Atividades',
  metaTotal: 100,
  realizadoTotal: 0,
  deadline: '31/12/2026',
  cycleName: 'Ciclo Q4 2026',
  distribution: [
    {
      label: 'Projetos e Atendimentos Concluídos',
      value: 0,
      percentage: 40,
      color: '#3D5A73',
      description: 'Entregas finais validadas e aprovadas pelos clientes ou contratantes.',
    },
    {
      label: 'Tarefas e Execuções em Andamento',
      value: 0,
      percentage: 25,
      color: '#4A6D8C',
      description: 'Etapas de desenvolvimento, produção técnica e reuniões ativas.',
    },
    {
      label: 'Alinhamentos e Comunicação',
      value: 0,
      percentage: 20,
      color: '#10B981',
      description: 'Feedbacks recebidos, revisões e mensagens respondidas com sucesso.',
    },
    {
      label: 'Planejamento e Próximos Passos',
      value: 0,
      percentage: 15,
      color: '#F59E0B',
      description: 'Organização de agenda, novos contatos e preparação de entregas futuras.',
    },
  ],
};

const LEGACY_DEMO_DOC_IDS = new Set([
  'ARQ-101',
  'ARQ-102',
  'ARQ-201',
  'ARQ-202',
  'ARQ-301',
  'ARQ-302',
]);

const LEGACY_DEMO_DOC_NAMES = new Set([
  'Identidade_Visual_OpenSketch_Banner.png',
  'Foto_Equipe_Atendimento.jpg',
  'Apresentacao_Institucional_Servicos.mp4',
  'Demonstracao_Fluxo_Trabalho.mp4',
  'Manual_Operacional_e_Diretrizes.pdf',
  'Proposta_Comercial_e_Escopo.pdf',
]);

const DEFAULT_LEADS: B2BLead[] = [];

export class AppStorage {
  private static memoryStore: Map<string, string> = new Map();
  private static isHydratingFromCloud = false;
  private static cloudSyncHook: ((uid: string, env: ActiveWorkspace, immediate?: boolean) => void) | null = null;

  public static registerCloudSyncHook(
    hook: (uid: string, env: ActiveWorkspace, immediate?: boolean) => void
  ): void {
    this.cloudSyncHook = hook;
  }

  public static hydrateWorkspaceFromCloud(
    uid: string,
    env: ActiveWorkspace,
    data: {
      perfil?: Partial<UserProfileData>;
      clientes?: Array<Partial<ClientRecord> & { id: string }>;
      anuncios?: Array<Partial<AdItem> & { id: string }>;
      metas?: Partial<MetasData>;
      financeSim?: Record<string, string>;
      biblioteca?: Array<Partial<LibraryDocument> & { id: string }>;
      equipe?: TeamMemberRecord[];
      leads?: B2BLead[];
    },
    sensitiveClientsMap?: Record<string, { documentTaxId?: string; rg?: string }>
  ): void {
    if (!uid || this.activeUserUid !== uid || !data || typeof data !== 'object') return;
    this.isHydratingFromCloud = true;
    try {
      if (data.perfil && typeof data.perfil === 'object') {
        const localProfile = this.getProfile(env);
        const remoteProf = data.perfil as Partial<UserProfileData>;
        const localHasContent = Boolean(localProfile.fullName?.trim() || localProfile.profession?.trim());
        const remoteHasContent = Boolean(remoteProf.fullName?.trim() || remoteProf.profession?.trim());
        const localUpdatedMs = Number(localProfile.profileUpdatedAt || 0);
        const remoteUpdatedMs = Number(remoteProf.profileUpdatedAt || 0);

        if (
          remoteHasContent &&
          (!localHasContent || remoteUpdatedMs > localUpdatedMs || (localUpdatedMs === 0 && remoteUpdatedMs >= 0))
        ) {
          const mergedProfile: UserProfileData = {
            ...localProfile,
            ...remoteProf,
            segment: remoteProf.segment !== undefined ? remoteProf.segment : localProfile.segment || '',
            ownerUid: uid,
            coverImage: remoteProf.coverUrl ?? remoteProf.coverImage ?? localProfile.coverImage ?? null,
            coverUrl: remoteProf.coverUrl ?? remoteProf.coverImage ?? localProfile.coverUrl ?? null,
            profilePhoto: remoteProf.avatarUrl ?? remoteProf.profilePhoto ?? localProfile.profilePhoto ?? null,
            avatarUrl: remoteProf.avatarUrl ?? remoteProf.profilePhoto ?? localProfile.avatarUrl ?? null,
            profileUpdatedAt: remoteUpdatedMs || Date.now(),
          };
          this.safeSetItem(this.getKey('perfil', env), JSON.stringify(mergedProfile));
        }
      }
      if (Array.isArray(data.clientes)) {
        const localClients = this.getClients(env);
        const localMap = new Map(localClients.map((c) => [c.id, c]));
        const mergedClients: ClientRecord[] = data.clientes.map((c) => {
          const local = localMap.get(c.id);
          const remoteSensitive = sensitiveClientsMap?.[c.id];
          const resolvedTax = remoteSensitive?.documentTaxId || c.documentTaxId || local?.documentTaxId || '';
          const resolvedRg = remoteSensitive?.rg || c.rg || local?.rg;
          return {
            ...(c as ClientRecord),
            documentTaxId: resolvedTax,
            ...(resolvedRg ? { rg: resolvedRg } : {}),
          };
        });
        this.persistClients(env, mergedClients);
      }
      if (Array.isArray(data.anuncios)) {
        const localAds = this.getAds(env);
        const localMap = new Map(localAds.map((a) => [a.id, a]));
        const mergedAds = data.anuncios.map((a) => ({
          ...a,
          imageUrl: a.imageUrl || localMap.get(a.id)?.imageUrl,
        }));
        this.safeSetItem(this.getKey('anuncios', env), JSON.stringify(mergedAds));
      }
      if (data.metas && typeof data.metas === 'object') {
        this.safeSetItem(this.getKey('metas', env), JSON.stringify(data.metas));
      }
      if (data.financeSim && typeof data.financeSim === 'object') {
        this.safeSetItem(this.getKey('finance_sim', env), JSON.stringify(data.financeSim));
      }
      if (Array.isArray(data.biblioteca)) {
        const localDocs = this.getDocuments(env);
        const localMap = new Map(localDocs.map((d) => [d.id, d]));
        const mergedDocs = data.biblioteca.map((d) => ({
          ...d,
          contentDataUrl: d.contentDataUrl || localMap.get(d.id)?.contentDataUrl,
        }));
        this.safeSetItem(this.getKey('biblioteca', env), JSON.stringify(mergedDocs));
      }
      if (env === 'empresa') {
        if (Array.isArray(data.equipe)) {
          this.safeSetItem(this.getKey('equipe', 'empresa'), JSON.stringify(data.equipe));
        }
        if (Array.isArray(data.leads)) {
          this.safeSetItem(this.getKey('leads', 'CORPORATE'), JSON.stringify(data.leads));
        }
      }
    } finally {
      this.isHydratingFromCloud = false;
    }
  }

  public static isQuotaExceededError(err: unknown): boolean {
    return (
      (err instanceof DOMException &&
        (err.name === 'QuotaExceededError' ||
          err.code === 22 ||
          err.code === 1014 ||
          err.name === 'NS_ERROR_DOM_QUOTA_REACHED')) ||
      ((() => { const errObj = asErrorLike(err); return errObj.name === 'QuotaExceededError' || errObj.code === 22; })())
    );
  }

  private static notifyCloudSync(key: string): void {
    if (!this.isHydratingFromCloud && this.activeUserUid !== 'anon' && this.cloudSyncHook) {
      const indPrefix = `opensketch_${this.activeUserUid}_individual_`;
      const empPrefix = `opensketch_${this.activeUserUid}_empresa_`;
      if (key.startsWith(indPrefix)) {
        this.cloudSyncHook(this.activeUserUid, 'individual', key.endsWith('_perfil'));
      } else if (key.startsWith(empPrefix)) {
        this.cloudSyncHook(this.activeUserUid, 'empresa', key.endsWith('_perfil'));
      }
    }
  }

  public static safeSetItem(key: string, value: string, skipCloudSync = false): void {
    // Keep in-memory store updated for session resilience
    this.memoryStore.set(key, value);

    if (typeof localStorage === 'undefined') {
      if (!skipCloudSync) {
        this.notifyCloudSync(key);
      }
      return;
    }

    let wroteSuccessfully = false;
    try {
      localStorage.setItem(key, value);
      wroteSuccessfully = true;
    } catch (err: unknown) {
      if (this.isQuotaExceededError(err)) {
        logClientWarning('AppStorage.quotaExceeded', key);
        
        const friendlyMsg =
          'Atenção: O espaço de armazenamento do seu navegador está cheio. Recomendamos exportar seus dados em Configurações ou excluir itens antigos para liberar espaço. Seus registros permanecem salvos durante esta sessão.';

        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('opensketch:storage-warning', {
              detail: { type: 'QUOTA_EXCEEDED', message: friendlyMsg, key },
            })
          );
        }

        throw new Error(friendlyMsg);
      }
      throw err;
    } finally {
      if (wroteSuccessfully && !skipCloudSync) {
        this.notifyCloudSync(key);
      }
    }
  }

  public static safeGetItem(key: string): string | null {
    if (typeof localStorage !== 'undefined') {
      try {
        const val = localStorage.getItem(key);
        if (val !== null) return val;
      } catch (err) {
        logClientWarning('AppStorage.safeGetItem', err);
      }
    }
    return this.memoryStore.get(key) || null;
  }

  private static activeUserUid = 'anon';

  public static setActiveUserUid(uid?: string | null): void {
    const clean = (uid || '').trim();
    this.activeUserUid = clean || 'anon';
    this.clearLegacySharedKeys();
  }

  public static clearLegacySharedKeys(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const toDelete: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (
          k.startsWith('opensketch_individual_') ||
          k.startsWith('opensketch_empresa_') ||
          k.startsWith('opensketch_profile_') ||
          k.startsWith('opensketch_free_ai_daily_') ||
          k === 'opensketch_user_plan'
        ) {
          toDelete.push(k);
        }
      }
      toDelete.forEach((k) => localStorage.removeItem(k));
    } catch (err: unknown) {
      logClientWarning('AppStorage.op_11184', err);
    }
  }

  public static clearAllLocalSessionData(): void {
    this.memoryStore.clear();
    this.clearLegacySharedKeys();
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.clear();
      }
      if (typeof localStorage !== 'undefined') {
        const sessionKeys = [
          'opensketch_current_user',
          'opensketch_environment_selected',
          'opensketch_active_context',
          'opensketch_owner_state',
          'opensketch_user_plan',
          'opensketch_ai_quota_snapshot',
          'opensketch_pending_checkout_plan',
          'opensketch_profile_email',
        ];
        sessionKeys.forEach((k) => localStorage.removeItem(k));
      }
    } catch (err: unknown) {
      logClientWarning('AppStorage.op_11899', err);
    }
  }

  public static getKey(prefix: string, scope?: ScopeType): string {
    const env = normalizeWorkspaceEnv(scope);
    const uidScope = this.activeUserUid || 'anon';
    return `opensketch_${uidScope}_${env}_${prefix}`;
  }

  // ================= PERFIL =================
  public static getProfile(scope?: ScopeType): UserProfileData {
    const env = normalizeWorkspaceEnv(scope);
    const key = this.getKey('perfil', env);
    const data = this.safeGetItem(key);
    if (!data) {
      const initial: UserProfileData =
        env === 'empresa'
          ? {
              fullName: 'Minha Empresa Ltda',
              username: '@minhaempresa',
              profession: '',
              segment: '',
              email: '',
              coverImage: null,
              profilePhoto: null,
              onboardingCompleted: false,
            }
          : {
              fullName: '',
              username: '',
              profession: '',
              segment: '',
              email: '',
              coverImage: null,
              profilePhoto: null,
              onboardingCompleted: false,
            };
      this.safeSetItem(key, JSON.stringify(initial), true);
      return initial;
    }
    try {
      const parsed = JSON.parse(data);
      // Ensure onboardingCompleted flag exists
      if (typeof parsed.onboardingCompleted !== 'boolean') {
        parsed.onboardingCompleted = Boolean(parsed.profession && parsed.profession.trim().length > 0);
      }
      return parsed;
    } catch {
      return {
        fullName: env === 'empresa' ? 'Minha Empresa' : 'Hector Julian',
        username: env === 'empresa' ? '@minhaempresa' : '@hectorjulian',
        profession: '',
        segment: '',
        email: 'usuario@opensketch.app',
        onboardingCompleted: false,
      };
    }
  }

  public static saveProfile(scope: ScopeType, profile: UserProfileData): UserProfileData {
    const env = normalizeWorkspaceEnv(scope);
    const key = this.getKey('perfil', env);
    const normalizedCover = profile.coverUrl ?? profile.coverImage ?? null;
    const normalizedAvatar = profile.avatarUrl ?? profile.profilePhoto ?? null;
    const payload: UserProfileData = {
      ...profile,
      ownerUid: this.activeUserUid,
      coverImage: normalizedCover,
      coverUrl: normalizedCover,
      profilePhoto: normalizedAvatar,
      avatarUrl: normalizedAvatar,
      profileUpdatedAt: Date.now(),
    };
    this.safeSetItem(key, JSON.stringify(payload));
    return payload;
  }

  private static normalizeCompanyHandle(raw: string): string {
    const clean = (raw || '').trim().toLowerCase().replace(/^@+/, '');
    return clean ? `@${clean}` : '';
  }

  public static clearCompanyTeamLinkCode(): void {
    try {
      // Remove qualquer registro legado inseguro do localStorage compartilhado
      localStorage.removeItem('opensketch_team_links_registry');
    } catch {
      // Ignora erro de storage
    }
    const currentCorp = this.getProfile('CORPORATE');
    if (currentCorp.teamLinkCode) {
      this.saveProfile('CORPORATE', { ...currentCorp, teamLinkCode: undefined });
    }
  }

  public static getTeamMembers(): TeamMemberRecord[] {
    const key = this.getKey('equipe', 'empresa');
    try {
      const raw = this.safeGetItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      // Proteção anti-IDOR: garante que apenas registros pertencentes ao UID ativo sejam retornados
      return parsed.filter((m: TeamMemberRecord) => !m.ownerUid || m.ownerUid === this.activeUserUid);
    } catch {
      return [];
    }
  }

  public static saveTeamMembers(members: TeamMemberRecord[]): TeamMemberRecord[] {
    const key = this.getKey('equipe', 'empresa');
    const scoped = members
      .filter((m) => !m.ownerUid || m.ownerUid === this.activeUserUid)
      .map((m) => ({ ...m, ownerUid: m.ownerUid || this.activeUserUid }));
    this.safeSetItem(key, JSON.stringify(scoped));
    return scoped;
  }

  public static addTeamMember(params: {
    name: string;
    handleOrEmail: string;
    goalAmount?: number;
    commissionPct?: number;
  }): TeamMemberRecord[] {
    const members = this.getTeamMembers();
    const corp = this.getProfile('CORPORATE');
    const newMember: TeamMemberRecord = {
      id: `MEM-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ownerUid: this.activeUserUid,
      companyHandle: this.normalizeCompanyHandle(corp.username || ''),
      name: params.name.trim(),
      handleOrEmail: params.handleOrEmail.trim(),
      status: 'ATIVO',
      commissionPct: Math.max(0, Math.min(100, params.commissionPct ?? 20)),
      goalAmount: Math.max(0, params.goalAmount ?? 2000),
      linkedAt: new Date().toISOString(),
      sales: [],
    };
    return this.saveTeamMembers([newMember, ...members]);
  }

  public static updateTeamMemberGoal(
    memberId: string,
    goalAmount: number,
    commissionPct: number,
    goalSalesCount?: number,
    periodKey?: 'week' | 'month' | 'year'
  ): TeamMemberRecord[] {
    const cleanGoal = Math.max(0, goalAmount);
    const members = this.getTeamMembers().map((m) => {
      if (m.id !== memberId || (m.ownerUid && m.ownerUid !== this.activeUserUid)) return m;
      return {
        ...m,
        goalAmount: periodKey === 'month' || !periodKey ? cleanGoal : m.goalAmount,
        weeklyGoal: periodKey === 'week' ? cleanGoal : m.weeklyGoal,
        monthlyGoal: periodKey === 'month' ? cleanGoal : m.monthlyGoal,
        yearlyGoal: periodKey === 'year' ? cleanGoal : m.yearlyGoal,
        commissionPct: Math.max(0, Math.min(100, commissionPct)),
        goalSalesCount: typeof goalSalesCount === 'number' ? Math.max(0, goalSalesCount) : m.goalSalesCount,
      };
    });
    return this.saveTeamMembers(members);
  }

  public static updateTeamMemberDetails(
    memberId: string,
    updates: { name: string; handleOrEmail: string; commissionPct: number }
  ): TeamMemberRecord[] {
    const members = this.getTeamMembers().map((m) => {
      if (m.id !== memberId || (m.ownerUid && m.ownerUid !== this.activeUserUid)) return m;
      return {
        ...m,
        name: updates.name.trim() || m.name,
        handleOrEmail: updates.handleOrEmail.trim() || m.handleOrEmail,
        commissionPct: Math.max(0, Math.min(100, updates.commissionPct)),
      };
    });
    return this.saveTeamMembers(members);
  }

  public static archiveTeamMember(memberId: string): TeamMemberRecord[] {
    const members = this.getTeamMembers().map((m) => {
      if (m.id !== memberId || (m.ownerUid && m.ownerUid !== this.activeUserUid)) return m;
      return {
        ...m,
        status: 'ARQUIVADO' as const,
        archivedAt: new Date().toISOString(),
      };
    });
    return this.saveTeamMembers(members);
  }

  public static reactivateTeamMember(memberId: string): TeamMemberRecord[] {
    const members = this.getTeamMembers().map((m) => {
      if (m.id !== memberId || (m.ownerUid && m.ownerUid !== this.activeUserUid)) return m;
      return {
        ...m,
        status: m.linkedMemberUid ? ('VINCULADO' as const) : ('ATIVO' as const),
        archivedAt: undefined,
      };
    });
    return this.saveTeamMembers(members);
  }

  public static mergeRemoteLinkedMembers(
    remoteMembers: Array<{
      memberUid: string;
      companyUsername: string;
      name: string;
      handleOrEmail: string;
      profession?: string;
      status: 'VINCULADO' | 'DESVINCULADO';
      linkedAt: string;
    }>
  ): TeamMemberRecord[] {
    const current = this.getTeamMembers();
    const next = [...current];
    let changed = false;

    for (const remote of remoteMembers) {
      const idx = next.findIndex(
        (m) =>
          (m.linkedMemberUid && m.linkedMemberUid === remote.memberUid) ||
          (remote.handleOrEmail && m.handleOrEmail.toLowerCase() === remote.handleOrEmail.toLowerCase())
      );
      const mappedStatus: TeamMemberRecord['status'] =
        remote.status === 'DESVINCULADO' ? 'ARQUIVADO' : 'VINCULADO';

      if (idx >= 0) {
        const existing = next[idx];
        const nextStatus = existing.status === 'ARQUIVADO' && remote.status === 'DESVINCULADO'
          ? 'ARQUIVADO'
          : mappedStatus;
        if (
          existing.linkedMemberUid !== remote.memberUid ||
          existing.status !== nextStatus ||
          existing.name !== remote.name ||
          (remote.profession && existing.profession !== remote.profession)
        ) {
          next[idx] = {
            ...existing,
            linkedMemberUid: remote.memberUid,
            companyHandle: remote.companyUsername || existing.companyHandle,
            name: remote.name || existing.name,
            handleOrEmail: remote.handleOrEmail || existing.handleOrEmail,
            profession: remote.profession || existing.profession,
            status: nextStatus,
          };
          changed = true;
        }
      } else {
        next.unshift({
          id: `LINK-${remote.memberUid}`,
          ownerUid: this.activeUserUid,
          linkedMemberUid: remote.memberUid,
          companyHandle: remote.companyUsername,
          name: remote.name || 'Colaborador',
          handleOrEmail: remote.handleOrEmail || `@${remote.memberUid.slice(0, 8)}`,
          profession: remote.profession || '',
          status: mappedStatus,
          commissionPct: 20,
          goalAmount: 2000,
          linkedAt: remote.linkedAt || new Date().toISOString(),
          sales: [],
        });
        changed = true;
      }
    }

    return changed ? this.saveTeamMembers(next) : current;
  }

  public static getTeamGroupGoal(): number {
    const key = this.getKey('team_group_goal', 'empresa');
    try {
      const raw = this.safeGetItem(key);
      if (raw !== null) {
        const num = Number(raw);
        if (Number.isFinite(num) && num >= 0) return num;
      }
    } catch {
      // Fallback para meta do perfil corporativo
    }
    const corp = this.getProfile('CORPORATE') as UserProfileData & { teamGroupGoal?: number };
    return typeof corp.teamGroupGoal === 'number' && corp.teamGroupGoal >= 0 ? corp.teamGroupGoal : 10000;
  }

  public static saveTeamGroupGoal(goalAmount: number): number {
    const clean = Math.max(0, Number(goalAmount) || 0);
    const key = this.getKey('team_group_goal', 'empresa');
    this.safeSetItem(key, String(clean));
    const corp = this.getProfile('CORPORATE') as UserProfileData & { teamGroupGoal?: number };
    this.saveProfile('CORPORATE', { ...corp, teamGroupGoal: clean } as UserProfileData);
    return clean;
  }

  public static addTeamMemberSale(
    memberId: string,
    sale: { productName: string; grossAmount: number; commissionRate?: number; soldAt?: string }
  ): TeamMemberRecord[] {
    const members = this.getTeamMembers().map((m) => {
      if (m.id !== memberId || (m.ownerUid && m.ownerUid !== this.activeUserUid)) return m;
      const rate = typeof sale.commissionRate === 'number' ? sale.commissionRate : m.commissionPct;
      const gross = Math.max(0, sale.grossAmount);
      const commissionAmount = Number(((gross * rate) / 100).toFixed(2));
      const newSale: TeamSaleRecord = {
        id: `SALE-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        productName: sale.productName.trim() || 'Serviço / Produto',
        grossAmount: gross,
        commissionRate: rate,
        commissionAmount,
        soldAt: sale.soldAt || new Date().toISOString(),
        status: 'CONCLUIDA',
      };
      return {
        ...m,
        sales: [newSale, ...m.sales],
      };
    });
    return this.saveTeamMembers(members);
  }

  public static toggleTeamSaleRefund(memberId: string, saleId: string): TeamMemberRecord[] {
    const members = this.getTeamMembers().map((m) => {
      if (m.id !== memberId || (m.ownerUid && m.ownerUid !== this.activeUserUid)) return m;
      return {
        ...m,
        sales: m.sales.map((s) => {
          if (s.id !== saleId) return s;
          const isRefunded = s.status === 'ESTORNADA';
          return {
            ...s,
            status: isRefunded ? ('CONCLUIDA' as const) : ('ESTORNADA' as const),
            cancelledAt: isRefunded ? undefined : new Date().toISOString(),
          };
        }),
      };
    });
    return this.saveTeamMembers(members);
  }

  public static removeTeamMemberSale(memberId: string, saleId: string): TeamMemberRecord[] {
    const members = this.getTeamMembers().map((m) =>
      m.id === memberId && (!m.ownerUid || m.ownerUid === this.activeUserUid)
        ? { ...m, sales: m.sales.filter((s) => s.id !== saleId) }
        : m
    );
    return this.saveTeamMembers(members);
  }

  public static clearTeamMemberSales(memberId: string, saleIds?: string[]): TeamMemberRecord[] {
    const idSet = saleIds ? new Set(saleIds) : null;
    const members = this.getTeamMembers().map((m) => {
      if (m.id !== memberId || (m.ownerUid && m.ownerUid !== this.activeUserUid)) return m;
      return {
        ...m,
        sales: idSet ? m.sales.filter((s) => !idSet.has(s.id)) : [],
      };
    });
    return this.saveTeamMembers(members);
  }

  public static completeOnboarding(
    scope: ScopeType,
    profession: string,
    segment?: string,
    clientRegistrationModeOverride?: 'full' | 'rapid' | null
  ): UserProfileData {
    const current = this.getProfile(scope);
    const cleanProfession = (profession || '').replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
    const cleanSegment = (segment && segment.trim())
      ? segment.replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
      : cleanProfession;
    const updated: UserProfileData = {
      ...current,
      profession: cleanProfession,
      segment: cleanSegment,
      clientRegistrationModeOverride:
        clientRegistrationModeOverride === 'full' || clientRegistrationModeOverride === 'rapid'
          ? clientRegistrationModeOverride
          : null,
      onboardingCompleted: Boolean(cleanProfession.length > 0),
    };
    return this.saveProfile(scope, updated);
  }

  public static seedMasterAccountDefaults(uid?: string, ownerEmail?: string): void {
    if (uid && uid !== 'anon') {
      this.setActiveUserUid(uid);
    }
    const masterBase: Omit<UserProfileData, 'fullName' | 'username'> = {
      profession: 'Tecnologia & Software',
      segment: 'SaaS & Sistemas sob Medida',
      taxRegime: 'informal',
      defaultTaxRate: 0,
      phone: '(92) 98585-8661',
      email: ownerEmail || '',
      onboardingCompleted: true,
    };

    const existingCorp = this.getProfile('CORPORATE');
    const existingPersonal = this.getProfile('PERSONAL');
    let corpClosed = false;
    let personalClosed = false;
    try {
      const targetUid = (uid || this.activeUserUid || '').trim();
      const rawWs = targetUid ? localStorage.getItem(`opensketch_${targetUid}_workspaces_status`) : null;
      if (rawWs) {
        const parsedWs = JSON.parse(rawWs);
        corpClosed = parsedWs?.corporate === 'closed';
        personalClosed = parsedWs?.personal === 'closed';
      }
    } catch (err: unknown) {
      logClientWarning('AppStorage.op_27791', err);
    }
    this.isHydratingFromCloud = true;
    try {
      if (!corpClosed) {
        const hasSavedCorpProf = Boolean(existingCorp.profession?.trim());
        this.saveProfile('CORPORATE', {
          ...masterBase,
          ...existingCorp,
          fullName: existingCorp.fullName?.trim() || 'ESCORP I.D.S.',
          username: existingCorp.username?.trim() || '@escorpids',
          profession: hasSavedCorpProf ? existingCorp.profession : masterBase.profession,
          segment: hasSavedCorpProf
            ? (existingCorp.segment ?? '')
            : (existingCorp.segment?.trim() || masterBase.segment),
          phone: existingCorp.phone?.trim() || masterBase.phone,
          email: existingCorp.email?.trim() || masterBase.email,
          onboardingCompleted: true,
          coverImage: existingCorp.coverUrl || existingCorp.coverImage || null,
          coverUrl: existingCorp.coverUrl || existingCorp.coverImage || null,
          profilePhoto: existingCorp.avatarUrl || existingCorp.profilePhoto || null,
          avatarUrl: existingCorp.avatarUrl || existingCorp.profilePhoto || null,
        });
      }

      if (!personalClosed) {
        const hasSavedPersonalProf = Boolean(existingPersonal.profession?.trim());
        this.saveProfile('PERSONAL', {
          ...masterBase,
          ...existingPersonal,
          fullName: existingPersonal.fullName?.trim() || 'ESCORP I.D.S.',
          username: existingPersonal.username?.trim() || '@escorpids',
          profession: hasSavedPersonalProf ? existingPersonal.profession : masterBase.profession,
          segment: hasSavedPersonalProf
            ? (existingPersonal.segment ?? '')
            : (existingPersonal.segment?.trim() || masterBase.segment),
          phone: existingPersonal.phone?.trim() || masterBase.phone,
          email: existingPersonal.email?.trim() || masterBase.email,
          onboardingCompleted: true,
          coverImage: existingPersonal.coverUrl || existingPersonal.coverImage || null,
          coverUrl: existingPersonal.coverUrl || existingPersonal.coverImage || null,
          profilePhoto: existingPersonal.avatarUrl || existingPersonal.profilePhoto || null,
          avatarUrl: existingPersonal.avatarUrl || existingPersonal.profilePhoto || null,
        });
      }
    } finally {
      this.isHydratingFromCloud = false;
    }

    try {
      localStorage.setItem(
        'opensketch_owner_state',
        JSON.stringify({
          plan: 'pro_lifetime',
          isOwner: true,
          role: 'owner',
          lifetimeAccess: true,
          unlimitedQuota: true,
          isLifetime: true,
        })
      );
    } catch (err: unknown) {
      logClientWarning('AppStorage.op_29389', err);
    }
  }

  public static isOnboardingCompleted(scope?: ScopeType): boolean {
    if (getCachedOwnerUnlockState()) {
      return true;
    }
    const profile = this.getProfile(scope);
    return Boolean(
      profile.onboardingCompleted ||
        (profile.profession && profile.profession.trim().length > 0) ||
        (profile.segment && profile.segment.trim().length > 0)
    );
  }

  public static clearEnvironmentData(scope: ScopeType): void {
    const env = normalizeWorkspaceEnv(scope);
    const legacyPrefix = `opensketch_${env}_`;
    const scopedPrefix = `opensketch_${this.activeUserUid || 'anon'}_${env}_`;
    try {
      // Clear from in-memory fallback store
      for (const memKey of Array.from(this.memoryStore.keys())) {
        if (
          memKey.startsWith(scopedPrefix) ||
          memKey.startsWith(legacyPrefix) ||
          memKey.startsWith(`opensketch_onboarding_completed_`)
        ) {
          this.memoryStore.delete(memKey);
        }
      }
      // Clear from localStorage
      if (typeof localStorage !== 'undefined') {
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && (key.startsWith(scopedPrefix) || key.startsWith(legacyPrefix))) {
            keysToRemove.push(key);
          }
        }
        keysToRemove.forEach((k) => localStorage.removeItem(k));
        localStorage.removeItem(`opensketch_onboarding_completed_${scope}`);
        localStorage.removeItem(`opensketch_onboarding_completed_${env === 'empresa' ? 'CORPORATE' : 'PERSONAL'}`);
      }
    } catch (e) {
      logClientWarning('AppStorage.clearEnvironmentData', e);
    }
  }

  public static clearAllUserData(): void {
    try {
      // Clear from in-memory fallback store
      for (const memKey of Array.from(this.memoryStore.keys())) {
        if (memKey.startsWith('opensketch_')) {
          this.memoryStore.delete(memKey);
        }
      }
      // Clear from localStorage
      if (typeof localStorage !== 'undefined') {
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith('opensketch_')) {
            keysToRemove.push(key);
          }
        }
        keysToRemove.forEach((k) => localStorage.removeItem(k));
      }
    } catch (e) {
      logClientWarning('AppStorage.clearAllUserData', e);
    }
  }

  // ================= CHAT INÍCIO (SESSÃO EFÊMERA - ZERO PERSISTÊNCIA) =================
  public static getChatMessages(scope?: ScopeType): unknown[] {
    const key = this.getKey('chat_inicio', scope);
    try {
      this.memoryStore.delete(key);
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(key);
      }
    } catch (err: unknown) {
      logClientWarning('AppStorage.op_32406', err);
    }
    return [];
  }

  public static saveChatMessages(scope: ScopeType, _messages: unknown[]): void {
    // Sessão efêmera: não persiste histórico no navegador e garante limpeza de legado
    const key = this.getKey('chat_inicio', scope);
    try {
      this.memoryStore.delete(key);
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(key);
      }
    } catch (err: unknown) {
      logClientWarning('AppStorage.op_32801', err);
    }
  }

  // ================= CLIENTS (Minimização de PII no localStorage) =================
  private static maskDocumentForLocalCache(raw?: string): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed === 'Não informado') return 'Não informado';
    const digits = trimmed.replace(/\D/g, '');
    if (digits.length === 11) {
      return `***.***.***-${digits.slice(-2)}`;
    }
    if (digits.length === 14) {
      return `**.***.***/****-${digits.slice(-2)}`;
    }
    return '[PROTEGIDO]';
  }

  public static generateSafeClientId(prefix = 'CLI'): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  public static isMaskedSensitiveValue(value?: string | null): boolean {
    const trimmed = String(value || '').trim();
    if (!trimmed) return false;
    return trimmed.includes('*') || trimmed === '[PROTEGIDO]';
  }

  private static escapeCsvCell(value: unknown): string {
    let str = value === null || value === undefined ? '' : String(value);
    // Neutraliza CSV Formula Injection (Excel / LibreOffice / Google Sheets)
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    const escaped = str.replace(/"/g, '""');
    if (/[",\r\n]/.test(escaped) || str.startsWith("'")) {
      return `"${escaped}"`;
    }
    return escaped;
  }

  private static minimizeClientForLocalStorage(client: ClientRecord): ClientRecord {
    const { rg: _omittedRg, ...rest } = client;
    return {
      ...rest,
      documentTaxId: this.maskDocumentForLocalCache(client.documentTaxId),
    };
  }

  private static persistClients(scope: ScopeType, clients: ClientRecord[], skipCloudSync = false): void {
    const env = normalizeWorkspaceEnv(scope);
    const key = this.getKey('clientes', env);
    // Persiste versão minimizada no localStorage sem RG nem CPF/CNPJ em texto puro
    const minimized = clients.map((c) => this.minimizeClientForLocalStorage(c));
    this.safeSetItem(key, JSON.stringify(minimized), skipCloudSync);
    // Mantém cópia completa apenas em memória durante a sessão ativa (para edição e sync Firestore)
    this.memoryStore.set(key, JSON.stringify(clients));
  }

  public static getClients(scope?: ScopeType): ClientRecord[] {
    const env = normalizeWorkspaceEnv(scope);
    const key = this.getKey('clientes', env);
    const memData = this.memoryStore.get(key);
    const data = memData ?? this.safeGetItem(key);
    if (!data) {
      this.safeSetItem(key, JSON.stringify([]), true);
      return [];
    }
    try {
      const parsed = JSON.parse(data);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  public static saveClient(scope: ScopeType, client: ClientRecord): ClientRecord[] {
    const clients = this.getClients(scope);
    const index = clients.findIndex((c) => c.id === client.id);
    const isNew = index < 0;
    if (index >= 0) {
      clients[index] = client;
    } else {
      clients.unshift(client);
    }
    this.persistClients(scope, clients);
    if (!this.isHydratingFromCloud) {
      const notesLower = String(client.notes || '').toLowerCase();
      let contextTag: ProgressContextTag = isNew ? 'criado' : 'atualizado';
      let summary = isNew ? 'Novo cliente cadastrado' : 'Cadastro de cliente atualizado';
      if (client.status === 'ATIVO' && ((client.totalInvoiced || 0) > 0 || /fechad|vend|conclu|assinad/.test(notesLower))) {
        contextTag = 'fechado';
        summary = 'Atendimento ou venda concluída em Clientes';
      } else if (/falta\s*alinhar|alinhar|pendent|retornar/.test(notesLower)) {
        contextTag = 'falta_alinhar';
        summary = 'Cliente atualizado (falta alinhar)';
      } else if (client.status === 'POTENCIAL' && isNew) {
        contextTag = 'prospectar';
        summary = 'Novo cliente potencial cadastrado';
      }
      this.recordProgressEvent(scope, {
        module: 'clientes',
        actionType: isNew ? 'client_created' : 'client_updated',
        contextTag,
        summary,
      });
    }
    return clients;
  }

  public static deleteClient(scope: ScopeType, clientId: string): ClientRecord[] {
    const clients = this.getClients(scope).filter((c) => c.id !== clientId);
    this.persistClients(scope, clients);
    return clients;
  }

  public static setClientStatus(
    scope: ScopeType,
    clientId: string,
    status: ClientRecord['status']
  ): ClientRecord[] {
    const clients = this.getClients(scope).map((c) =>
      c.id === clientId ? { ...c, status } : c
    );
    this.persistClients(scope, clients);
    return clients;
  }

  // ================= ADS / ANÚNCIOS =================
  public static getAds(scope?: ScopeType): AdItem[] {
    const env = normalizeWorkspaceEnv(scope);
    const key = this.getKey('anuncios', env);
    const data = this.safeGetItem(key);
    if (!data) {
      this.safeSetItem(key, JSON.stringify([]), true);
      return [];
    }
    try {
      const parsed = JSON.parse(data);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  public static saveAd(scope: ScopeType, ad: AdItem): AdItem[] {
    const ads = this.getAds(scope);
    const index = ads.findIndex((a) => a.id === ad.id);
    const isNew = index < 0;
    if (index >= 0) {
      ads[index] = ad;
    } else {
      ads.unshift(ad);
    }
    try {
      this.safeSetItem(this.getKey('anuncios', scope), JSON.stringify(ads));
    } catch (rawErr: unknown) {
      const e = asErrorLike(rawErr);
      if (this.isQuotaExceededError(e) || e?.message?.includes('armazenamento')) {
        logClientWarning('AppStorage.saveAd.quotaFallback', e);
        try {
          const lightweight = ads.map((item, idx) =>
            idx === 0 ? item : { ...item, imageUrl: undefined }
          );
          this.safeSetItem(this.getKey('anuncios', scope), JSON.stringify(lightweight));
          return lightweight;
        } catch (err: unknown) {
          logClientWarning('AppStorage.saveAd.failed', err);
          throw new Error(
            'Atenção: O espaço de armazenamento do seu navegador está cheio. Exporte um backup dos seus dados em "Configurações" ou remova anúncios antigos para liberar espaço.'
          );
        }
      }
      throw e;
    }
    if (!this.isHydratingFromCloud) {
      this.recordProgressEvent(scope, {
        module: 'anuncios',
        actionType: isNew ? 'ad_created' : 'ad_updated',
        contextTag: isNew ? 'prospectar' : 'atualizado',
        summary: isNew ? 'Novo anúncio/criativo criado' : 'Anúncio/criativo atualizado',
      });
    }
    return ads;
  }

  public static deleteAd(scope: ScopeType, adId: string): AdItem[] {
    const ads = this.getAds(scope).filter((a) => a.id !== adId);
    this.safeSetItem(this.getKey('anuncios', scope), JSON.stringify(ads));
    return ads;
  }

  // ================= METAS & OBJETIVOS =================
  public static getMetas(scope?: ScopeType): MetasData {
    const env = normalizeWorkspaceEnv(scope);
    const key = this.getKey('metas', env);
    const data = this.safeGetItem(key);
    if (!data) {
      // Empresa starts 100% clean with 0% progress
      const initial: MetasData =
        env === 'empresa'
          ? {
              goalTitle: 'Meta Corporativa da Empresa',
              metaTotal: 100,
              realizadoTotal: 0,
              deadline: '31/12/2026',
              cycleName: 'Ciclo Q4 2026',
              distribution: [
                {
                  label: 'Projetos e Contratos Corporativos',
                  value: 40,
                  percentage: 40,
                  color: '#3D5A73',
                  description: 'Entregas validadas de projetos corporativos.',
                },
                {
                  label: 'Prospecções e Vendas Concluídas',
                  value: 30,
                  percentage: 30,
                  color: '#4A6D8C',
                  description: 'Novas contas ativadas no período.',
                },
                {
                  label: 'Operações e Logística',
                  value: 30,
                  percentage: 30,
                  color: '#10B981',
                  description: 'Suporte, entregas e operações diárias.',
                },
              ],
            }
          : DEFAULT_METAS;
      this.safeSetItem(key, JSON.stringify(initial), true);
      return initial;
    }
    try {
      const parsed = JSON.parse(data);
      return parsed && typeof parsed === 'object' ? parsed : DEFAULT_METAS;
    } catch {
      return DEFAULT_METAS;
    }
  }

  public static saveMetas(scope: ScopeType, metas: MetasData): MetasData {
    this.safeSetItem(this.getKey('metas', scope), JSON.stringify(metas));
    return metas;
  }

  public static getFinancialSim(scope?: ScopeType): Record<string, string> {
    const env = normalizeWorkspaceEnv(scope);
    const raw = this.safeGetItem(this.getKey('finance_sim', env));
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  public static getLocalDateKey(date = new Date()): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  public static getActiveScopeFromStorage(): ScopeType {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('opensketch_active_context');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.type === 'CORPORATE') return 'CORPORATE';
          if (parsed?.type === 'PERSONAL') return 'PERSONAL';
        }
      }
    } catch {
      // ignore
    }
    return 'PERSONAL';
  }

  private static resolveStageKeyForTag(tag: ProgressContextTag, module: ProgressEventModule): ProgressStageKey {
    if (tag === 'fechado') return 'concluidos';
    if (tag === 'falta_alinhar') return 'andamento';
    if (tag === 'prospectar' || tag === 'continuar_prospectando') return 'prospeccao';
    if (tag === 'criado') {
      return module === 'clientes' || module === 'anuncios' || module === 'prospeccao' || module === 'biblioteca'
        ? 'prospeccao'
        : 'andamento';
    }
    return 'andamento';
  }

  public static recordProgressEvent(
    scope: ScopeType,
    params: {
      module: ProgressEventModule;
      actionType: string;
      contextTag: ProgressContextTag;
      summary: string;
      throttleMs?: number;
    }
  ): MetasData {
    const current = this.getMetas(scope);
    const now = new Date();
    const nowMs = now.getTime();
    const existingLog = Array.isArray(current.activityLog) ? current.activityLog : [];

    // Throttle configurável para evitar inflar metas com cliques repetidos no mesmo item
    const minWindowMs =
      typeof params.throttleMs === 'number' && params.throttleMs >= 0
        ? params.throttleMs
        : params.module === 'financeiro'
        ? 60000
        : 12000;
    const recentMatch = existingLog.find(
      (evt) =>
        evt.module === params.module &&
        evt.actionType === params.actionType &&
        evt.contextTag === params.contextTag
    );
    if (recentMatch) {
      const latestMs = Date.parse(recentMatch.timestamp || '');
      if (Number.isFinite(latestMs) && nowMs - latestMs < minWindowMs) {
        return current;
      }
    }

    const safeSummary = String(params.summary || 'Atividade registrada')
      .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[oculto]')
      .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[oculto]')
      .replace(/[\u0000-\u001F\u007F<>]/g, '')
      .trim()
      .slice(0, 110);

    const newEvent: ProgressActivityEvent = {
      id: `evt_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      date: this.getLocalDateKey(now),
      timestamp: now.toISOString(),
      module: params.module,
      actionType: String(params.actionType || 'action').slice(0, 40),
      contextTag: params.contextTag,
      stageKey: this.resolveStageKeyForTag(params.contextTag, params.module),
      summary: safeSummary,
    };

    const nextLog = [newEvent, ...existingLog].slice(0, 180);
    const nextAutoPoints = Math.min(100, (current.autoProgressPoints || 0) + 5);
    const updated: MetasData = {
      ...current,
      dailyTarget: current.dailyTarget || 5,
      autoProgressPoints: nextAutoPoints,
      activityLog: nextLog,
    };
    const saved = this.saveMetas(scope, updated);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('opensketch:metas-updated', { detail: { scope, event: newEvent } }));
    }
    return saved;
  }

  public static saveFinancialSim(scope: ScopeType, sim: Record<string, string>): Record<string, string> {
    this.safeSetItem(this.getKey('finance_sim', scope), JSON.stringify(sim));
    if (!this.isHydratingFromCloud) {
      this.recordProgressEvent(scope, {
        module: 'financeiro',
        actionType: 'financial_sim_updated',
        contextTag: 'atualizado',
        summary: 'Simulação de margem e metas atualizada no Financeiro',
      });
    }
    return sim;
  }

  public static updateProgress(
    scope: ScopeType,
    newProgressPercent: number,
    goalTitle?: string,
    cycleName?: string,
    deadline?: string,
    dailyTarget?: number
  ): MetasData {
    const current = this.getMetas(scope);
    const clamped = Math.max(0, Math.min(100, Math.round(newProgressPercent)));
    const safeDailyTarget =
      typeof dailyTarget === 'number' && Number.isFinite(dailyTarget)
        ? Math.max(1, Math.min(50, Math.round(dailyTarget)))
        : current.dailyTarget || 5;
    const updated: MetasData = {
      ...current,
      realizadoTotal: clamped,
      metaTotal: 100,
      dailyTarget: safeDailyTarget,
      goalTitle: goalTitle || current.goalTitle || 'Meta Geral de Atividades',
      cycleName: cycleName || current.cycleName,
      deadline: deadline || current.deadline,
    };
    const saved = this.saveMetas(scope, updated);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('opensketch:metas-updated', { detail: { scope } }));
    }
    return saved;
  }

  public static resetProgress(scope: ScopeType): MetasData {
    const current = this.getMetas(scope);
    const updated: MetasData = {
      ...current,
      realizadoTotal: 0,
      autoProgressPoints: 0,
      activityLog: [],
    };
    const saved = this.saveMetas(scope, updated);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('opensketch:metas-updated', { detail: { scope } }));
    }
    return saved;
  }

  public static addRealizedRevenue(
    scope: ScopeType,
    amount: number,
    categoryName = 'Projetos e Atendimentos Concluídos'
  ): MetasData {
    const safeAmount = Number.isFinite(amount) && amount > 0 ? amount : 0;
    const current = this.getMetas(scope);
    const newRealizado = Math.min(100, current.realizadoTotal + safeAmount);

    const dist = [...current.distribution];
    const catIndex = dist.findIndex((d) => d.label === categoryName);
    if (catIndex >= 0) {
      dist[catIndex] = { ...dist[catIndex], value: dist[catIndex].value + safeAmount };
    } else if (dist.length > 0) {
      dist[0] = { ...dist[0], value: dist[0].value + safeAmount };
    }

    const totalDist = dist.reduce((acc, d) => acc + d.value, 0);
    dist.forEach((d) => {
      d.percentage = Math.round((d.value / (totalDist || 1)) * 100);
    });

    const updated: MetasData = {
      ...current,
      realizadoTotal: Math.round(newRealizado),
      distribution: dist,
    };

    return this.saveMetas(scope, updated);
  }

  // ================= BIBLIOTECA / DOCUMENTS =================
  public static getDocuments(scope?: ScopeType): LibraryDocument[] {
    const env = normalizeWorkspaceEnv(scope);
    const key = this.getKey('biblioteca', env);
    const data = this.safeGetItem(key);
    if (!data) {
      this.safeSetItem(key, JSON.stringify([]), true);
      return [];
    }
    try {
      const parsed = JSON.parse(data);
      if (!Array.isArray(parsed) || (parsed.length > 0 && !parsed[0].category)) {
        this.safeSetItem(key, JSON.stringify([]), true);
        return [];
      }
      const cleaned = parsed.filter(
        (d: { id?: string; fileName?: string }) => !LEGACY_DEMO_DOC_IDS.has(d?.id || '') && !LEGACY_DEMO_DOC_NAMES.has(d?.fileName || '')
      );
      if (cleaned.length !== parsed.length) {
        this.safeSetItem(key, JSON.stringify(cleaned), true);
      }
      return cleaned;
    } catch {
      return [];
    }
  }

  public static addDocument(scope: ScopeType, doc: LibraryDocument): LibraryDocument[] {
    const docs = this.getDocuments(scope);
    docs.unshift(doc);
    const key = this.getKey('biblioteca', scope);
    this.memoryStore.set(key, JSON.stringify(docs));
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(key, JSON.stringify(docs));
      } catch (err) {
        logClientWarning('AppStorage.saveDocument.quotaFallback', err);
        try {
          const safeDoc = {
            ...doc,
            contentDataUrl: undefined,
            description: `${doc.description ? doc.description + ' • ' : ''}(Arquivo mantido apenas nesta sessão por limite do armazenamento local)`,
          };
          const safeDocs = [safeDoc, ...docs.slice(1)];
          localStorage.setItem(key, JSON.stringify(safeDocs));
        } catch (fallbackErr: unknown) {
          logClientWarning('AppStorage.fallbackSaveDocument', fallbackErr);
        }
      }
    }
    this.notifyCloudSync(key);
    return docs;
  }

  public static updateDocument(
    scope: ScopeType,
    docId: string,
    updates: Partial<LibraryDocument>
  ): LibraryDocument[] {
    const docs = this.getDocuments(scope);
    const index = docs.findIndex((d) => d.id === docId);
    if (index >= 0) {
      docs[index] = { ...docs[index], ...updates };
      this.safeSetItem(this.getKey('biblioteca', scope), JSON.stringify(docs));
    }
    return docs;
  }

  public static deleteDocument(scope: ScopeType, docId: string): LibraryDocument[] {
    const docs = this.getDocuments(scope).filter((d) => d.id !== docId);
    this.safeSetItem(this.getKey('biblioteca', scope), JSON.stringify(docs));
    return docs;
  }

  // ================= B2B LEADS & PROSPECÇÃO (CORPORATE ONLY) =================
  public static getLeads(): B2BLead[] {
    const scopedKey = this.getKey('leads', 'CORPORATE');
    const data = this.safeGetItem(scopedKey);
    if (!data) {
      this.safeSetItem(scopedKey, JSON.stringify(DEFAULT_LEADS), true);
      return DEFAULT_LEADS;
    }
    try {
      const parsed = JSON.parse(data);
      return Array.isArray(parsed) ? parsed : DEFAULT_LEADS;
    } catch {
      return DEFAULT_LEADS;
    }
  }

  public static saveLead(lead: B2BLead): B2BLead[] {
    const leads = this.getLeads();
    const index = leads.findIndex((l) => l.id === lead.id);
    const isNew = index < 0;
    if (index >= 0) {
      leads[index] = lead;
    } else {
      leads.unshift(lead);
    }
    this.safeSetItem(this.getKey('leads', 'CORPORATE'), JSON.stringify(leads));
    if (!this.isHydratingFromCloud) {
      const targetScope = this.getActiveScopeFromStorage();
      const statusUpper = String(lead.status || '').toUpperCase();
      const contextTag: ProgressContextTag =
        statusUpper === 'CONVERTIDO' || statusUpper === 'FECHADO'
          ? 'fechado'
          : statusUpper === 'PROPOSTA' || statusUpper === 'EM_CONTATO'
          ? 'continuar_prospectando'
          : 'prospectar';
      this.recordProgressEvent(targetScope, {
        module: 'prospeccao',
        actionType: isNew ? 'lead_saved' : 'lead_updated',
        contextTag,
        summary:
          contextTag === 'fechado'
            ? 'Oportunidade fechada na Prospecção'
            : isNew
            ? 'Nova oportunidade adicionada na Prospecção'
            : 'Oportunidade atualizada na Prospecção',
      });
    }
    return leads;
  }

  public static updateLeadStatus(
    leadId: string,
    newStatus: B2BLead['status'],
    note?: string
  ): B2BLead[] {
    const leads = this.getLeads();
    const index = leads.findIndex((l) => l.id === leadId);
    if (index >= 0) {
      leads[index].status = newStatus;
      leads[index].lastInteraction = new Date().toLocaleString('pt-BR');
      if (note) {
        leads[index].notes = leads[index].notes || [];
        leads[index].notes!.unshift(note);
      }
      this.safeSetItem(this.getKey('leads', 'CORPORATE'), JSON.stringify(leads));
      if (!this.isHydratingFromCloud) {
        const targetScope = this.getActiveScopeFromStorage();
        const statusUpper = String(newStatus || '').toUpperCase();
        const contextTag: ProgressContextTag =
          statusUpper === 'CONVERTIDO'
            ? 'fechado'
            : statusUpper === 'EM_CONTATO' || statusUpper === 'PROPOSTA'
            ? 'continuar_prospectando'
            : 'atualizado';
        this.recordProgressEvent(targetScope, {
          module: 'prospeccao',
          actionType: 'lead_status_changed',
          contextTag,
          summary:
            contextTag === 'fechado'
              ? 'Lead convertido/fechado na Prospecção'
              : 'Status de lead atualizado na Prospecção',
        });
      }
    }
    return leads;
  }

  public static convertLeadToClient(leadId: string): { leads: B2BLead[]; newClient: ClientRecord; alreadyExisted?: boolean } {
    const leads = this.getLeads();
    const lead = leads.find((l) => l.id === leadId);
    if (!lead) throw new Error('Lead não encontrado.');

    lead.status = 'CONVERTIDO';
    lead.lastInteraction = new Date().toLocaleString('pt-BR');
    lead.notes = lead.notes || [];
    lead.notes.unshift('Lead convertido em Cliente Ativo na Carteira Corporativa.');
    this.safeSetItem(this.getKey('leads', 'CORPORATE'), JSON.stringify(leads));

    const existingClients = this.getClients('CORPORATE');
    const cleanLeadCnpj = String(lead.cnpj || '').replace(/\D/g, '');
    const cleanLeadPhone = String(lead.contactPhone || '').replace(/\D/g, '');
    const normLeadName = String(lead.companyName || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const duplicate = existingClients.find((c) => {
      const cDoc = String(c.documentTaxId || '').replace(/\D/g, '');
      const cPhone = String(c.phone || '').replace(/\D/g, '');
      const cName = String(c.name || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (cleanLeadCnpj.length >= 11 && cDoc === cleanLeadCnpj) return true;
      if (cleanLeadPhone.length >= 10 && cPhone === cleanLeadPhone) return true;
      if (normLeadName && cName === normLeadName) return true;
      return false;
    });

    if (duplicate) {
      return { leads, newClient: duplicate, alreadyExisted: true };
    }

    const cleanPhoneRaw = String(lead.contactPhone || '').trim();
    const hasRealPhone =
      Boolean(cleanPhoneRaw) &&
      !cleanPhoneRaw.toLowerCase().includes('sem telefone') &&
      cleanPhoneRaw.replace(/\D/g, '').length >= 8;
    const cleanCnpjRaw = String(lead.cnpj || '').trim();
    const hasRealCnpj = Boolean(cleanCnpjRaw) && cleanCnpjRaw.toLowerCase() !== 'não informado';
    const cleanEmailRaw = String(lead.contactEmail || '').trim();

    const newClient: ClientRecord = {
      id: this.generateSafeClientId('CLI-CONV'),
      name: lead.companyName.trim(),
      documentTaxId: hasRealCnpj ? cleanCnpjRaw : 'Não informado',
      email: cleanEmailRaw,
      totalInvoiced: 0.0,
      invoicesCount: 0,
      status: 'ATIVO',
      lastInvoiceDate: new Date().toLocaleDateString('pt-BR'),
      phone: hasRealPhone ? cleanPhoneRaw : undefined,
      address: String(lead.region || '').trim() || undefined,
      notes: (lead.notes || []).filter(Boolean).join('\n') || undefined,
      segment: lead.segment || 'Corporativo',
      origin: 'PROSPECCAO_B2B',
    };

    this.saveClient('CORPORATE', newClient);
    return { leads, newClient, alreadyExisted: false };
  }

  public static runAiScan(): B2BLead[] {
    const leads = this.getLeads();
    const newSamples: B2BLead[] = [
      {
        id: `LEAD-SCAN-${Date.now().toString().slice(-3)}`,
        companyName: 'AgroSul Cooperativa & Grãos',
        cnpj: '18.902.411/0001-30',
        segment: 'Agronegócio & Grãos',
        fitScore: 94,
        estimatedVolume: 'R$ 210.000 / mês',
        region: 'Londrina - PR',
        status: 'NOVO',
        contactPerson: 'Geraldo Antunes',
        contactEmail: 'compras@agrosulcoop.com.br',
        contactPhone: '(43) 3344-5500',
        notes: ['Mapeamento preditivo: Alto volume de notas de transporte agrícola detectado.'],
        lastInteraction: new Date().toLocaleString('pt-BR'),
      },
      {
        id: `LEAD-SCAN-${(Date.now() + 1).toString().slice(-3)}`,
        companyName: 'NextGen Soluções em Nuvem Ltda',
        cnpj: '44.192.019/0001-08',
        segment: 'Tecnologia / Software',
        fitScore: 92,
        estimatedVolume: 'R$ 95.000 / mês',
        region: 'Florianópolis - SC',
        status: 'NOVO',
        contactPerson: 'Larissa Becker',
        contactEmail: 'larissa@nextgencloud.com.br',
        contactPhone: '(48) 99812-4433',
        notes: ['Empresa de SaaS com necessidade de conciliação de pagamentos recorrentes.'],
        lastInteraction: new Date().toLocaleString('pt-BR'),
      },
    ];

    const updated = [...newSamples, ...leads];
    this.safeSetItem(this.getKey('leads', 'CORPORATE'), JSON.stringify(updated));
    return updated;
  }

  // ================= DATA EXPORT (REAL CSV / JSON DOWNLOADS) =================
  public static exportAllData(scope: ScopeType, format: 'json' | 'csv' | 'html'): void {
    const env = normalizeWorkspaceEnv(scope);
    const clients = this.getClients(scope);
    const documents = this.getDocuments(scope);
    const metas = this.getMetas(scope);
    const ads = this.getAds(scope);
    const leads = env === 'empresa' ? this.getLeads() : [];
    const profile = this.getProfile(scope);

    const exportPayload = {
      platform: 'opensketch (ESCORP IDS)',
      environment: env,
      profile,
      timestamp: new Date().toISOString(),
      summary: {
        totalClients: clients.length,
        totalDocuments: documents.length,
        totalAds: ads.length,
        metaTotal: metas.metaTotal,
        realizadoTotal: metas.realizadoTotal,
      },
      clients,
      documents,
      metas,
      ads,
      leads,
    };

    if (format === 'json') {
      const jsonStr = JSON.stringify(exportPayload, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      this.triggerDownload(blob, `opensketch-${env}-export-${Date.now()}.json`);
    } else {
      // CSV format of clients and archives (protegido contra CSV Formula Injection / RFC 4180)
      let csvContent = 'tipo,id,nome_documento,cnpj_tax_id,valor,status,data\n';
      clients.forEach((c) => {
        csvContent += [
          'CLIENTE',
          this.escapeCsvCell(c.id),
          this.escapeCsvCell(c.name),
          this.escapeCsvCell(c.documentTaxId),
          this.escapeCsvCell(c.totalInvoiced),
          this.escapeCsvCell(c.status),
          this.escapeCsvCell(c.lastInvoiceDate),
        ].join(',') + '\n';
      });
      documents.forEach((d) => {
        csvContent += [
          'ARQUIVO',
          this.escapeCsvCell(d.id),
          this.escapeCsvCell(d.fileName),
          this.escapeCsvCell(d.category),
          this.escapeCsvCell(d.mimeType),
          this.escapeCsvCell(d.fileSizeBytes),
          this.escapeCsvCell(d.uploadedAt),
        ].join(',') + '\n';
      });

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      this.triggerDownload(blob, `opensketch-${env}-relatorio-${Date.now()}.csv`);
    }
  }

  private static triggerDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}
