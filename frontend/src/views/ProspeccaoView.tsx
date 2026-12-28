import React, { useState, useEffect, useRef } from 'react';
import { AppStorage, B2BLead } from '../services/app-storage';
import { AiConversationalService } from '../services/ai-conversational-service';
import { PlacesProspectingService, PlaceOpportunity } from '../services/places-prospecting-service';
import { getMunicipalitiesByState, filterMunicipalities } from '../services/ibge-municipios-service';
import { InteractiveFlatWorldMap } from '../components/InteractiveFlatWorldMap';
import { fetchWithAuthRetry, getFirebaseAuthClient } from '../services/firebase-client';
import { getApiBaseUrl } from '../services/user-plan-service';
import {
  PROSPECCAO_FILTER_PROFESSIONS,
  resolveProfessionConfig,
  TargetAudienceSuggestion,
} from '../config/professionsConfig';
import { useToast } from '../hooks/useToast';
import { logClientWarning } from '../utils/safe-log';

function toSafeExternalHttpUrl(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const hasExplicitScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed);
  const candidate = hasExplicitScheme ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

const PROFESSIONS_LIST = PROSPECCAO_FILTER_PROFESSIONS;

const STATES_LIST = [
  { uf: 'TODOS', name: 'Todos os Estados (Brasil)' },
  { uf: 'AC', name: 'Acre' },
  { uf: 'AL', name: 'Alagoas' },
  { uf: 'AP', name: 'Amapá' },
  { uf: 'AM', name: 'Amazonas' },
  { uf: 'BA', name: 'Bahia' },
  { uf: 'CE', name: 'Ceará' },
  { uf: 'DF', name: 'Distrito Federal' },
  { uf: 'ES', name: 'Espírito Santo' },
  { uf: 'GO', name: 'Goiás' },
  { uf: 'MA', name: 'Maranhão' },
  { uf: 'MT', name: 'Mato Grosso' },
  { uf: 'MS', name: 'Mato Grosso do Sul' },
  { uf: 'MG', name: 'Minas Gerais' },
  { uf: 'PA', name: 'Pará' },
  { uf: 'PB', name: 'Paraíba' },
  { uf: 'PR', name: 'Paraná' },
  { uf: 'PE', name: 'Pernambuco' },
  { uf: 'PI', name: 'Piauí' },
  { uf: 'RJ', name: 'Rio de Janeiro' },
  { uf: 'RN', name: 'Rio Grande do Norte' },
  { uf: 'RS', name: 'Rio Grande do Sul' },
  { uf: 'RO', name: 'Rondônia' },
  { uf: 'RR', name: 'Roraima' },
  { uf: 'SC', name: 'Santa Catarina' },
  { uf: 'SP', name: 'São Paulo' },
  { uf: 'SE', name: 'Sergipe' },
  { uf: 'TO', name: 'Tocantins' },
];

type TargetAudiencePill = TargetAudienceSuggestion;

function getIdealTargetAudienceForProfile(profession: string, specialty: string): TargetAudiencePill[] {
  return resolveProfessionConfig(profession, specialty).idealTargetAudiences;
}

export const ProspeccaoView: React.FC = () => {
  const [profileTick, setProfileTick] = useState(0);
  void profileTick;
  const activeProfile = (() => {
    try {
      const rawCtx = localStorage.getItem('opensketch_active_context');
      const parsedCtx = rawCtx ? JSON.parse(rawCtx) : null;
      const ctxType: 'PERSONAL' | 'CORPORATE' = parsedCtx?.type === 'CORPORATE' ? 'CORPORATE' : 'PERSONAL';
      return AppStorage.getProfile(ctxType);
    } catch {
      return AppStorage.getProfile('PERSONAL');
    }
  })();
  const userProfession = (activeProfile.profession || '').trim();
  const userSpecialty = (activeProfile.segment || '').trim();
  const idealTargetPills = getIdealTargetAudienceForProfile(userProfession, userSpecialty);
  // 1. Filtros de Busca Geográfica e Profissional
  const [selectedProfession, setSelectedProfession] = useState<string>('Todas as Profissões');
  const [isProfDropdownOpen, setIsProfDropdownOpen] = useState(false);

  const [selectedState, setSelectedState] = useState<string>('TODOS');
  const [isStateDropdownOpen, setIsStateDropdownOpen] = useState(false);
  const [cityOrSearchInput, setCityOrSearchInput] = useState<string>('');
  const [radiusKm, setRadiusKm] = useState<number>(25);
  const [stateMunicipalities, setStateMunicipalities] = useState<string[]>([]);
  const [isCityDropdownOpen, setIsCityDropdownOpen] = useState(false);
  const [isSearchingB2B, setIsSearchingB2B] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchSource, setSearchSource] = useState<string | null>(null);

  // 2. Resultados da Busca (Mapa + Base Dinâmica)
  const [opportunities, setOpportunities] = useState<PlaceOpportunity[]>([]);
  const [searchedLeads, setSearchedLeads] = useState<B2BLead[]>([]);
  const [selectedOpp, setSelectedOpp] = useState<PlaceOpportunity | null>(null);

  // 3. Base Persistida de Leads da Empresa
  const [savedLeads, setSavedLeads] = useState<B2BLead[]>([]);
  const { toastMessage: feedbackToast, showToast } = useToast(3500);

  // 4. Barra de Chat de IA de Frases de Prospecção
  const [aiPrompt, setAiPrompt] = useState<string>('');
  const [isGeneratingPhrases, setIsGeneratingPhrases] = useState(false);
  const [phrasesLoadingLabel, setPhrasesLoadingLabel] = useState('Gerando abordagens...');
  const [phrasesNotice, setPhrasesNotice] = useState<string | null>(null);
  const [phrasesMode, setPhrasesMode] = useState<'local' | 'ai'>('local');
  const [generatedPhrases, setGeneratedPhrases] = useState<
    Array<{ id: string; title: string; channel: string; text: string }>
  >([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeNicheLabel =
    selectedProfession && selectedProfession !== 'Todas as Profissões'
      ? selectedProfession
      : userSpecialty || userProfession || 'seu segmento';

  const buildLocalProspectingTemplates = (niche: string, city: string, uf: string) => {
    const cleanNiche = niche.trim() || 'seu segmento';
    const cleanCity = city.trim();
    const locationSuffix =
      cleanCity && uf !== 'TODOS'
        ? ` em ${cleanCity} (${uf})`
        : cleanCity
        ? ` em ${cleanCity}`
        : uf !== 'TODOS'
        ? ` em ${uf}`
        : '';

    return [
      {
        id: `local-wpp-1-${cleanNiche}-${cleanCity}-${uf}`,
        channel: 'WhatsApp',
        title: 'Abertura Direta para Decisor',
        text: `Olá! Vi a atuação de vocês em ${cleanNiche}${locationSuffix} e identifiquei uma oportunidade prática para destravar novos clientes sem aumentar a complexidade da operação. Com quem eu falo aí para enviar um resumo objetivo de 2 linhas?`,
      },
      {
        id: `local-wpp-2-${cleanNiche}-${cleanCity}-${uf}`,
        channel: 'WhatsApp',
        title: 'Diagnóstico Rápido de Valor',
        text: `Tudo bem? Acompanho empresas de ${cleanNiche}${locationSuffix} e tenho ajudado gestores a ganhar previsibilidade comercial e melhorar a margem. Posso te mandar uma visão rápida de como aplicar isso no dia a dia de vocês?`,
      },
      {
        id: `local-email-3-${cleanNiche}-${cleanCity}-${uf}`,
        channel: 'E-mail / LinkedIn',
        title: 'Abordagem Consultiva Curta',
        text: `Olá! Trabalho com estratégias comerciais voltadas para ${cleanNiche}${locationSuffix} com foco em conversão e fechamento. Faz sentido trocarmos uma ideia rápida de 10 minutos esta semana para avaliar oportunidades na região?`,
      },
    ];
  };

  const profDropdownRef = useRef<HTMLDivElement>(null);
  const stateDropdownRef = useRef<HTMLDivElement>(null);
  const cityDropdownRef = useRef<HTMLDivElement>(null);



  // Carrega base salva ao iniciar e sincroniza em tempo real com a profissão ativa
  useEffect(() => {
    const syncProfessionFilter = () => {
      setSavedLeads(AppStorage.getLeads());
      let activeCtxType: 'PERSONAL' | 'CORPORATE' = 'CORPORATE';
      try {
        const rawCtx = localStorage.getItem('opensketch_active_context');
        const parsedCtx = rawCtx ? JSON.parse(rawCtx) : null;
        if (parsedCtx?.type === 'PERSONAL') activeCtxType = 'PERSONAL';
      } catch {
        activeCtxType = 'CORPORATE';
      }
      const activeEnvProfile = AppStorage.getProfile(activeCtxType);
      if (activeEnvProfile && activeEnvProfile.profession) {
        const resolved = resolveProfessionConfig(
          activeEnvProfile.profession,
          activeEnvProfile.segment,
          activeEnvProfile.clientRegistrationModeOverride
        );
        const match = PROFESSIONS_LIST.find(
          (p) =>
            p.toLowerCase() === resolved.professionTitle.toLowerCase() ||
            p.toLowerCase() === resolved.prospeccaoCategory.toLowerCase() ||
            p.toLowerCase().includes(activeEnvProfile.profession.toLowerCase())
        );
        if (match) {
          setSelectedProfession(match);
        } else {
          setSelectedProfession(resolved.professionTitle || activeEnvProfile.profession);
        }
      }
    };

    syncProfessionFilter();
    const onProfileChange = () => {
      setProfileTick((t) => t + 1);
      syncProfessionFilter();
    };
    window.addEventListener('opensketch:profile-updated', onProfileChange);
    window.addEventListener('opensketch:cloud-synced', onProfileChange);
    return () => {
      window.removeEventListener('opensketch:profile-updated', onProfileChange);
      window.removeEventListener('opensketch:cloud-synced', onProfileChange);
    };
  }, []);

  // Carrega todos os municípios oficiais do estado selecionado (IBGE + cache + fallback offline)
  useEffect(() => {
    let cancelled = false;
    if (selectedState === 'TODOS') {
      setStateMunicipalities([]);
      return;
    }
    getMunicipalitiesByState(selectedState).then((list) => {
      if (!cancelled) {
        setStateMunicipalities(list);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedState]);

  // Cache em memória/localStorage por profissao_uf_cidade (0ms em consultas repetidas)
  const b2bMemCacheRef = useRef<Map<string, { ts: number; opps: PlaceOpportunity[]; leads: B2BLead[]; source?: string | null }>>(new Map());

  // Executa busca ativa no backend protegido (/api/ai/prospection) e atualiza mapa + tabela (sem disparar IA automaticamente)
  const handleExecuteSearch = async (overrideCity?: string, overrideState?: string, overrideRadiusKm?: number) => {
    const targetCity = (overrideCity !== undefined ? overrideCity : cityOrSearchInput).trim();
    const targetState = overrideState !== undefined ? overrideState : selectedState;
    const targetRadiusKm = overrideRadiusKm !== undefined ? overrideRadiusKm : radiusKm;
    const activeUid = getFirebaseAuthClient()?.currentUser?.uid || activeProfile.ownerUid || 'anon';
    const cacheKey = `opensketch_b2b_${activeUid}_${selectedProfession.toLowerCase()}_${targetState.toLowerCase()}_${targetCity.toLowerCase()}_${targetRadiusKm}km`;

    setIsCityDropdownOpen(false);
    setSearchError(null);
    setSearchSource(null);

    // 1. Retorno instantâneo (0ms) se já estiver em cache recente (10 min) — isolado por uid e raio
    const memHit = b2bMemCacheRef.current.get(cacheKey);
    if (memHit && Date.now() - memHit.ts < 10 * 60 * 1000) {
      setOpportunities(memHit.opps);
      setSearchedLeads(memHit.leads);
      setSearchSource(memHit.source ?? null);
      return;
    }
    try {
      const rawCached = localStorage.getItem(cacheKey);
      if (rawCached) {
        const parsed = JSON.parse(rawCached);
        if (parsed && Array.isArray(parsed.opps) && parsed.opps.length > 0 && Date.now() - Number(parsed.ts || 0) < 10 * 60 * 1000) {
          b2bMemCacheRef.current.set(cacheKey, parsed);
          setOpportunities(parsed.opps);
          setSearchedLeads(parsed.leads || []);
          setSearchSource(typeof parsed.source === 'string' ? parsed.source : null);
          return;
        }
      }
    } catch (err: unknown) {
      logClientWarning('ProspeccaoView.cacheRead', err);
    }

    setIsSearchingB2B(true);
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 45000);
    let backendFailureReason: string | null = null;

    try {
      try {
        const apiBase = getApiBaseUrl();
        const res = await fetchWithAuthRetry(`${apiBase}/api/ai/prospection`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Workspace-Context': 'corporate',
          },
          signal: controller.signal,
          body: JSON.stringify({
            profession: selectedProfession,
            state: targetState,
            city: targetCity,
            radiusKm: targetRadiusKm,
          }),
        });
        clearTimeout(abortTimer);

        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = await res.json();
          if (Array.isArray(data?.opportunities) && data.opportunities.length > 0) {
            const opps: PlaceOpportunity[] = (data.opportunities as Array<Partial<PlaceOpportunity> & { category?: string; address?: string; phone?: string; latitude?: number; longitude?: number }>).map((raw, idx) => {
              const lat = typeof raw.coordinates?.lat === 'number' ? raw.coordinates.lat : (typeof raw.latitude === 'number' ? raw.latitude : -14.235);
              const lng = typeof raw.coordinates?.lng === 'number' ? raw.coordinates.lng : (typeof raw.longitude === 'number' ? raw.longitude : -51.925);
              return {
                id: raw.id || `opp-${idx}`,
                name: raw.name || 'Empresa mapeada',
                cnpj: raw.cnpj || 'Não informado',
                profession: raw.profession || selectedProfession,
                area: raw.area || raw.category || 'Geral',
                state: raw.state || targetState,
                city: raw.city || targetCity || 'Brasil',
                formattedAddress: raw.formattedAddress || raw.address || `${raw.city || targetCity} - ${raw.state || targetState}`,
                coordinates: {
                  lat,
                  lng,
                  x: Number(((lng + 180) * (100 / 360)).toFixed(2)),
                  y: Number(((90 - lat) * (100 / 180)).toFixed(2)),
                },
                rating: typeof raw.rating === 'number' ? raw.rating : 4.8,
                userRatingsTotal: typeof raw.userRatingsTotal === 'number' ? raw.userRatingsTotal : 30,
                phoneNumber: raw.phoneNumber || raw.phone || 'Sem telefone público',
                website: raw.website || '',
                email: raw.email || '',
                fitScore: typeof raw.fitScore === 'number' ? raw.fitScore : 92,
                estimatedVolume: raw.estimatedVolume || 'Estimativa indisponível',
                notes: raw.notes || 'Oportunidade B2B mapeada.',
              };
            });
            const mappedLeads: B2BLead[] = opps.map((opp, idx) => ({
              id: opp.id,
              companyName: opp.name,
              cnpj: opp.cnpj,
              segment: opp.profession,
              fitScore: opp.fitScore,
              estimatedVolume: opp.estimatedVolume,
              region: `${opp.city} - ${opp.state}`,
              status: 'NOVO',
              contactPerson: data.opportunities[idx]?.contactPerson || 'Responsável Comercial',
              contactPhone: opp.phoneNumber,
              contactEmail: opp.email,
              notes: [opp.notes],
              lastInteraction: new Date().toLocaleDateString('pt-BR'),
            }));
            const resolvedSource = typeof data?.source === 'string' ? data.source : null;
            setOpportunities(opps);
            setSearchedLeads(mappedLeads);
            setSearchSource(resolvedSource);
            const cachePayload = { ts: Date.now(), opps, leads: mappedLeads, source: resolvedSource };
            b2bMemCacheRef.current.set(cacheKey, cachePayload);
            try {
              localStorage.setItem(cacheKey, JSON.stringify(cachePayload));
            } catch (err: unknown) {
              logClientWarning('ProspeccaoView.action', err);
            }
            return;
          }
          if (data?.providerError) {
            backendFailureReason = `Serviço de busca temporariamente instável (${data.providerError}).`;
          }
        } else {
          const errPayload = (await res.json().catch(() => ({}))) as { message?: string };
          backendFailureReason =
            errPayload.message ||
            (res.status === 429
              ? 'Muitas buscas em sequência (HTTP 429). Aguarde um instante.'
              : res.status === 401 || res.status === 403
              ? `Acesso não autorizado à busca B2B (HTTP ${res.status}).`
              : `Servidor de prospecção indisponível (HTTP ${res.status}).`);
        }
      } catch (err: unknown) {
        clearTimeout(abortTimer);
        if (err instanceof Error && err.name === 'AbortError') {
          backendFailureReason = 'A busca excedeu o tempo limite do servidor (45s).';
        } else {
          backendFailureReason = 'Falha de conexão com o servidor de prospecção.';
        }
        logClientWarning('ProspeccaoView.backendProspectionFallback', err);
      }

      // Fallback direto client-side via OpenStreetMap Overpass usando o mesmo raio
      const fallbackResults = await PlacesProspectingService.searchPlaces({
        profession: selectedProfession,
        state: targetState,
        city: targetCity,
        query: targetCity,
        radiusKm: targetRadiusKm,
        skipBackend: true,
      });
      setOpportunities(fallbackResults);
      if (fallbackResults.length > 0 && (targetCity || targetState !== 'TODOS')) {
        const mappedFallback: B2BLead[] = fallbackResults.map((opp) => ({
          id: opp.id,
          companyName: opp.name,
          cnpj: opp.cnpj || 'Não informado',
          segment: opp.profession,
          fitScore: opp.fitScore,
          estimatedVolume: opp.estimatedVolume || 'Estimativa indisponível',
          region: `${opp.city} - ${opp.state}`,
          status: 'NOVO',
          contactPerson: 'Responsável Comercial',
          contactPhone: opp.phoneNumber,
          contactEmail: opp.email,
          notes: [opp.notes],
          lastInteraction: new Date().toLocaleDateString('pt-BR'),
        }));
        setSearchedLeads(mappedFallback);
        setSearchError(null);
      } else {
        setSearchedLeads([]);
        if (backendFailureReason) {
          setSearchError(
            `${backendFailureReason} Tente aumentar o raio (${targetRadiusKm} km → 50/100 km) ou explore diretamente no Google Maps.`
          );
        }
      }
    } finally {
      setIsSearchingB2B(false);
    }
  };

  // Preenche automaticamente 3 modelos locais prontos (0 gasto de cota de IA) ao trocar profissão, UF ou cidade
  useEffect(() => {
    setGeneratedPhrases(buildLocalProspectingTemplates(activeNicheLabel, cityOrSearchInput, selectedState));
    setPhrasesMode('local');
    setPhrasesNotice(null);
  }, [activeNicheLabel, cityOrSearchInput, selectedState]);

  // Atualiza mapa automaticamente quando mudar estado ou limpar busca
  useEffect(() => {
    if (selectedState === 'TODOS' && !cityOrSearchInput.trim()) {
      setSearchedLeads([]);
      setOpportunities([]);
    } else if (selectedState !== 'TODOS' && !cityOrSearchInput.trim()) {
      handleExecuteSearch('', selectedState);
    }
  }, [selectedProfession, selectedState]);

  // Fecha dropdowns ao clicar fora
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (profDropdownRef.current && !profDropdownRef.current.contains(e.target as Node)) {
        setIsProfDropdownOpen(false);
      }
      if (stateDropdownRef.current && !stateDropdownRef.current.contains(e.target as Node)) {
        setIsStateDropdownOpen(false);
      }
      if (cityDropdownRef.current && !cityDropdownRef.current.contains(e.target as Node)) {
        setIsCityDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Salvar oportunidade na base da empresa
  const handleSaveOpportunity = (opp: PlaceOpportunity) => {
    const newLead: B2BLead = {
      id: opp.id,
      companyName: opp.name,
      cnpj: opp.cnpj,
      segment: opp.profession,
      fitScore: opp.fitScore,
      estimatedVolume: opp.estimatedVolume,
      region: `${opp.city} - ${opp.state}`,
      status: 'NOVO',
      contactPerson: 'Responsável Comercial',
      contactPhone: opp.phoneNumber,
      contactEmail: opp.email,
      notes: [opp.notes, `Mapeado via busca geográfica em ${opp.city} - ${opp.state}.`],
      lastInteraction: new Date().toLocaleDateString('pt-BR'),
    };

    const updated = AppStorage.saveLead(newLead);
    setSavedLeads(updated);
    showToast(`✓ "${opp.name}" salva na base da sua empresa!`);
  };

  // Converter lead em cliente oficial (garante persistência prévia se vier de busca dinâmica)
  const handleConvertLead = (leadOrId: string | B2BLead) => {
    try {
      const leadId = typeof leadOrId === 'string' ? leadOrId : leadOrId.id;
      const existing = AppStorage.getLeads();
      if (!existing.some((l) => l.id === leadId)) {
        if (typeof leadOrId !== 'string') {
          AppStorage.saveLead(leadOrId);
        } else {
          const opp = opportunities.find((o) => o.id === leadId);
          if (opp) {
            AppStorage.saveLead({
              id: opp.id,
              companyName: opp.name,
              cnpj: opp.cnpj,
              segment: opp.profession,
              fitScore: opp.fitScore,
              estimatedVolume: opp.estimatedVolume,
              region: `${opp.city} - ${opp.state}`,
              status: 'NOVO',
              contactPerson: 'Responsável Comercial',
              contactPhone: opp.phoneNumber,
              contactEmail: opp.email,
              notes: [opp.notes],
              lastInteraction: new Date().toLocaleDateString('pt-BR'),
            });
          }
        }
      }
      const result = AppStorage.convertLeadToClient(leadId);
      setSavedLeads([...result.leads]);
      showToast(`🎉 Parabéns! "${result.newClient.name}" agora é um Cliente na Carteira!`);
      setSelectedOpp(null);
    } catch (err: unknown) {
      const msg = err instanceof Error && err.message ? err.message : 'Erro ao converter lead.';
      showToast(msg, 4500);
    }
  };

  const hasActiveSearch = Boolean(cityOrSearchInput.trim() || selectedState !== 'TODOS');

  const displayedLeads: B2BLead[] = !hasActiveSearch
    ? []
    : searchedLeads.length > 0
    ? searchedLeads.map((lead) => {
        const savedMatch = savedLeads.find((s) => s.id === lead.id);
        return savedMatch || lead;
      })
    : opportunities.map((opp) => {
        const savedMatch = savedLeads.find((s) => s.id === opp.id);
        if (savedMatch) return savedMatch;
        return {
          id: opp.id,
          companyName: opp.name,
          cnpj: opp.cnpj,
          segment: opp.profession,
          fitScore: opp.fitScore,
          estimatedVolume: opp.estimatedVolume,
          region: `${opp.city} - ${opp.state}`,
          status: 'NOVO',
          contactPerson: 'Responsável Comercial',
          contactPhone: opp.phoneNumber,
          contactEmail: opp.email,
          notes: [opp.notes],
          lastInteraction: new Date().toLocaleDateString('pt-BR'),
        };
      });

  // Gerar frases de prospecção com IA (acionado exclusivamente sob demanda pelo usuário)
  const handleGeneratePhrases = async (
    customText?: string,
    explicitCompany?: string,
    overrideCity?: string,
    overrideState?: string
  ) => {
    setIsGeneratingPhrases(true);
    setPhrasesLoadingLabel('Gerando abordagens...');
    setPhrasesNotice(null);
    const textToUse = customText !== undefined ? customText : aiPrompt;
    const isCustomTextNotEmpty = textToUse.trim().length > 0;

    // Se o usuário digitou um prompt na barra de comando, respeita fielmente o pedido dele
    // Apenas força o lead específico se o clique veio do botão dedicado ou se o prompt estiver vazio
    const companyToTarget = explicitCompany || (!isCustomTextNotEmpty && selectedOpp ? selectedOpp.name : undefined);

    const slowTimer = setTimeout(() => {
      setPhrasesLoadingLabel('Aguardando resposta da IA (pode levar alguns segundos)...');
    }, 10000);

    try {
      const resolvedUserProf = resolveProfessionConfig(
        userProfession,
        userSpecialty,
        activeProfile.clientRegistrationModeOverride
      );
      const phrases = await AiConversationalService.generateProspectingPhrases({
        profession:
          selectedProfession === 'Todas as Profissões'
            ? userSpecialty || userProfession || 'Todas as Profissões'
            : selectedProfession,
        area:
          selectedProfession === 'Todas as Profissões'
            ? userSpecialty || userProfession || 'Geral'
            : selectedProfession,
        state: overrideState !== undefined ? overrideState : selectedState,
        city: overrideCity !== undefined ? overrideCity : cityOrSearchInput || (companyToTarget && selectedOpp ? selectedOpp.city : ''),
        customPrompt: isCustomTextNotEmpty ? textToUse.trim() : undefined,
        targetCompany: companyToTarget,
        userProfession: resolvedUserProf.professionTitle,
        userSegment: resolvedUserProf.areaTitle,
        clientRegistrationMode: resolvedUserProf.clientRegistrationMode,
        aiProfile: resolvedUserProf.aiProfile,
        onNotice: (notice) => setPhrasesNotice(notice),
      });
      setGeneratedPhrases(phrases);
      setPhrasesMode('ai');
      AppStorage.recordProgressEvent(AppStorage.getActiveScopeFromStorage(), {
        module: 'prospeccao',
        actionType: 'generate_phrases',
        contextTag: 'prospectar',
        summary: 'Abordagens comerciais geradas na Prospecção',
      });
    } catch (err) {
      if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) {
        console.error('Erro ao gerar frases:', err);
      }
    } finally {
      clearTimeout(slowTimer);
      setIsGeneratingPhrases(false);
      setPhrasesLoadingLabel('Gerando abordagens...');
    }
  };

  // Converte profissão/subnicho em termo curto e limpo para o Google Maps abrir LISTA de empresas
  const getCleanSearchTerm = (profession: string, subniche?: string): string => {
    const cleanRaw = (raw: string): string => {
      const noEmoji = raw
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
        .trim();
      const firstPart = noEmoji
        .split(/[,&/|]/)[0]
        ?.replace(/\s+/g, ' ')
        .trim();
      return firstPart || '';
    };

    const trimmedSub = (subniche || '').trim();
    if (trimmedSub) {
      const cleanedSub = cleanRaw(trimmedSub);
      if (cleanedSub) return cleanedSub;
    }

    const norm = (profession || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

    if (!norm || norm.includes('todas as profiss')) return 'empresas';
    if (norm.includes('varejo') || norm.includes('mercadinho')) return 'mercadinho';
    if (norm.includes('saude') || norm.includes('clinica')) return 'clinica';
    if (norm.includes('consultoria') || norm.includes('gestao')) return 'consultoria empresarial';
    if (norm.includes('recursos humanos') || norm.includes('departamento pessoal') || /\bdp\b/.test(norm)) return 'recursos humanos';
    if (norm.includes('tecnologia') || norm.includes('software')) return 'empresa de tecnologia';
    if (norm.includes('alimentacao') || norm.includes('gastronomia')) return 'restaurante';
    if (norm.includes('estetica') || norm.includes('beleza')) return 'salao de beleza';
    if (norm.includes('advocacia') || norm.includes('juridic') || norm.includes('direito')) return 'advogado';
    if (norm.includes('contabil') || norm.includes('finan')) return 'contabilidade';
    if (norm.includes('arquitetura') || norm.includes('engenharia')) return 'arquitetura';

    return cleanRaw(profession) || 'empresas';
  };

  // URLs gratuitas (Google Maps + Google Search) sempre sincronizadas com o filtro ativo
  const { googleMapsExploreUrl, googleListSearchUrl } = (() => {
    const useProfileSubniche =
      selectedProfession === 'Todas as Profissões' ||
      (userProfession && selectedProfession.toLowerCase() === userProfession.toLowerCase());
    const cleanTerm = getCleanSearchTerm(
      selectedProfession,
      useProfileSubniche ? userSpecialty : undefined
    );
    const cityClean = cityOrSearchInput.trim();
    const stateEntry = STATES_LIST.find((s) => s.uf === selectedState);
    const fullStateName = selectedState !== 'TODOS' ? (stateEntry?.name || selectedState) : '';
    const unifiedQuery = fullStateName
      ? cityClean
        ? `${cleanTerm} em ${cityClean}, ${fullStateName}`
        : `${cleanTerm} em ${fullStateName}`
      : cityClean
      ? `${cleanTerm} em ${cityClean}, Brasil`
      : `${cleanTerm} no Brasil`;

    return {
      googleMapsExploreUrl: toSafeExternalHttpUrl(
        `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(unifiedQuery)}`
      ),
      googleListSearchUrl: toSafeExternalHttpUrl(
        `https://www.google.com/search?q=${encodeURIComponent(unifiedQuery)}`
      ),
    };
  })();

  // URL precisa no Google Maps para cada empresa/lead da tabela (nome + nicho limpo + endereço útil + cidade, Estado por extenso)
  const buildLeadGoogleMapsUrl = (lead: B2BLead): string | null => {
    const matchedOpp = opportunities.find((o) => o.id === lead.id);
    const companyName = String(lead.companyName || '').trim();
    if (!companyName) return null;

    const useProfileSubniche =
      selectedProfession === 'Todas as Profissões' ||
      (userProfession && selectedProfession.toLowerCase() === userProfession.toLowerCase());
    let cleanTerm = getCleanSearchTerm(
      selectedProfession,
      useProfileSubniche ? userSpecialty : undefined
    );
    if (cleanTerm === 'empresas' && (matchedOpp?.profession || lead.segment)) {
      cleanTerm = getCleanSearchTerm(matchedOpp?.profession || lead.segment || '');
    }

    const normName = companyName
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const normTerm = cleanTerm
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const termRoot = normTerm.split(/\s+/)[0]?.slice(0, 6) || '';
    const nameAlreadyHasTerm =
      !normTerm ||
      normTerm === 'empresas' ||
      normName.includes(normTerm) ||
      (termRoot.length >= 5 && normName.includes(termRoot));

    // Resolve cidade e nome completo do estado
    const regionParts = String(lead.region || '')
      .split(/\s*-\s*/)
      .map((p) => p.trim())
      .filter(Boolean);
    const city = (matchedOpp?.city || regionParts[0] || cityOrSearchInput || '').trim();
    const rawUf = (matchedOpp?.state || regionParts[1] || (selectedState !== 'TODOS' ? selectedState : '')).trim().toUpperCase();
    const stateEntry = STATES_LIST.find((s) => s.uf === rawUf);
    const fullStateName = rawUf && rawUf !== 'TODOS' ? (stateEntry?.name || rawUf) : '';

    // Extrai endereço útil (rua/bairro) sem duplicar cidade - UF
    let usefulAddress = '';
    const rawAddr = String(matchedOpp?.formattedAddress || '').trim();
    if (rawAddr) {
      const addrPieces = rawAddr
        .split('•')
        .map((p) => p.trim())
        .filter((p) => {
          if (!p) return false;
          const pNorm = p.toLowerCase();
          if (city && rawUf && pNorm === `${city.toLowerCase()} - ${rawUf.toLowerCase()}`) return false;
          if (city && pNorm === city.toLowerCase()) return false;
          return true;
        });
      const joinedAddr = addrPieces.join(', ').trim();
      if (joinedAddr.length >= 4) {
        usefulAddress = joinedAddr;
      }
    }

    const locationLabel =
      city && fullStateName
        ? `${city}, ${fullStateName}`
        : fullStateName
        ? fullStateName
        : city
        ? `${city}, Brasil`
        : 'Brasil';

    const queryParts = [
      companyName,
      nameAlreadyHasTerm ? '' : cleanTerm,
      usefulAddress,
      locationLabel,
    ].filter(Boolean);

    return toSafeExternalHttpUrl(
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(queryParts.join(' '))}`
    );
  };

  // Copiar frase para o clipboard
  const handleCopyPhrase = async (id: string, text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedId(id);
      showToast('✓ Frase copiada para a área de transferência!');
      setTimeout(() => setCopiedId(null), 2500);
    } catch {
      showToast('Não foi possível copiar automaticamente. Selecione o texto manualmente.');
    }
  };

  return (
    <div
      className="responsive-view-container"
      style={{
        flex: 1,
        overflowY: 'auto',
        boxSizing: 'border-box',
        backgroundColor: '#121417',
        color: '#D9DEE4',
      }}
    >
      {/* Toast de Notificação */}
      {feedbackToast && (
        <div
          role="status"
          aria-live="polite"
          className="responsive-toast"
          style={{
            position: 'fixed',
            bottom: '24px',
            right: '24px',
            backgroundColor: '#1C1E22',
            border: '1px solid #10B981',
            boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
            color: '#FFFFFF',
            padding: '12px 20px',
            borderRadius: '10px',
            fontSize: '14px',
            fontWeight: 600,
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span>⚡</span>
          <span>{feedbackToast}</span>
        </div>
      )}

      {/* Header do Módulo */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '16px',
          marginBottom: '28px',
          borderBottom: '1px solid #272C34',
          paddingBottom: '20px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '6px' }}>
            <h1 style={{ margin: 0, fontSize: '26px', fontWeight: 600, color: '#D9DEE4' }}>
              Prospecção & Mercado B2B
            </h1>
            <span
              style={{
                fontSize: '11px',
                fontWeight: 700,
                padding: '3px 10px',
                borderRadius: '6px',
                backgroundColor: 'rgba(61, 90, 115, 0.3)',
                color: '#93C5FD',
                border: '1px solid #3D5A73',
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
              }}
            >
              Minha Empresa
            </span>
          </div>
          <p style={{ margin: 0, fontSize: '15px', color: '#8A96A3' }}>
            Encontre novas oportunidades por profissão e localidade, explore o mapa interativo e gere frases de abordagem com IA.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <span style={{ fontSize: '14px', color: '#8A96A3' }}>
            Oportunidades Salvas: <strong style={{ color: '#FFFFFF' }}>{savedLeads.length}</strong>
          </span>
        </div>
      </div>

      {/* ================= 1. DUAS BARRAS DE BUSCA MINIMALISTAS (ESTILO GOOGLE PLACES) ================= */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))',
          gap: '20px',
          marginBottom: '28px',
        }}
      >
        {/* Barra 1: Segmentação Profissional */}
        <div ref={profDropdownRef} style={{ position: 'relative' }}>
          <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#8A96A3', marginBottom: '8px' }}>
            1. PÚBLICO-ALVO / PROFISSÃO
          </label>
          <button
            type="button"
            aria-expanded={isProfDropdownOpen}
            aria-haspopup="listbox"
            onClick={() => setIsProfDropdownOpen((prev) => !prev)}
            style={{
              width: '100%',
              padding: '14px 18px',
              backgroundColor: '#1C1E22',
              border: isProfDropdownOpen ? '2px solid #3D5A73' : '1px solid #2C4257',
              borderRadius: '12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              cursor: 'pointer',
              userSelect: 'none',
              transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
              <span style={{ fontSize: '18px', flexShrink: 0 }}>💼</span>
              <span style={{ fontSize: '15px', fontWeight: 600, color: '#FFFFFF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {selectedProfession}
              </span>
            </div>
            <span
              style={{
                fontSize: '11px',
                color: '#8A96A3',
                flexShrink: 0,
                transform: isProfDropdownOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 0.2s ease',
              }}
            >
              ▼
            </span>
          </button>

          {/* Dropdown Flutuante em Pílula */}
          {isProfDropdownOpen && (
            <div
              style={{
                position: 'absolute',
                top: 'calc(100% + 6px)',
                left: 0,
                right: 0,
                backgroundColor: '#1C1E22',
                border: '1px solid #3D5A73',
                borderRadius: '12px',
                boxShadow: '0 12px 32px rgba(0,0,0,0.7)',
                maxHeight: '260px',
                overflowY: 'auto',
                zIndex: 100,
                padding: '6px',
              }}
            >
              {(() => {
                const recommendedSet = new Set(idealTargetPills.map((p) => p.segmentCategory));
                const recommendedItems = idealTargetPills
                  .map((p) => p.segmentCategory)
                  .filter((cat, i, arr) => PROFESSIONS_LIST.includes(cat) && arr.indexOf(cat) === i);
                const otherItems = PROFESSIONS_LIST.filter(
                  (p) => p !== 'Todas as Profissões' && !recommendedSet.has(p)
                );

                const renderOption = (prof: string, isRecommended = false) => {
                  const isSelected = selectedProfession === prof;
                  return (
                    <div
                      key={`${isRecommended ? 'rec' : 'all'}-${prof}`}
                      onClick={() => {
                        setSelectedProfession(prof);
                        setIsProfDropdownOpen(false);
                      }}
                      style={{
                        padding: '10px 14px',
                        borderRadius: '8px',
                        margin: '2px 0',
                        cursor: 'pointer',
                        fontSize: '14px',
                        fontWeight: isSelected ? 600 : 500,
                        backgroundColor: isSelected ? 'rgba(61, 90, 115, 0.4)' : 'transparent',
                        color: isSelected ? '#FFFFFF' : '#D9DEE4',
                        border: isSelected ? '1px solid #3D5A73' : '1px solid transparent',
                        transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                      onMouseEnter={(e) => {
                        if (!isSelected) e.currentTarget.style.backgroundColor = '#272C34';
                      }}
                      onMouseLeave={(e) => {
                        if (!isSelected) e.currentTarget.style.backgroundColor = 'transparent';
                      }}
                    >
                      <span>{prof}</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {isRecommended && (
                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#93C5FD', backgroundColor: 'rgba(61, 90, 115, 0.28)', padding: '2px 6px', borderRadius: '999px' }}>
                            Ideal
                          </span>
                        )}
                        {isSelected && <span style={{ color: '#93C5FD' }}>✓</span>}
                      </span>
                    </div>
                  );
                };

                return (
                  <>
                    {renderOption('Todas as Profissões', false)}
                    {recommendedItems.length > 0 && (
                      <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#93C5FD', textTransform: 'uppercase', letterSpacing: '0.06em', padding: '8px 14px 4px' }}>
                        ✨ Recomendado para o seu perfil
                      </div>
                    )}
                    {recommendedItems.map((prof) => renderOption(prof, true))}
                    {otherItems.length > 0 && (
                      <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.06em', padding: '8px 14px 4px', borderTop: '1px solid #272C34', marginTop: '4px' }}>
                        Demais categorias
                      </div>
                    )}
                    {otherItems.map((prof) => renderOption(prof, false))}
                  </>
                );
              })()}
            </div>
          )}
        </div>

        {/* Barra 2: Segmentação Geográfica (Estado & Cidade / Busca Textual) */}
        <div className="prospeccao-geo-row">
          {/* Seletor Estado (UF) */}
          <div ref={stateDropdownRef} className="prospeccao-state-col" style={{ position: 'relative' }}>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#8A96A3', marginBottom: '8px' }}>
              2. ESTADO (UF)
            </label>
            <button
              type="button"
              aria-expanded={isStateDropdownOpen}
              aria-haspopup="listbox"
              onClick={() => setIsStateDropdownOpen((prev) => !prev)}
              style={{
                width: '100%',
                padding: '14px 18px',
                backgroundColor: '#1C1E22',
                border: isStateDropdownOpen ? '2px solid #3D5A73' : '1px solid #2C4257',
                borderRadius: '12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
                userSelect: 'none',
                transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>📍</span>
                <span style={{ fontSize: '15px', fontWeight: 600, color: '#FFFFFF' }}>
                  {selectedState}
                </span>
              </div>
              <span
                style={{
                  fontSize: '11px',
                  color: '#8A96A3',
                  transform: isStateDropdownOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 0.2s ease',
                }}
              >
                ▼
              </span>
            </button>

            {/* Dropdown Estados */}
            {isStateDropdownOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  right: 0,
                  backgroundColor: '#1C1E22',
                  border: '1px solid #3D5A73',
                  borderRadius: '12px',
                  boxShadow: '0 12px 32px rgba(0,0,0,0.7)',
                  maxHeight: '260px',
                  overflowY: 'auto',
                  zIndex: 100,
                  padding: '6px',
                }}
              >
                {STATES_LIST.map((st) => {
                  const isSelected = selectedState === st.uf;
                  return (
                    <div
                      key={st.uf}
                      onClick={() => {
                        setSelectedState(st.uf);
                        setIsStateDropdownOpen(false);
                      }}
                      style={{
                        padding: '10px 14px',
                        borderRadius: '8px',
                        margin: '2px 0',
                        cursor: 'pointer',
                        fontSize: '14px',
                        fontWeight: isSelected ? 600 : 500,
                        backgroundColor: isSelected ? 'rgba(61, 90, 115, 0.4)' : 'transparent',
                        color: isSelected ? '#FFFFFF' : '#D9DEE4',
                        border: isSelected ? '1px solid #3D5A73' : '1px solid transparent',
                        transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
                      }}
                      onMouseEnter={(e) => {
                        if (!isSelected) e.currentTarget.style.backgroundColor = '#272C34';
                      }}
                      onMouseLeave={(e) => {
                        if (!isSelected) e.currentTarget.style.backgroundColor = 'transparent';
                      }}
                    >
                      {st.uf} - {st.name}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Campo Cidade / Busca Inteligente com Autocompletar IBGE (Todos os Municípios) */}
          <div ref={cityDropdownRef} style={{ flex: 1, position: 'relative' }}>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#8A96A3', marginBottom: '8px' }}>
              3. CIDADE OU PESQUISA LOCAL
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <div
                style={{
                  flex: '1 1 200px',
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  backgroundColor: '#1C1E22',
                  border: '1px solid #2C4257',
                  borderRadius: '12px',
                  padding: '0 14px',
                  height: '50px',
                }}
              >
                <span style={{ color: '#8A96A3', marginRight: '10px', flexShrink: 0 }}>🔍</span>
                <input
                  type="text"
                  placeholder={(() => {
                    const ufExamples: Record<string, string> = {
                      SP: 'São Paulo, Campinas, Santos...',
                      RJ: 'Rio de Janeiro, Niterói, Petrópolis...',
                      MG: 'Belo Horizonte, Uberlândia, Juiz de Fora...',
                      PR: 'Curitiba, Londrina, Maringá...',
                      RS: 'Porto Alegre, Caxias do Sul, Pelotas...',
                      SC: 'Florianópolis, Joinville, Blumenau...',
                      BA: 'Salvador, Feira de Santana, Vitória da Conquista...',
                      PE: 'Recife, Olinda, Caruaru...',
                      CE: 'Fortaleza, Sobral, Juazeiro do Norte...',
                      AM: 'Manaus, Manicoré, Parintins...',
                      GO: 'Goiânia, Anápolis, Aparecida de Goiânia...',
                      DF: 'Brasília, Taguatinga, Águas Claras...',
                    };
                    if (selectedState !== 'TODOS') {
                      const ex = ufExamples[selectedState];
                      return ex
                        ? `Digite o município em ${selectedState} (ex: ${ex})`
                        : `Digite o município em ${selectedState}...`;
                    }
                    return 'Ex: São Paulo, Belo Horizonte, Curitiba, Manaus...';
                  })()}
                  value={cityOrSearchInput}
                  onFocus={() => setIsCityDropdownOpen(true)}
                  onChange={(e) => {
                    setCityOrSearchInput(e.target.value);
                    setIsCityDropdownOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleExecuteSearch();
                    }
                  }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    backgroundColor: 'transparent',
                    border: 'none',
                    color: '#FFFFFF',
                    fontSize: '14px',
                    outline: 'none',
                  }}
                />
                {cityOrSearchInput && (
                  <button
                    type="button"
                    aria-label="Limpar cidade"
                    onClick={() => {
                      setCityOrSearchInput('');
                      setSearchedLeads([]);
                      setOpportunities([]);
                      setSelectedOpp(null);
                    }}
                    style={{
                      backgroundColor: 'transparent',
                      border: 'none',
                      color: '#8A96A3',
                      cursor: 'pointer',
                      fontSize: '14px',
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>

              {/* Seletor Compacto de Raio de Busca */}
              <select
                aria-label="Raio da busca em quilômetros"
                value={radiusKm}
                onChange={(e) => {
                  const nextR = Number(e.target.value) || 25;
                  setRadiusKm(nextR);
                  if (cityOrSearchInput.trim() || selectedState !== 'TODOS') {
                    void handleExecuteSearch(cityOrSearchInput, selectedState, nextR);
                  }
                }}
                style={{
                  height: '34px',
                  padding: '0 10px',
                  backgroundColor: '#1C1E22',
                  border: '1px solid #2C4257',
                  borderRadius: '7px',
                  color: '#D9DEE4',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  outline: 'none',
                }}
              >
                <option value={10}>Raio: 10 km</option>
                <option value={25}>Raio: 25 km</option>
                <option value={50}>Raio: 50 km</option>
                <option value={100}>Raio: 100 km</option>
              </select>

              {/* Botão Compacto de Pesquisa Ativa (34px) */}
              <button
                type="button"
                disabled={isSearchingB2B}
                onClick={() => handleExecuteSearch()}
                style={{
                  height: '34px',
                  padding: '6px 14px',
                  backgroundColor: '#3D5A73',
                  border: 'none',
                  borderRadius: '7px',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: isSearchingB2B ? 'wait' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  whiteSpace: 'nowrap',
                }}
              >
                <span>{isSearchingB2B ? '⏳' : '🔎'}</span>
                <span>{isSearchingB2B ? 'Buscando...' : 'Buscar Oportunidades'}</span>
              </button>

              {/* Botão Direto Gratuito para Google Maps (sempre visível, independente do Overpass) */}
              {googleMapsExploreUrl && (
                <a
                  href={googleMapsExploreUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    height: '34px',
                    padding: '6px 12px',
                    backgroundColor: '#1B2430',
                    border: '1px solid #3D5A73',
                    borderRadius: '7px',
                    color: '#93C5FD',
                    fontSize: '12px',
                    fontWeight: 600,
                    textDecoration: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    whiteSpace: 'nowrap',
                    boxSizing: 'border-box',
                  }}
                >
                  <span>🗺️</span>
                  <span>Explorar no Google Maps</span>
                </a>
              )}

              {/* Botão Complementar: Ver lista no Google */}
              {googleListSearchUrl && (
                <a
                  href={googleListSearchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    height: '34px',
                    padding: '6px 12px',
                    backgroundColor: '#16191E',
                    border: '1px solid #2C4257',
                    borderRadius: '7px',
                    color: '#CBD5E1',
                    fontSize: '12px',
                    fontWeight: 600,
                    textDecoration: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    whiteSpace: 'nowrap',
                    boxSizing: 'border-box',
                  }}
                >
                  <span>🌐</span>
                  <span>Ver lista no Google</span>
                </a>
              )}
            </div>

            {/* Autocomplete Discreto de Municípios IBGE do Estado Selecionado */}
            {isCityDropdownOpen && selectedState !== 'TODOS' && stateMunicipalities.length > 0 && (
              (() => {
                const matches = filterMunicipalities(stateMunicipalities, cityOrSearchInput, 6);
                if (matches.length === 0) return null;
                return (
                  <div
                    style={{
                      position: 'absolute',
                      top: '80px',
                      left: 0,
                      right: 0,
                      maxWidth: '420px',
                      backgroundColor: '#1C1E22',
                      border: '1px solid #3D5A73',
                      borderRadius: '10px',
                      boxShadow: '0 10px 28px rgba(0,0,0,0.7)',
                      zIndex: 110,
                      padding: '6px',
                    }}
                  >
                    <div style={{ fontSize: '10px', textTransform: 'uppercase', color: '#8A96A3', padding: '4px 10px', fontWeight: 700 }}>
                      Municípios de {selectedState} (IBGE):
                    </div>
                    {matches.map((mun) => (
                      <div
                        key={mun}
                        onClick={() => {
                          setCityOrSearchInput(mun);
                          setIsCityDropdownOpen(false);
                          handleExecuteSearch(mun, selectedState);
                        }}
                        style={{
                          padding: '8px 12px',
                          borderRadius: '7px',
                          cursor: 'pointer',
                          fontSize: '13px',
                          color: '#D9DEE4',
                          fontWeight: 500,
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#272C34')}
                        onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                      >
                        📍 {mun} — {selectedState}
                      </div>
                    ))}
                  </div>
                );
              })()
            )}
          </div>
        </div>
      </div>

      {/* ================= 2. MAPA INTERATIVO CLICÁVEL COM PINOS E REGIÕES ================= */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: selectedOpp ? 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))' : '1fr',
          gap: '24px',
          marginBottom: '36px',
        }}
      >
        {/* Painel do Mapa */}
        <div
          style={{
            backgroundColor: '#181A1F',
            border: '1px solid #272C34',
            borderRadius: '16px',
            padding: '20px',
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            boxShadow: '0 4px 20px rgba(0,0,0,0.4)',
          }}
        >
          {/* Barra Superior do Mapa com Seletor Rápido de Estados */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '14px',
              flexWrap: 'wrap',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '18px' }}>🗺️</span>
              <span style={{ fontSize: '15px', fontWeight: 600, color: '#D9DEE4' }}>
                Mapa Interativo de Oportunidades Comerciais
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  fontSize: '13px',
                  fontWeight: 600,
                  color: '#10B981',
                  backgroundColor: 'rgba(16, 185, 129, 0.15)',
                  padding: '4px 12px',
                  borderRadius: '8px',
                  border: '1px solid rgba(16, 185, 129, 0.3)',
                }}
              >
                📍 {opportunities.length} oportunidade(s) encontrada(s)
              </span>
            </div>
          </div>

          {/* Atalhos Rápidos por Região / Estado Clicáveis */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              marginBottom: '14px',
              overflowX: 'auto',
              paddingBottom: '4px',
            }}
          >
            <span style={{ fontSize: '12px', color: '#8A96A3', marginRight: '4px', whiteSpace: 'nowrap' }}>
              Filtrar no Mapa:
            </span>
            {['TODOS', 'SP', 'RJ', 'MG', 'PR', 'RS', 'SC', 'BA', 'PE', 'CE', 'AM', 'GO', 'DF'].map((uf) => {
              const isActive = selectedState === uf;
              return (
                <button
                  key={uf}
                  type="button"
                  onClick={() => {
                    setSelectedState(uf);
                    if (uf !== 'TODOS' && cityOrSearchInput.trim()) {
                      handleExecuteSearch(cityOrSearchInput, uf);
                    }
                  }}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '6px',
                    backgroundColor: isActive ? '#D9DEE4' : '#1C1E22',
                    border: isActive ? '1px solid #FFFFFF' : '1px solid #272C34',
                    color: isActive ? '#121417' : '#8A96A3',
                    fontSize: '12px',
                    fontWeight: isActive ? 700 : 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
                    boxShadow: isActive ? '0 2px 8px rgba(255,255,255,0.15)' : 'none',
                  }}
                  onMouseEnter={(e) => {
                    if (!isActive) e.currentTarget.style.color = '#FFFFFF';
                  }}
                  onMouseLeave={(e) => {
                    if (!isActive) e.currentTarget.style.color = '#8A96A3';
                  }}
                >
                  {uf === 'TODOS' ? 'Brasil (Todos)' : uf}
                </button>
              );
            })}
          </div>

          {/* Mapa-Múndi Plano Interativo (Largura Total + Altura Compacta) */}
          <InteractiveFlatWorldMap
            opportunities={opportunities}
            selectedOpportunity={selectedOpp}
            onSelectOpportunity={(opp) => setSelectedOpp(opp)}
            targetState={selectedState}
            targetCity={cityOrSearchInput}
          />
        </div>

        {/* Card de Ação Rápida da Oportunidade Inspecionada */}
        {selectedOpp && (
          <div
            style={{
              backgroundColor: '#1C1E22',
              border: '1px solid #3D5A73',
              borderRadius: '16px',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 8px 30px rgba(0,0,0,0.6)',
              animation: 'fadeIn 0.2s ease',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      padding: '3px 8px',
                      borderRadius: '4px',
                      backgroundColor: 'rgba(16, 185, 129, 0.2)',
                      color: '#6EE7B7',
                      border: '1px solid #10B981',
                    }}
                  >
                    Fit Score: {selectedOpp.fitScore}%
                  </span>
                  <span style={{ fontSize: '12px', color: '#F59E0B' }}>
                    ★ {selectedOpp.rating} ({selectedOpp.userRatingsTotal} avaliações)
                  </span>
                </div>
                <h3 style={{ margin: '6px 0 2px 0', fontSize: '18px', fontWeight: 600, color: '#FFFFFF' }}>
                  {selectedOpp.name}
                </h3>
                <span style={{ fontSize: '13px', color: '#8A96A3' }}>
                  {selectedOpp.city} - {selectedOpp.state} • {selectedOpp.profession}
                </span>
              </div>
              <button
                type="button"
                aria-label="Fechar detalhes da oportunidade"
                onClick={() => setSelectedOpp(null)}
                style={{
                  backgroundColor: 'transparent',
                  border: 'none',
                  color: '#8A96A3',
                  cursor: 'pointer',
                  fontSize: '18px',
                }}
              >
                ✕
              </button>
            </div>

            <div
              style={{
                backgroundColor: '#121417',
                border: '1px solid #272C34',
                borderRadius: '10px',
                padding: '14px',
                marginBottom: '18px',
                fontSize: '13px',
                lineHeight: 1.5,
              }}
            >
              <div style={{ marginBottom: '6px' }}>
                <strong style={{ color: '#8A96A3' }}>Endereço: </strong>
                <span style={{ color: '#D9DEE4' }}>{selectedOpp.formattedAddress}</span>
              </div>
              <div style={{ marginBottom: '6px' }}>
                <strong style={{ color: '#8A96A3' }}>Telefone / WhatsApp: </strong>
                {(() => {
                  const phoneLabel = selectedOpp.phoneNumber || 'Sem telefone público';
                  const digits = phoneLabel.replace(/\D/g, '');
                  const isValidPhone =
                    digits.length >= 10 &&
                    !phoneLabel.toLowerCase().includes('sem telefone');
                  if (!isValidPhone) {
                    return <span style={{ color: '#93C5FD' }}>{phoneLabel}</span>;
                  }
                  const waDigits =
                    digits.startsWith('55') && (digits.length === 12 || digits.length === 13)
                      ? digits
                      : digits.length === 10 || digits.length === 11
                      ? `55${digits}`
                      : digits;
                  return (
                    <a
                      href={`https://wa.me/${waDigits}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: '#6EE7B7', textDecoration: 'underline' }}
                    >
                      {phoneLabel}
                    </a>
                  );
                })()}
              </div>
              {selectedOpp.website && (() => {
                const safeWebsiteUrl = toSafeExternalHttpUrl(selectedOpp.website);
                return (
                  <div style={{ marginBottom: '6px' }}>
                    <strong style={{ color: '#8A96A3' }}>Site (OSM): </strong>
                    {safeWebsiteUrl ? (
                      <a
                        href={safeWebsiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: '#6EE7B7', textDecoration: 'underline' }}
                      >
                        {selectedOpp.website}
                      </a>
                    ) : (
                      <span style={{ color: '#D9DEE4' }}>{selectedOpp.website}</span>
                    )}
                  </div>
                );
              })()}
              {selectedOpp.email && (
                <div style={{ marginBottom: '6px' }}>
                  <strong style={{ color: '#8A96A3' }}>E-mail: </strong>
                  <span style={{ color: '#D9DEE4' }}>{selectedOpp.email}</span>
                </div>
              )}
              <div>
                <strong style={{ color: '#8A96A3' }}>Diagnóstico: </strong>
                <span style={{ color: '#CBD5E1' }}>{selectedOpp.notes}</span>
              </div>
            </div>

            {/* Ações do Card */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: 'auto' }}>
              <button
                type="button"
                onClick={() => handleSaveOpportunity(selectedOpp)}
                style={{
                  width: '100%',
                  padding: '12px',
                  backgroundColor: '#1E252F',
                  color: '#FFFFFF',
                  border: '1px solid #3D5A73',
                  borderRadius: '10px',
                  fontSize: '14px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
                  transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = '#27323F';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = '#1E252F';
                }}
              >
                <span>💾</span>
                <span>Salvar na Base da Empresa</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const prompt = `Quero uma abordagem comercial dedicada para a ${selectedOpp.name} em ${selectedOpp.city}`;
                  setAiPrompt(prompt);
                  handleGeneratePhrases(prompt, selectedOpp.name);
                  showToast(`Gerando abordagem dedicada para ${selectedOpp.name}!`);
                }}
                style={{
                  width: '100%',
                  padding: '11px',
                  backgroundColor: '#1E252F',
                  color: '#93C5FD',
                  border: '1px solid #3D5A73',
                  borderRadius: '10px',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                }}
              >
                <span>✨</span>
                <span>Gerar Frase para Esta Empresa</span>
              </button>

              <button
                type="button"
                onClick={() => handleConvertLead(selectedOpp.id)}
                style={{
                  width: '100%',
                  padding: '11px',
                  backgroundColor: 'transparent',
                  color: '#6EE7B7',
                  border: '1px solid #10B981',
                  borderRadius: '10px',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                }}
              >
                <span>🤝</span>
                <span>Converter em Cliente Agora</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ================= 3. BARRA DE CHAT DE IA EXCLUSIVA PARA FRASES DE PROSPECÇÃO ================= */}
      <div
        style={{
          backgroundColor: '#1C1E22',
          border: '1px solid #272C34',
          borderRadius: '16px',
          padding: '28px',
          marginBottom: '36px',
          boxShadow: '0 4px 20px rgba(0,0,0,0.3)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
          <span style={{ fontSize: '24px' }}>✨</span>
          <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 600, color: '#D9DEE4' }}>
            Gerador de Frases e Abordagens com IA
          </h2>
        </div>
        <p style={{ margin: '0 0 20px 0', fontSize: '14px', color: '#8A96A3' }}>
          Gere mensagens prontas de alto impacto, profissionais e acolhedoras para abordar prospects no WhatsApp ou e-mail, considerando os filtros ativos.
        </p>

        {/* Input Bar do Chat de Prospecção */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            backgroundColor: '#121417',
            border: '1px solid #3D5A73',
            borderRadius: '12px',
            padding: '10px 14px',
            gap: '10px',
            marginBottom: '24px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 220px', minWidth: 0 }}>
            <span style={{ fontSize: '18px', color: '#8A96A3', flexShrink: 0 }}>💬</span>
            <input
              type="text"
              placeholder={
                selectedProfession && selectedProfession !== 'Todas as Profissões'
                  ? `Ex: Abordagem direta para ${selectedProfession}${selectedState !== 'TODOS' ? ` em ${selectedState}` : ''} focada em resultado prático`
                  : userSpecialty || userProfession
                  ? `Ex: Abordagem consultiva de ${userSpecialty || userProfession} para abrir conversa com decisores`
                  : 'Ex: Abordagem direta para abrir conversa com decisores ou reduzir custos'
              }
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleGeneratePhrases();
              }}
              style={{
                flex: 1,
                minWidth: 0,
                backgroundColor: 'transparent',
                border: 'none',
                color: '#FFFFFF',
                fontSize: '15px',
                outline: 'none',
              }}
            />
          </div>

          {/* Botão Escurecido com Alto Contraste Nítido 50+ */}
          <button
            type="button"
            disabled={isGeneratingPhrases}
            onClick={() => handleGeneratePhrases()}
            style={{
              padding: '12px 24px',
              backgroundColor: isGeneratingPhrases ? '#11151A' : '#1B222C',
              color: '#FFFFFF',
              border: '1px solid #4B6B8A',
              borderRadius: '8px',
              fontSize: '14px',
              fontWeight: 700,
              cursor: isGeneratingPhrases ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
              boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
            }}
            onMouseEnter={(e) => {
              if (!isGeneratingPhrases) e.currentTarget.style.backgroundColor = '#283545';
            }}
            onMouseLeave={(e) => {
              if (!isGeneratingPhrases) e.currentTarget.style.backgroundColor = '#1B222C';
            }}
          >
            <span>{isGeneratingPhrases ? '⏳' : '✨'}</span>
            <span>{isGeneratingPhrases ? phrasesLoadingLabel : 'Gerar Novas Frases'}</span>
          </button>
        </div>

        {phrasesNotice && (
          <div
            role="alert"
            style={{
              marginBottom: '16px',
              padding: '10px 14px',
              borderRadius: '8px',
              backgroundColor: 'rgba(245, 158, 11, 0.14)',
              border: '1px solid rgba(245, 158, 11, 0.5)',
              color: '#FDE68A',
              fontSize: '12.5px',
              fontWeight: 500,
            }}
          >
            ⚠️ {phrasesNotice}
          </div>
        )}

        {phrasesMode === 'local' && generatedPhrases.length > 0 && !isGeneratingPhrases && (
          <div
            style={{
              marginBottom: '14px',
              padding: '9px 14px',
              borderRadius: '8px',
              backgroundColor: 'rgba(148, 163, 184, 0.08)',
              border: '1px solid #272C34',
              color: '#94A3B8',
              fontSize: '12.5px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <span>⚡</span>
            <span>
              Modelos prontos para <strong style={{ color: '#D9DEE4' }}>{activeNicheLabel}</strong> — clique em{' '}
              <strong style={{ color: '#93C5FD' }}>Gerar Novas Frases</strong> para criar variações inéditas com IA.
            </span>
          </div>
        )}

        {/* Lista de Frases Geradas Prontas com Botão Copiar */}
        <div
          className="prospeccao-phrases-grid"
          style={{
            position: 'relative',
            opacity: isGeneratingPhrases ? 0.45 : 1,
            transition: 'opacity 0.2s ease',
          }}
        >
          {isGeneratingPhrases && (
            <div
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                backgroundColor: 'rgba(15, 23, 42, 0.95)',
                border: '1px solid #38BDF8',
                borderRadius: '8px',
                padding: '10px 20px',
                color: '#FFFFFF',
                fontSize: '13px',
                fontWeight: 600,
                zIndex: 10,
                boxShadow: '0 8px 24px rgba(0,0,0,0.7)',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <span>⚡</span>
              <span>Gerando abordagens personalizadas...</span>
            </div>
          )}
          {generatedPhrases.length === 0 && !isGeneratingPhrases ? (
            <div
              style={{
                gridColumn: '1 / -1',
                padding: '20px',
                textAlign: 'center',
                color: '#8A96A3',
                fontSize: '13.5px',
                backgroundColor: '#16191E',
                border: '1px dashed #272C34',
                borderRadius: '10px',
              }}
            >
              Selecione uma profissão acima ou clique em <strong>Gerar Novas Frases</strong> para criar abordagens personalizadas com IA.
            </div>
          ) : (
            generatedPhrases.map((phrase) => {
            const isCopied = copiedId === phrase.id;
            return (
              <div
                key={phrase.id}
                style={{
                  backgroundColor: '#16191E',
                  border: '1px solid #272C34',
                  borderRadius: '12px',
                  padding: '20px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: '4px',
                        backgroundColor: '#1E252F',
                        color: '#93C5FD',
                        border: '1px solid #3D5A73',
                      }}
                    >
                      {phrase.channel}
                    </span>
                  </div>
                  <h4 style={{ margin: '0 0 10px 0', fontSize: '15px', fontWeight: 600, color: '#FFFFFF' }}>
                    {phrase.title}
                  </h4>
                  <p
                    style={{
                      margin: '0 0 18px 0',
                      fontSize: '14px',
                      color: '#CBD5E1',
                      lineHeight: 1.55,
                      fontStyle: 'normal',
                    }}
                  >
                    "{phrase.text}"
                  </p>
                </div>

                {/* Botão Grande de Alto Contraste: Copiar Frase */}
                <button
                  type="button"
                  onClick={() => handleCopyPhrase(phrase.id, phrase.text)}
                  style={{
                    width: '100%',
                    padding: '12px 16px',
                    backgroundColor: isCopied ? '#064E3B' : '#1C1E22',
                    border: isCopied ? '1px solid #10B981' : '1px solid #4B5563',
                    color: '#FFFFFF',
                    borderRadius: '8px',
                    fontSize: '14px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
                  }}
                  onMouseEnter={(e) => {
                    if (!isCopied) {
                      e.currentTarget.style.backgroundColor = '#272C34';
                      e.currentTarget.style.borderColor = '#93C5FD';
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!isCopied) {
                      e.currentTarget.style.backgroundColor = '#1C1E22';
                      e.currentTarget.style.borderColor = '#4B5563';
                    }
                  }}
                >
                  <span>{isCopied ? '✓' : '📋'}</span>
                  <span>{isCopied ? 'Frase Copiada!' : 'Copiar Frase'}</span>
                </button>
              </div>
            );
          })
          )}
        </div>
      </div>

      {/* ================= 4. BASE SALVA DA EMPRESA (COM LINGUAGEM 100% AMIGÁVEL 50+) ================= */}
      <div
        style={{
          backgroundColor: '#1C1E22',
          border: '1px solid #272C34',
          borderRadius: '16px',
          padding: '24px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
          <div>
            <h3 style={{ margin: '0 0 4px 0', fontSize: '18px', fontWeight: 600, color: '#D9DEE4' }}>
              Base de Oportunidades da Empresa
            </h3>
            <span style={{ fontSize: '13px', color: '#8A96A3' }}>
              Atualizada dinamicamente conforme as buscas e filtros realizados acima.
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            {googleMapsExploreUrl && (
              <a
                href={googleMapsExploreUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  height: '32px',
                  padding: '4px 12px',
                  backgroundColor: '#1B2430',
                  border: '1px solid #3D5A73',
                  borderRadius: '6px',
                  color: '#93C5FD',
                  fontSize: '12px',
                  fontWeight: 600,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>🗺️</span>
                <span>Explorar no Google Maps</span>
              </a>
            )}
            {googleListSearchUrl && (
              <a
                href={googleListSearchUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  height: '32px',
                  padding: '4px 12px',
                  backgroundColor: '#16191E',
                  border: '1px solid #2C4257',
                  borderRadius: '6px',
                  color: '#CBD5E1',
                  fontSize: '12px',
                  fontWeight: 600,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>🌐</span>
                <span>Ver lista no Google</span>
              </a>
            )}
            {hasActiveSearch && (
              <button
                type="button"
                onClick={() => {
                  setCityOrSearchInput('');
                  setSelectedState('TODOS');
                  setSearchedLeads([]);
                  setOpportunities([]);
                  setSelectedOpp(null);
                  setSearchError(null);
                  setSearchSource(null);
                }}
                style={{
                  height: '32px',
                  padding: '4px 12px',
                  backgroundColor: '#16191E',
                  border: '1px solid #272C34',
                  borderRadius: '6px',
                  color: '#D9DEE4',
                  fontSize: '12px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                Limpar busca
              </button>
            )}
            <span style={{ fontSize: '13px', color: '#93C5FD', fontWeight: 600 }}>
              {displayedLeads.length} oportunidade(s)
            </span>
          </div>
        </div>

        {searchSource === 'google_search' && displayedLeads.length > 0 && !isSearchingB2B && (
          <div
            style={{
              marginBottom: '14px',
              padding: '10px 14px',
              borderRadius: '8px',
              backgroundColor: 'rgba(59, 130, 246, 0.1)',
              border: '1px solid rgba(96, 165, 250, 0.35)',
              color: '#BFDBFE',
              fontSize: '12.5px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <span>🌐</span>
            <span>
              Exibindo empresas reais encontradas via busca na web (fallback automático enquanto o OpenStreetMap está instável).
            </span>
          </div>
        )}

        {isSearchingB2B ? (
          <div style={{ padding: '36px 24px', textAlign: 'center', color: '#94A3B8', fontSize: '14px' }}>
            <style>{`
              @keyframes b2bSpin {
                from { transform: rotate(0deg); }
                to { transform: rotate(360deg); }
              }
            `}</style>
            <div
              style={{
                width: '28px',
                height: '28px',
                borderRadius: '50%',
                border: '3px solid #272C34',
                borderTopColor: '#4A7296',
                margin: '0 auto 12px',
                animation: 'b2bSpin 0.8s linear infinite',
              }}
            />
            <div style={{ fontWeight: 600, color: '#F8FAFC', marginBottom: '4px' }}>
              Buscando empresas reais em {cityOrSearchInput.trim() || selectedState}...
            </div>
            <div style={{ fontSize: '12px', color: '#8A96A3' }}>
              Filtrando segmento: {selectedProfession}
            </div>
          </div>
        ) : !hasActiveSearch ? (
          <div style={{ padding: '28px', textAlign: 'center', color: '#8A96A3', fontSize: '14px' }}>
            Nenhuma busca realizada ainda. Selecione um Estado (UF) ou pesquise uma cidade/termo acima para visualizar oportunidades reais.
          </div>
        ) : searchError ? (
          <div
            role="alert"
            style={{
              padding: '20px',
              borderRadius: '10px',
              backgroundColor: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid #EF4444',
              color: '#FECACA',
              fontSize: '13.5px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '12px',
              textAlign: 'center',
            }}
          >
            <div>⚠️ {searchError}</div>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                onClick={() => void handleExecuteSearch()}
                style={{
                  padding: '8px 16px',
                  borderRadius: '7px',
                  border: '1px solid #60A5FA',
                  backgroundColor: '#2563EB',
                  color: '#FFFFFF',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                🔄 Tentar novamente
              </button>
              {googleMapsExploreUrl && (
                <a
                  href={googleMapsExploreUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    padding: '8px 16px',
                    borderRadius: '7px',
                    border: '1px solid #3D5A73',
                    backgroundColor: '#1B2430',
                    color: '#93C5FD',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    textDecoration: 'none',
                  }}
                >
                  🗺️ Explorar no Google Maps
                </a>
              )}
              {googleListSearchUrl && (
                <a
                  href={googleListSearchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    padding: '8px 16px',
                    borderRadius: '7px',
                    border: '1px solid #2C4257',
                    backgroundColor: '#16191E',
                    color: '#CBD5E1',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    textDecoration: 'none',
                  }}
                >
                  🌐 Ver lista no Google
                </a>
              )}
            </div>
          </div>
        ) : displayedLeads.length === 0 ? (
          <div style={{ padding: '28px', textAlign: 'center', color: '#8A96A3', fontSize: '14px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
            <div>
              Nenhum estabelecimento mapeado no OpenStreetMap em um raio de {radiusKm} km para este filtro. Tente aumentar o raio ou explorar diretamente no Google Maps.
            </div>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
              {googleMapsExploreUrl && (
                <a
                  href={googleMapsExploreUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    padding: '8px 16px',
                    borderRadius: '7px',
                    border: '1px solid #3D5A73',
                    backgroundColor: '#1B2430',
                    color: '#93C5FD',
                    fontSize: '13px',
                    fontWeight: 600,
                    textDecoration: 'none',
                  }}
                >
                  🗺️ Explorar no Google Maps
                </a>
              )}
              {googleListSearchUrl && (
                <a
                  href={googleListSearchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    padding: '8px 16px',
                    borderRadius: '7px',
                    border: '1px solid #2C4257',
                    backgroundColor: '#16191E',
                    color: '#CBD5E1',
                    fontSize: '13px',
                    fontWeight: 600,
                    textDecoration: 'none',
                  }}
                >
                  🌐 Ver lista no Google
                </a>
              )}
            </div>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px', textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #272C34', color: '#8A96A3', backgroundColor: '#16191E' }}>
                  <th style={{ padding: '12px 16px', fontWeight: 600 }}>Empresa</th>
                  <th style={{ padding: '12px 16px', fontWeight: 600 }}>Contato</th>
                  <th style={{ padding: '12px 16px', fontWeight: 600 }}>WhatsApp / Telefone</th>
                  <th style={{ padding: '12px 16px', fontWeight: 600 }}>Região</th>
                  <th style={{ padding: '12px 16px', fontWeight: 600 }}>Status</th>
                  <th style={{ padding: '12px 16px', textAlign: 'right', fontWeight: 600 }}>Ação</th>
                </tr>
              </thead>
              <tbody>
                {displayedLeads.map((lead) => (
                  <tr key={lead.id} style={{ borderBottom: '1px solid #22262C' }}>
                    <td style={{ padding: '14px 16px', fontWeight: 600, color: '#D9DEE4' }}>
                      {lead.companyName}
                    </td>
                    <td style={{ padding: '14px 16px', color: '#D9DEE4' }}>
                      {lead.contactPerson || 'Responsável'}
                    </td>
                    <td style={{ padding: '14px 16px', color: '#93C5FD' }}>
                      {(() => {
                        const phoneLabel = lead.contactPhone || '—';
                        const digits = phoneLabel.replace(/\D/g, '');
                        const isValidPhone =
                          digits.length >= 10 &&
                          !phoneLabel.toLowerCase().includes('sem telefone');
                        if (!isValidPhone) return phoneLabel;
                        const waDigits =
                          digits.startsWith('55') && (digits.length === 12 || digits.length === 13)
                            ? digits
                            : digits.length === 10 || digits.length === 11
                            ? `55${digits}`
                            : digits;
                        return (
                          <a
                            href={`https://wa.me/${waDigits}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: '#93C5FD', textDecoration: 'underline' }}
                          >
                            {phoneLabel}
                          </a>
                        );
                      })()}
                    </td>
                    <td style={{ padding: '14px 16px', color: '#8A96A3' }}>
                      {lead.region}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          padding: '3px 8px',
                          borderRadius: '4px',
                          backgroundColor:
                            lead.status === 'CONVERTIDO'
                              ? '#064E3B'
                              : lead.status === 'CONTATADO'
                              ? '#78350F'
                              : '#272C34',
                          color:
                            lead.status === 'CONVERTIDO'
                              ? '#6EE7B7'
                              : lead.status === 'CONTATADO'
                              ? '#FDE68A'
                              : '#D9DEE4',
                        }}
                      >
                        {lead.status === 'CONVERTIDO'
                          ? '✓ Cliente Ativo'
                          : lead.status === 'CONTATADO'
                          ? 'Em Contato'
                          : 'Novo Lead'}
                      </span>
                    </td>
                    <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {(() => {
                          const leadMapsUrl = buildLeadGoogleMapsUrl(lead);
                          return leadMapsUrl ? (
                            <a
                              href={leadMapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                padding: '6px 10px',
                                backgroundColor: '#16191E',
                                border: '1px solid #3D5A73',
                                borderRadius: '6px',
                                color: '#93C5FD',
                                fontSize: '12px',
                                fontWeight: 600,
                                textDecoration: 'none',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              📍 Google Maps
                            </a>
                          ) : null;
                        })()}
                        {lead.status !== 'CONVERTIDO' && (
                          <button
                            type="button"
                            onClick={() => handleConvertLead(lead)}
                            style={{
                              padding: '6px 12px',
                              backgroundColor: '#1E252F',
                              border: '1px solid #10B981',
                              borderRadius: '6px',
                              color: '#6EE7B7',
                              fontSize: '12px',
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Converter em Cliente
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
