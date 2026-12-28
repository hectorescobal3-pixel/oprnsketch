import React, { useEffect, useRef, useState } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import { AiConversationalService } from '../services/ai-conversational-service';
import {
  AppStorage,
  TAX_REGIME_OPTIONS,
  getCnpjTecnicoRateByProfession,
  resolveEffectiveProfileTaxRate,
} from '../services/app-storage';
import { fetchWithAuthRetry } from '../services/firebase-client';
import { getActiveRuntimePlan, getApiBaseUrl, isActiveOwner } from '../services/user-plan-service';
import { formatBRL } from '../utils/formatters';

function parseLocalizedNumber(raw?: string | number | null): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const str = String(raw ?? '').trim();
  if (!str) return 0;
  const normalized =
    str.includes(',') && str.includes('.')
      ? str.replace(/\./g, '').replace(',', '.')
      : str.includes(',')
      ? str.replace(',', '.')
      : str;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatPctBR(value: number, decimals = 1): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `${safe.toLocaleString('pt-BR', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}%`;
}

function safeCeilSales(goal: number, unitValue: number): number {
  if (!Number.isFinite(goal) || goal <= 0 || !Number.isFinite(unitValue) || unitValue <= 0) {
    return 0;
  }
  const raw = goal / unitValue;
  return Math.max(1, Math.ceil(raw - 1e-9));
}
import {
  DOCUMENT_IMPORT_ACCEPT,
  prepareDocumentOrImageForUpload,
} from '../security/document-upload-validator';

interface FinanceiroViewProps {
  context: WorkspaceContext;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} style={{ color: '#F8FAFC', fontWeight: 700 }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part.replace(/\*\*/g, '')}</React.Fragment>;
  });
}

function renderFormattedMarkdown(markdown: string): React.ReactNode {
  const lines = markdown.split(/\r?\n/);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} style={{ height: '4px' }} />;

        if (line.startsWith('### ')) {
          return (
            <div key={idx} style={{ fontSize: '14px', fontWeight: 700, color: '#93C5FD', marginTop: '6px' }}>
              {renderInlineMarkdown(line.slice(4))}
            </div>
          );
        }
        if (line.startsWith('## ')) {
          return (
            <div key={idx} style={{ fontSize: '15px', fontWeight: 700, color: '#F8FAFC', marginTop: '6px' }}>
              {renderInlineMarkdown(line.slice(3))}
            </div>
          );
        }
        if (/^[-•*]\s+/.test(line)) {
          return (
            <div key={idx} style={{ display: 'flex', gap: '8px', paddingLeft: '4px' }}>
              <span style={{ color: '#60A5FA', fontWeight: 700 }}>•</span>
              <span>{renderInlineMarkdown(line.replace(/^[-•*]\s+/, ''))}</span>
            </div>
          );
        }
        return <div key={idx}>{renderInlineMarkdown(line)}</div>;
      })}
    </div>
  );
}

export const FinanceiroView: React.FC<FinanceiroViewProps> = ({ context }) => {
  const isPersonalEnv = context.type === 'PERSONAL';

  const loadDefaultTaxFromProfile = () => {
    const profile = AppStorage.getProfile(context.type);
    return String(resolveEffectiveProfileTaxRate(profile));
  };

  // === Estado: Minha Empresa (CORPORATE - inicia zerado ao recarregar F5, mantendo apenas Imposto sincronizado do perfil) ===
  const [hasSimulated, setHasSimulated] = useState<boolean>(false);
  const [currentPrice, setCurrentPrice] = useState<string>('');
  const [unitCost, setUnitCost] = useState<string>('');
  const [commissionPercent, setCommissionPercent] = useState<string>('');
  const [taxManuallyEdited, setTaxManuallyEdited] = useState<boolean>(false);
  const [taxPercent, setTaxPercent] = useState<string>(() => loadDefaultTaxFromProfile());
  const [monthlyProfitGoal, setMonthlyProfitGoal] = useState<string>('');
  const [profileRefreshTick, setProfileRefreshTick] = useState(0);
  void profileRefreshTick;

  const [simSnapshot, setSimSnapshot] = useState(() => ({
    price: 0,
    cost: 0,
    commissionPct: 0,
    taxPct: Math.max(0, Math.min(80, parseLocalizedNumber(loadDefaultTaxFromProfile()))),
    profitGoal: 0,
  }));

  // === Estado: Meu Trabalho (PERSONAL - inicia zerado ao recarregar F5) ===
  const [saleTablePrice, setSaleTablePrice] = useState<string>('');
  const [personalCommissionPct, setPersonalCommissionPct] = useState<string>('');
  const [maxAuthorizedDiscountPct, setMaxAuthorizedDiscountPct] = useState<string>('');
  const [clientRequestedDiscount, setClientRequestedDiscount] = useState<string>('');
  const [monthlyCommissionGoal, setMonthlyCommissionGoal] = useState<string>('');

  useEffect(() => {
    const nextTax = loadDefaultTaxFromProfile();
    setHasSimulated(false);
    setCurrentPrice('');
    setUnitCost('');
    setCommissionPercent('');
    setTaxManuallyEdited(false);
    setTaxPercent(nextTax);
    setMonthlyProfitGoal('');
    setSimSnapshot({
      price: 0,
      cost: 0,
      commissionPct: 0,
      taxPct: Math.max(0, Math.min(80, parseLocalizedNumber(nextTax))),
      profitGoal: 0,
    });

    setSaleTablePrice('');
    setPersonalCommissionPct('');
    setMaxAuthorizedDiscountPct('');
    setClientRequestedDiscount('');
    setMonthlyCommissionGoal('');
    setStrategicSuggestion(null);
  }, [context.type]);

  // Sincroniza alíquota padrão do perfil quando o Regime Tributário mudar em Configurações
  useEffect(() => {
    const handleProfileUpdated = () => {
      setProfileRefreshTick((t) => t + 1);
      if (!taxManuallyEdited) {
        const nextDefaultTax = loadDefaultTaxFromProfile();
        setTaxPercent(nextDefaultTax);
        setSimSnapshot((prev) => ({
          ...prev,
          taxPct: Math.max(0, Math.min(80, parseLocalizedNumber(nextDefaultTax))),
        }));
      }
    };
    window.addEventListener('opensketch:profile-updated', handleProfileUpdated);
    window.addEventListener('opensketch:cloud-synced', handleProfileUpdated);
    return () => {
      window.removeEventListener('opensketch:profile-updated', handleProfileUpdated);
      window.removeEventListener('opensketch:cloud-synced', handleProfileUpdated);
    };
  }, [context.type, taxManuallyEdited]);

  useEffect(() => {
    const timer = setTimeout(() => {
      AppStorage.saveFinancialSim(context.type, {
        hasSimulated: hasSimulated ? 'true' : 'false',
        currentPrice,
        unitCost,
        commissionPercent,
        taxPercent,
        taxManuallyEdited: taxManuallyEdited ? 'true' : 'false',
        monthlyProfitGoal,
        saleTablePrice,
        personalCommissionPct,
        maxAuthorizedDiscountPct,
        clientRequestedDiscount,
        monthlyCommissionGoal,
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [
    context.type,
    hasSimulated,
    currentPrice,
    unitCost,
    commissionPercent,
    taxPercent,
    taxManuallyEdited,
    monthlyProfitGoal,
    saleTablePrice,
    personalCommissionPct,
    maxAuthorizedDiscountPct,
    clientRequestedDiscount,
    monthlyCommissionGoal,
  ]);
  const [strategicSuggestion, setStrategicSuggestion] = useState<{
    suggestedDiscountReais: number;
    suggestedDiscountPct: number;
    suggestedPrice: number;
    preservedCommission: number;
    message: string;
  } | null>(null);

  // Consultoria IA (Mike • Finanças)
  const [aiQuestion, setAiQuestion] = useState<string>('');
  const [aiResponse, setAiResponse] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const [aiAgentBadge, setAiAgentBadge] = useState<string>('Mike • Finanças');
  const [isLoadingAi, setIsLoadingAi] = useState<boolean>(false);
  const [aiLoadingLabel, setAiLoadingLabel] = useState<string>('Consultando Mike • Finanças...');
  const [isImportingDoc, setIsImportingDoc] = useState<boolean>(false);
  const [importFeedback, setImportFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [pendingImportedValue, setPendingImportedValue] = useState<{ value: number; issuerName?: string } | null>(null);
  const financeFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleImportFinancialDoc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsImportingDoc(true);
    setPendingImportedValue(null);
    setImportFeedback({ type: 'info', text: 'Preparando e extraindo valores do documento com IA...' });

    try {
      const prepared = await prepareDocumentOrImageForUpload(file);
      if (!prepared.ok) {
        setImportFeedback({ type: 'error', text: prepared.reason });
        setIsImportingDoc(false);
        return;
      }

      const res = await fetchWithAuthRetry(`${getApiBaseUrl()}/api/clients/extract-document`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Workspace-Context': isPersonalEnv ? 'personal' : 'corporate',
        },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: prepared.mimeType,
          base64Data: prepared.base64Data,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        fallback?: boolean;
        message?: string;
        extracted?: {
          total_amount?: number;
          issuer_name?: string;
          items?: Array<{ unit_price?: number; total_price?: number }>;
        } | null;
      };

      if (!res.ok || data.fallback || !data.extracted) {
        setImportFeedback({
          type: 'error',
          text: data.message || 'Não foi possível extrair valores financeiros deste arquivo.',
        });
        return;
      }

      const ext = data.extracted;
      const totalAmount = typeof ext.total_amount === 'number' && ext.total_amount > 0 ? ext.total_amount : 0;
      const firstUnitPrice =
        Array.isArray(ext.items) && ext.items[0] && typeof ext.items[0].unit_price === 'number' && ext.items[0].unit_price > 0
          ? ext.items[0].unit_price
          : 0;
      const resolvedValue = firstUnitPrice || totalAmount;

      if (resolvedValue > 0) {
        if (isPersonalEnv) {
          setSaleTablePrice(resolvedValue.toFixed(2));
          setImportFeedback({
            type: 'success',
            text: `✓ Valor ${formatBRL(resolvedValue)} importado${ext.issuer_name ? ` (${ext.issuer_name})` : ''} para o Valor da Venda!`,
          });
        } else {
          setPendingImportedValue({ value: resolvedValue, issuerName: ext.issuer_name });
          setImportFeedback({
            type: 'info',
            text: `Valor ${formatBRL(resolvedValue)} identificado${ext.issuer_name ? ` (${ext.issuer_name})` : ''}. Escolha onde aplicar na calculadora:`,
          });
        }
      } else {
        setImportFeedback({
          type: 'info',
          text: 'Documento lido, mas nenhum valor monetário foi encontrado para preencher a calculadora.',
        });
      }
    } catch {
      setImportFeedback({
        type: 'error',
        text: 'Erro de conexão ao importar o documento. Tente novamente.',
      });
    } finally {
      setIsImportingDoc(false);
    }
  };

  const applyImportedValue = (target: 'price' | 'cost') => {
    if (!pendingImportedValue) return;
    const val = pendingImportedValue.value;
    const valStr = val.toFixed(2);
    if (target === 'price') {
      setCurrentPrice(valStr);
      setSimSnapshot((prev) => ({ ...prev, price: val }));
      setImportFeedback({
        type: 'success',
        text: `✓ ${formatBRL(val)} aplicado como Preço de Venda.`,
      });
    } else {
      setUnitCost(valStr);
      setSimSnapshot((prev) => ({ ...prev, cost: val }));
      setImportFeedback({
        type: 'success',
        text: `✓ ${formatBRL(val)} aplicado como Custo do Produto / Serviço.`,
      });
    }
    setPendingImportedValue(null);
  };

  const activeProfile = AppStorage.getProfile(context.type);
  const activeRegimeLabel =
    TAX_REGIME_OPTIONS.find((r) => r.id === activeProfile.taxRegime)?.label || 'Não definido (0%)';

  const runtimePlan = getActiveRuntimePlan();
  const planBadgeLabel = isPersonalEnv
    ? 'Ambiente: Meu Trabalho'
    : isActiveOwner() || runtimePlan === 'pro_lifetime'
    ? 'Plano Completo Vitalício Ativo'
    : runtimePlan === 'essential_monthly'
    ? 'Plano Essencial Ativo'
    : null;

  // Cálculos ao vivo dos inputs + snapshot confirmado em "Calcular e Simular"
  const price = Math.max(0, parseLocalizedNumber(currentPrice));
  const cost = Math.max(0, parseLocalizedNumber(unitCost));
  const commPct = Math.max(0, Math.min(80, parseLocalizedNumber(commissionPercent)));
  const taxPct = Math.max(0, Math.min(80, parseLocalizedNumber(taxPercent)));
  const profitGoal = Math.max(0, parseLocalizedNumber(monthlyProfitGoal));
  const liveCommissionPerSale = price * (commPct / 100);
  const liveTaxPerSale = price * (taxPct / 100);
  const liveNetProfitPerSale = price - cost - liveCommissionPerSale - liveTaxPerSale;
  const liveNetMarginPct = price > 0 ? (liveNetProfitPerSale / price) * 100 : 0;
  const liveRequiredSales = safeCeilSales(profitGoal, liveNetProfitPerSale);
  const liveRequiredRevenue = liveRequiredSales * price;
  const isLivePercentSumOverLimit = commPct + taxPct >= 100;

  const hasPendingSimulationChanges =
    Math.abs(price - simSnapshot.price) > 0.001 ||
    Math.abs(cost - simSnapshot.cost) > 0.001 ||
    Math.abs(commPct - simSnapshot.commissionPct) > 0.001 ||
    Math.abs(taxPct - simSnapshot.taxPct) > 0.001 ||
    Math.abs(profitGoal - simSnapshot.profitGoal) > 0.001;

  const handleSimulateCorporate = () => {
    setHasSimulated(true);
    setSimSnapshot({
      price,
      cost,
      commissionPct: commPct,
      taxPct,
      profitGoal,
    });
    AppStorage.saveFinancialSim(context.type, {
      hasSimulated: 'true',
      currentPrice,
      unitCost,
      commissionPercent,
      taxPercent,
      taxManuallyEdited: taxManuallyEdited ? 'true' : 'false',
      monthlyProfitGoal,
      saleTablePrice,
      personalCommissionPct,
      maxAuthorizedDiscountPct,
      clientRequestedDiscount,
      monthlyCommissionGoal,
    });
  };

  const handleClearSimulation = () => {
    const defaultTax = loadDefaultTaxFromProfile();
    setHasSimulated(false);
    setCurrentPrice('');
    setUnitCost('');
    setCommissionPercent('');
    setTaxManuallyEdited(false);
    setTaxPercent(defaultTax);
    setMonthlyProfitGoal('');
    setSimSnapshot({
      price: 0,
      cost: 0,
      commissionPct: 0,
      taxPct: Math.max(0, Math.min(80, parseLocalizedNumber(defaultTax))),
      profitGoal: 0,
    });
    setSaleTablePrice('');
    setPersonalCommissionPct('');
    setMaxAuthorizedDiscountPct('');
    setClientRequestedDiscount('');
    setMonthlyCommissionGoal('');
    setStrategicSuggestion(null);
    setPendingImportedValue(null);
    setImportFeedback(null);
    AppStorage.saveFinancialSim(context.type, {
      hasSimulated: 'false',
      currentPrice: '',
      unitCost: '',
      commissionPercent: '',
      taxPercent: defaultTax,
      taxManuallyEdited: 'false',
      monthlyProfitGoal: '',
      saleTablePrice: '',
      personalCommissionPct: '',
      maxAuthorizedDiscountPct: '',
      clientRequestedDiscount: '',
      monthlyCommissionGoal: '',
    });
  };

  const simCommissionReais = simSnapshot.price * (simSnapshot.commissionPct / 100);
  const simTaxReais = simSnapshot.price * (simSnapshot.taxPct / 100);
  const simNetProfitPerSale = simSnapshot.price - simSnapshot.cost - simCommissionReais - simTaxReais;
  const simNetMarginPct = simSnapshot.price > 0 ? (simNetProfitPerSale / simSnapshot.price) * 100 : 0;
  const simRequiredSales = safeCeilSales(simSnapshot.profitGoal, simNetProfitPerSale);
  const simRequiredRevenue = simRequiredSales * simSnapshot.price;
  const isSimPercentSumOverLimit = simSnapshot.commissionPct + simSnapshot.taxPct >= 100;

  // Cálculos: Meu Trabalho (Comissão & Desconto Estratégico)
  const tablePrice = Math.max(0, parseLocalizedNumber(saleTablePrice));
  const sellerCommRate = Math.max(0, Math.min(100, parseLocalizedNumber(personalCommissionPct))) / 100;
  const maxAuthDiscRate = Math.max(0, Math.min(100, parseLocalizedNumber(maxAuthorizedDiscountPct))) / 100;
  const clientDiscReais = Math.max(0, parseLocalizedNumber(clientRequestedDiscount));
  const commGoal = Math.max(0, parseLocalizedNumber(monthlyCommissionGoal));

  const minAuthorizedClosingPrice = tablePrice * (1 - maxAuthDiscRate);
  const grossCommission = tablePrice * sellerCommRate;
  const finalClosingPrice = Math.max(0, tablePrice - clientDiscReais);
  const netCommissionAfterDiscount = finalClosingPrice * sellerCommRate;
  const maxAllowedDiscountReais = tablePrice * maxAuthDiscRate;
  const remainingMarginReais = Math.max(0, finalClosingPrice - minAuthorizedClosingPrice);
  const remainingMarginPct = tablePrice > 0 ? (remainingMarginReais / tablePrice) * 100 : 0;
  const isPersonalDiscountAuthorized = finalClosingPrice >= minAuthorizedClosingPrice && tablePrice > 0;
  const salesNeededForCommissionGoal = safeCeilSales(commGoal, netCommissionAfterDiscount);

  const handleCalculateStrategicDiscount = () => {
    if (tablePrice <= 0) {
      setStrategicSuggestion({
        suggestedDiscountReais: 0,
        suggestedDiscountPct: 0,
        suggestedPrice: 0,
        preservedCommission: 0,
        message: 'Informe o Valor da Venda / Tabela (R$) para gerar a sugestão estratégica de fechamento.',
      });
      return;
    }

    const anchorTargetReais =
      clientDiscReais > maxAllowedDiscountReais
        ? maxAllowedDiscountReais * 0.75
        : clientDiscReais > 0
        ? Math.min(clientDiscReais * 0.6, maxAllowedDiscountReais)
        : maxAllowedDiscountReais * 0.4;

    const suggestedDiscReais = Math.max(0, Number(anchorTargetReais.toFixed(2)));
    const suggestedDiscPct = tablePrice > 0 ? (suggestedDiscReais / tablePrice) * 100 : 0;
    const suggestedFinalPrice = Math.max(minAuthorizedClosingPrice, tablePrice - suggestedDiscReais);
    const preservedComm = suggestedFinalPrice * sellerCommRate;
    const savedComparedToFloor = preservedComm - minAuthorizedClosingPrice * sellerCommRate;

    const msg =
      maxAuthDiscRate <= 0
        ? `Mantenha o preço cheio de ${formatBRL(tablePrice)} (0% de desconto autorizado) e use prazo ou bônus de atendimento para fechar preservando ${formatBRL(grossCommission)} de comissão.`
        : `Ofereça um desconto estratégico de ${formatBRL(suggestedDiscReais)} (${formatPctBR(suggestedDiscPct)}), fechando em ${formatBRL(suggestedFinalPrice)}. Assim você atende o cliente dentro da alçada, garante ${formatBRL(preservedComm)} de comissão líquida e preserva ${formatBRL(Math.max(0, savedComparedToFloor))} extras acima do piso mínimo.`;

    setHasSimulated(true);
    setStrategicSuggestion({
      suggestedDiscountReais: suggestedDiscReais,
      suggestedDiscountPct: suggestedDiscPct,
      suggestedPrice: suggestedFinalPrice,
      preservedCommission: preservedComm,
      message: msg,
    });
  };

  const buildDynamicMikeAnalysis = (questionText: string): string => {
    if (isPersonalEnv) {
      return [
        `### Análise Financeira — Mike • Finanças (Meu Trabalho)`,
        `- **Preço de Tabela:** ${formatBRL(tablePrice)} | **Comissão:** ${formatPctBR(sellerCommRate * 100)} (${formatBRL(grossCommission)})`,
        `- **Piso Mínimo Autorizado:** ${formatBRL(minAuthorizedClosingPrice)} (teto de ${formatPctBR(maxAuthDiscRate * 100)} de desconto)`,
        `- **Fechamento com Desconto:** ${formatBRL(finalClosingPrice)} | **Sua Comissão Líquida:** ${formatBRL(netCommissionAfterDiscount)}`,
        `- **Margem de Negociação Restante:** ${formatBRL(remainingMarginReais)} (${formatPctBR(remainingMarginPct)}) — ${isPersonalDiscountAuthorized ? 'dentro da alçada' : 'abaixo do mínimo autorizado'}`,
        `- **Meta Mensal:** ${formatBRL(commGoal)} (${salesNeededForCommissionGoal} venda(s) necessária(s))`,
        questionText
          ? `- **Resposta à sua pergunta:** "${questionText}" — preserve seu piso mínimo de ${formatBRL(minAuthorizedClosingPrice)} e ancore valor em entrega e prazo antes de ceder desconto.`
          : `- **Recomendação:** Defenda o valor cheio de ${formatBRL(tablePrice)} e só use até ${formatPctBR(maxAuthDiscRate * 100)} de desconto em último caso.`,
      ].join('\n');
    }

    // Extrai nome do colaborador se citado (ex: "funcionário Carlos", "vendedor João")
    const nameMatch = questionText.match(
      /(?:funcion[aá]ri[oa]|vendedor(?:a)?|colaborador(?:a)?|atendente|consultor(?:a)?|para\s+[oa]|pr[oa])\s+([A-ZÀ-Úa-zà-ú]{2,24})/i
    );
    const stopWords = new Set(['de', 'da', 'do', 'um', 'uma', 'que', 'com', 'e', 'ou', 'sobre', 'meu', 'minha', 'seu', 'sua', 'esse', 'essa', 'plano', 'valor']);
    const rawName = nameMatch?.[1] && !stopWords.has(nameMatch[1].toLowerCase()) ? nameMatch[1] : null;
    const collaboratorName = rawName
      ? rawName.charAt(0).toUpperCase() + rawName.slice(1).toLowerCase()
      : null;

    // Extrai valores monetários com ou sem "R$" (BR: 110,00 / 1.200,50 | US: 39.99)
    const parseDecimalToken = (token: string): number => {
      if (token.includes(',') && token.includes('.')) {
        return Number(token.replace(/\./g, '').replace(',', '.'));
      }
      if (token.includes(',')) {
        return Number(token.replace(',', '.'));
      }
      return Number(token);
    };

    const priceMatches = Array.from(
      questionText.matchAll(/(?:R\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d{1,6}(?:[.,]\d{1,2})?)|(\d{1,3}(?:\.\d{3})*,\d{1,2}|\d{1,6}\.\d{1,2}))(?!\s*%)/gi)
    )
      .map((m) => parseDecimalToken(m[1] || m[2] || ''))
      .filter((n) => Number.isFinite(n) && n > 0);

    const hasCommissionIntent =
      /comiss[aã]o|como[cç][aã]o|comi[cç][aã]o|porcentagem|percentual|repasse/i.test(questionText);
    const hasDiscountIntent =
      /desconto|baixar|negociar|abatimento|piso/i.test(questionText);

    const pctMatch = questionText.match(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%/);
    const mentionedCommPct = pctMatch ? Number(pctMatch[1].replace(',', '.')) : null;
    const effectiveCommPct =
      mentionedCommPct !== null && mentionedCommPct > 0 && mentionedCommPct <= 60
        ? mentionedCommPct
        : commPct > 0
        ? commPct
        : 20;

    const uniqueMentioned = Array.from(new Set(priceMatches));
    const targetPrices =
      uniqueMentioned.length > 0
        ? price > 0 && !uniqueMentioned.some((v) => Math.abs(v - price) < 0.01)
          ? [...uniqueMentioned, price]
          : uniqueMentioned
        : [price];

    const lines: string[] = [
      `### Diagnóstico Prático${collaboratorName ? ` para ${collaboratorName}` : ''} — Mike • Finanças`,
      `Considerando **Imposto de ${formatPctBR(taxPct)}** (${activeRegimeLabel}), **Custo de ${formatBRL(cost)}** e **${hasCommissionIntent ? 'Comissão sugerida' : 'Comissão'} de ${formatPctBR(effectiveCommPct)}**${collaboratorName ? ` para **${collaboratorName}**` : ''}:`,
    ];

    targetPrices.forEach((p, idx) => {
      const commVal = p * (effectiveCommPct / 100);
      const taxVal = p * (taxPct / 100);
      const netVal = p - cost - commVal - taxVal;
      const netPct = p > 0 ? (netVal / p) * 100 : 0;
      const salesGoal = safeCeilSales(profitGoal, netVal);
      const isCalcFallback = uniqueMentioned.length > 0 && Math.abs(p - price) < 0.01 && !uniqueMentioned.includes(p);

      lines.push(
        `- **${isCalcFallback ? 'Cenário da Calculadora' : `Plano/Valor ${targetPrices.length > 1 ? idx + 1 : 'Atual'}`} (${formatBRL(p)}):** Repasse para ${collaboratorName || 'o colaborador'} = **${formatPctBR(effectiveCommPct, 1)} (${formatBRL(commVal)})** | Imposto = **${formatBRL(taxVal)}** | Lucro líquido limpo = **${formatBRL(netVal)} (${formatPctBR(netPct)})**${salesGoal > 0 ? ` • **${salesGoal} venda(s)** para bater ${formatBRL(profitGoal)}` : ''}`
      );
    });

    if (hasDiscountIntent && targetPrices[0] > 0) {
      const baseP = targetPrices[0];
      const keepFactor = 1 - (effectiveCommPct + taxPct) / 100;

      if (keepFactor <= 0) {
        lines.push(
          `- **Alerta de Desconto:** Com **${formatPctBR(effectiveCommPct)}** de comissão + **${formatPctBR(taxPct)}** de imposto, não há margem para desconto sem prejuízo.`
        );
      } else {
        const breakEvenPrice = cost / keepFactor;
        const maxSafeDiscReais = Math.max(0, baseP - breakEvenPrice);
        const maxSafeDiscPct = baseP > 0 ? (maxSafeDiscReais / baseP) * 100 : 0;

        // Preço mínimo sugerido mantendo margem saudável (45% ou 40% quando viável; se custo = 0, teto prudente de 15%)
        let suggestedFloorPrice = baseP;
        let targetMarginLabel = '45,0%';
        if (cost > 0) {
          const targetMargin = keepFactor > 0.45 ? 0.45 : keepFactor > 0.4 ? 0.4 : Math.max(0.2, keepFactor * 0.6);
          targetMarginLabel = formatPctBR(targetMargin * 100);
          suggestedFloorPrice = Math.min(baseP, Math.max(breakEvenPrice, cost / (keepFactor - targetMargin)));
        } else {
          suggestedFloorPrice = baseP * 0.85;
          targetMarginLabel = formatPctBR(keepFactor * 100);
        }
        const suggestedDiscPct = baseP > 0 ? Math.max(0, ((baseP - suggestedFloorPrice) / baseP) * 100) : 0;

        const price10 = baseP * 0.9;
        const net10 = price10 * keepFactor - cost;
        const margin10 = price10 > 0 ? (net10 / price10) * 100 : 0;
        const sales10 = safeCeilSales(profitGoal, net10);

        const price20 = baseP * 0.8;
        const net20 = price20 * keepFactor - cost;
        const margin20 = price20 > 0 ? (net20 / price20) * 100 : 0;
        const sales20 = safeCeilSales(profitGoal, net20);

        lines.push(`### Simulação de Desconto e Piso Seguro (${formatBRL(baseP)})`);
        lines.push(
          `- **Desconto máximo sem prejuízo (ponto de equilíbrio):** até **${formatPctBR(maxSafeDiscPct)}** (${formatBRL(maxSafeDiscReais)}), fechando no piso absoluto de **${formatBRL(breakEvenPrice)}**.`
        );
        lines.push(
          `- **Preço mínimo sugerido (margem saudável ~${targetMarginLabel}):** **${formatBRL(suggestedFloorPrice)}** (desconto máximo recomendado de **${formatPctBR(suggestedDiscPct)}**).`
        );
        lines.push(
          `- **Impacto com 10% de desconto (${formatBRL(price10)}):** lucro líquido cai para **${formatBRL(net10)} (${formatPctBR(margin10)})**${sales10 > 0 ? ` • exige **${sales10} venda(s)** para a meta` : ' • operação no prejuízo'}.`
        );
        lines.push(
          `- **Impacto com 20% de desconto (${formatBRL(price20)}):** lucro líquido cai para **${formatBRL(net20)} (${formatPctBR(margin20)})**${sales20 > 0 ? ` • exige **${sales20} venda(s)** para a meta` : ' • operação no prejuízo'}.`
        );
      }
    }

    lines.push(
      `- **Regra de Ouro:** Para manter saúde de caixa com ${formatPctBR(taxPct)} de imposto, mantenha a comissão entre **15% e ${Math.min(30, Math.max(15, Math.round(100 - taxPct - 45)))}%**, garantindo margem líquida positiva acima de **45%** por venda.`
    );
    return lines.join('\n');
  };

  const handleAskMike = async (customPrompt?: string) => {
    setIsLoadingAi(true);
    setAiLoadingLabel('Consultando Mike • Finanças...');
    setAiNotice(null);
    setAiAgentBadge('Mike • Finanças');
    const cleanQuestion = (customPrompt ?? aiQuestion).trim();

    // Sincroniza o snapshot com os inputs atuais para que o card e o Mike falem exatamente os mesmos números
    if (!isPersonalEnv && hasPendingSimulationChanges) {
      setSimSnapshot({
        price,
        cost,
        commissionPct: commPct,
        taxPct,
        profitGoal,
      });
    }

    const slowTimer = setTimeout(() => {
      setAiLoadingLabel('Aguardando resposta da IA (pode levar alguns segundos)...');
    }, 10000);

    try {
      const snapshot = AiConversationalService.collectActiveWorkspaceSnapshot(context.type);
      const contextSummary = isPersonalEnv
        ? `Ambiente Meu Trabalho (valores pré-calculados exatos — use apenas estes dados de Meu Trabalho, sem misturar com Empresa): Preço de Tabela ${formatBRL(tablePrice)}, Comissão ${formatPctBR(sellerCommRate * 100)} (bruta ${formatBRL(grossCommission)}), Desconto Máximo Autorizado ${formatPctBR(maxAuthDiscRate * 100)} (piso mínimo ${formatBRL(minAuthorizedClosingPrice)}), Desconto Pedido ${formatBRL(clientDiscReais)}, Preço de Fechamento ${formatBRL(finalClosingPrice)}, Comissão Líquida Após Desconto ${formatBRL(netCommissionAfterDiscount)}, Margem de Negociação Restante ${formatBRL(remainingMarginReais)} (${formatPctBR(remainingMarginPct)}), Status da Alçada: ${isPersonalDiscountAuthorized ? 'dentro da alçada' : 'abaixo do mínimo autorizado'}, Meta Mensal de Comissão ${formatBRL(commGoal)}, Vendas Necessárias ${salesNeededForCommissionGoal} venda(s).`
        : `Ambiente Minha Empresa (valores pré-calculados exatos — use estes números sem alterar a aritmética): Preço de Venda ${formatBRL(price)}, Custo ${formatBRL(cost)}, Comissão ${formatPctBR(commPct)} (${formatBRL(liveCommissionPerSale)}/venda), Imposto ${formatPctBR(taxPct)} (${formatBRL(liveTaxPerSale)}/venda • ${activeRegimeLabel}), Lucro Líquido por Venda ${formatBRL(liveNetProfitPerSale)}, Margem Líquida Real ${formatPctBR(liveNetMarginPct)}, Meta Mensal ${formatBRL(profitGoal)}, Vendas Necessárias ${liveRequiredSales} venda(s), Faturamento Necessário ${formatBRL(liveRequiredRevenue)}.`;

      const promptToSend = cleanQuestion
        ? `${cleanQuestion}\n\n[Dados exatos da calculadora: ${contextSummary}] Responda exclusivamente como Mike • Finanças de forma prática, mantendo consistência exata com os valores pré-calculados acima.`
        : `Analise os números pré-calculados da calculadora e recomende ajustes práticos de preço, comissão e margem:\n${contextSummary}`;

      const apiBase = getApiBaseUrl();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45000);
      let fallbackNotice = 'IA temporariamente indisponível — análise rápida local exibida abaixo.';

      try {
        const res = await fetchWithAuthRetry(`${apiBase}/api/ai/chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Workspace-Context': isPersonalEnv ? 'personal' : 'corporate',
          },
          signal: controller.signal,
          body: JSON.stringify({
            prompt: promptToSend.slice(0, 1500),
            agentId: 'finance-financial-controller',
            workspaceSnapshot: snapshot,
          }),
        });
        clearTimeout(timeout);

        if (res.ok) {
          const data = (await res.json()) as {
            text?: string;
            fallback?: boolean;
            agentUsed?: { badge?: string; name?: string; role?: string } | null;
            error?: string;
            message?: string;
          };
          if (data?.text && !data.fallback) {
            setAiNotice(null);
            setAiResponse(String(data.text));
            if (data?.agentUsed?.badge) {
              setAiAgentBadge(String(data.agentUsed.badge));
            }
            return;
          }
          if (data?.message) {
            fallbackNotice = `${data.message} Exibindo análise rápida local abaixo.`;
          }
        } else if (res.status === 429) {
          const errData = (await res.json().catch(() => ({}))) as { message?: string };
          fallbackNotice = errData.message
            ? `${errData.message} Exibindo análise rápida local abaixo.`
            : 'Limite diário de consultas de IA atingido — exibindo análise rápida local abaixo.';
        } else if (res.status === 503) {
          fallbackNotice = 'Servidor de IA temporariamente ocupado (503) — análise rápida local exibida abaixo.';
        }
      } catch (err: unknown) {
        clearTimeout(timeout);
        if (err instanceof Error && err.name === 'AbortError') {
          fallbackNotice = 'A consulta à IA excedeu o tempo limite — análise rápida local exibida abaixo.';
        }
      }

      // Contingência dinâmica do próprio Mike • Finanças com aviso transparente ao usuário
      setAiNotice(fallbackNotice);
      setAiResponse(buildDynamicMikeAnalysis(cleanQuestion));
    } finally {
      clearTimeout(slowTimer);
      setIsLoadingAi(false);
      setAiLoadingLabel('Consultando Mike • Finanças...');
    }
  };

  const cardStyle: React.CSSProperties = {
    backgroundColor: '#1C1E22',
    border: '1px solid #272C34',
    borderRadius: '14px',
    padding: '22px',
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 12px',
    borderRadius: '8px',
    border: '1px solid #2C333D',
    backgroundColor: '#121417',
    color: '#F8FAFC',
    fontSize: '14px',
    boxSizing: 'border-box',
    outline: 'none',
  };

  return (
    <div
      className="responsive-view-container"
      style={{
        flex: 1,
        padding: '24px',
        overflowY: 'auto',
        backgroundColor: '#121417',
        color: '#F8FAFC',
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
      }}
    >
      {/* Cabeçalho */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: '0 0 6px 0', fontSize: '24px', fontWeight: 700, color: '#F8FAFC' }}>
            {isPersonalEnv
              ? '💼 Simulador de Comissão, Meta & Desconto Estratégico'
              : '📊 Centro de Inteligência Financeira & Margem'}
          </h1>
          <p style={{ margin: 0, fontSize: '14px', color: '#94A3B8' }}>
            {isPersonalEnv
              ? 'Calcule sua comissão líquida, defina descontos estratégicos de fechamento e acompanhe sua meta mensal.'
              : 'Simule preço mínimo, margem líquida, limite seguro de desconto e metas com apoio direto do Mike • Finanças.'}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <input
            ref={financeFileInputRef}
            type="file"
            accept={DOCUMENT_IMPORT_ACCEPT}
            style={{ display: 'none' }}
            onChange={handleImportFinancialDoc}
          />
          <button
            type="button"
            disabled={isImportingDoc}
            onClick={() => financeFileInputRef.current?.click()}
            style={{
              padding: '7px 14px',
              borderRadius: '8px',
              border: '1px solid #3D5A73',
              backgroundColor: '#1E252F',
              color: '#F8FAFC',
              fontSize: '12px',
              fontWeight: 700,
              cursor: isImportingDoc ? 'wait' : 'pointer',
              opacity: isImportingDoc ? 0.72 : 1,
            }}
          >
            {isImportingDoc ? '⏳ Extraindo...' : '📄 Importar Nota/Planilha (IA)'}
          </button>
          {planBadgeLabel && (
            <span
              style={{
                padding: '6px 12px',
                borderRadius: '999px',
                backgroundColor: 'rgba(59, 91, 120, 0.25)',
                border: '1px solid #4A7296',
                fontSize: '12px',
                fontWeight: 700,
                color: '#F8FAFC',
              }}
            >
              {planBadgeLabel}
            </span>
          )}
        </div>
      </div>

      {importFeedback && (
        <div
          style={{
            padding: '12px 14px',
            borderRadius: '10px',
            fontSize: '13px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            backgroundColor:
              importFeedback.type === 'success'
                ? 'rgba(16, 185, 129, 0.14)'
                : importFeedback.type === 'error'
                ? 'rgba(225, 29, 72, 0.14)'
                : 'rgba(59, 91, 120, 0.2)',
            border:
              importFeedback.type === 'success'
                ? '1px solid #10B981'
                : importFeedback.type === 'error'
                ? '1px solid #E11D48'
                : '1px solid #4A7296',
            color: '#F8FAFC',
          }}
        >
          <span>{importFeedback.text}</span>
          {pendingImportedValue && !isPersonalEnv && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                onClick={() => applyImportedValue('price')}
                style={{
                  padding: '7px 14px',
                  borderRadius: '7px',
                  border: '1px solid #60A5FA',
                  backgroundColor: '#2563EB',
                  color: '#FFFFFF',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Usar como Preço de Venda ({formatBRL(pendingImportedValue.value)})
              </button>
              <button
                type="button"
                onClick={() => applyImportedValue('cost')}
                style={{
                  padding: '7px 14px',
                  borderRadius: '7px',
                  border: '1px solid #34D399',
                  backgroundColor: '#059669',
                  color: '#FFFFFF',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Usar como Custo ({formatBRL(pendingImportedValue.value)})
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingImportedValue(null);
                  setImportFeedback(null);
                }}
                style={{
                  padding: '7px 12px',
                  borderRadius: '7px',
                  border: '1px solid #334155',
                  backgroundColor: 'transparent',
                  color: '#CBD5E1',
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
              >
                Cancelar
              </button>
            </div>
          )}
        </div>
      )}

      {/* Grid Principal: Calculadora + Resultados */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '18px' }}>
        {isPersonalEnv ? (
          <>
            {/* Parâmetros: Meu Trabalho */}
            <div style={cardStyle}>
              <h2 style={{ margin: '0 0 16px 0', fontSize: '16px', fontWeight: 700 }}>
                Parâmetros da Negociação & Comissão
              </h2>
              <div className="responsive-two-col-grid">
                <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  Valor da Venda / Tabela (R$)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Ex: 5000"
                    value={saleTablePrice}
                    onChange={(e) => setSaleTablePrice(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  Sua Comissão (%)
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    placeholder="Ex: 10"
                    value={personalCommissionPct}
                    onChange={(e) => setPersonalCommissionPct(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  Desconto Máximo Autorizado (%)
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    placeholder="Ex: 15"
                    value={maxAuthorizedDiscountPct}
                    onChange={(e) => setMaxAuthorizedDiscountPct(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  Desconto Pedido pelo Cliente (R$)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Ex: 300"
                    value={clientRequestedDiscount}
                    onChange={(e) => setClientRequestedDiscount(e.target.value)}
                    style={inputStyle}
                  />
                </label>
              </div>
            </div>

            {/* Diagnóstico em Tempo Real: Meu Trabalho */}
            <div style={cardStyle}>
              <h2 style={{ margin: '0 0 16px 0', fontSize: '16px', fontWeight: 700 }}>
                Diagnóstico de Fechamento & Comissão
              </h2>
              <div className="responsive-two-col-grid" style={{ marginBottom: '14px' }}>
                <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '12px' }}>
                  <div style={{ fontSize: '11px', color: '#94A3B8' }}>Preço Mínimo de Fechamento Autorizado (R$)</div>
                  <div style={{ fontSize: '20px', fontWeight: 800, color: '#F8FAFC', marginTop: '4px' }}>
                    {formatBRL(minAuthorizedClosingPrice)}
                  </div>
                </div>
                <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '12px' }}>
                  <div style={{ fontSize: '11px', color: '#94A3B8' }}>Sua Comissão Bruta (R$)</div>
                  <div style={{ fontSize: '20px', fontWeight: 800, color: '#60A5FA', marginTop: '4px' }}>
                    {formatBRL(grossCommission)}
                  </div>
                </div>
                <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '12px' }}>
                  <div style={{ fontSize: '11px', color: '#94A3B8' }}>Sua Comissão Líquida Após Desconto (R$)</div>
                  <div
                    style={{
                      fontSize: '18px',
                      fontWeight: 700,
                      color: netCommissionAfterDiscount > 0 ? '#10B981' : '#94A3B8',
                      marginTop: '4px',
                    }}
                  >
                    {formatBRL(netCommissionAfterDiscount)}
                  </div>
                </div>
                <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '12px' }}>
                  <div style={{ fontSize: '11px', color: '#94A3B8' }}>Margem de Negociação Restante (R$ e %)</div>
                  <div
                    style={{
                      fontSize: '18px',
                      fontWeight: 700,
                      color: isPersonalDiscountAuthorized ? '#4A7296' : '#EF4444',
                      marginTop: '4px',
                    }}
                  >
                    {formatBRL(remainingMarginReais)} ({formatPctBR(remainingMarginPct)})
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={handleCalculateStrategicDiscount}
                style={{
                  width: '100%',
                  padding: '11px 16px',
                  borderRadius: '10px',
                  border: '1px solid #4A7296',
                  backgroundColor: '#2C4863',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: '13px',
                  cursor: 'pointer',
                  marginBottom: '8px',
                }}
              >
                Calcular Desconto Estratégico de Fechamento
              </button>
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '12px' }}>
                <button
                  type="button"
                  onClick={handleClearSimulation}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: '4px 8px',
                    color: '#94A3B8',
                    fontSize: '12px',
                    cursor: 'pointer',
                    textDecoration: 'underline',
                  }}
                >
                  Limpar simulação
                </button>
              </div>

              {strategicSuggestion && (
                <div
                  style={{
                    padding: '12px',
                    borderRadius: '10px',
                    backgroundColor: 'rgba(16, 185, 129, 0.1)',
                    border: '1px solid rgba(16, 185, 129, 0.45)',
                    color: '#D1FAE5',
                    fontSize: '13px',
                    lineHeight: 1.55,
                    marginBottom: '12px',
                  }}
                >
                  <strong style={{ display: 'block', marginBottom: '4px', color: '#6EE7B7' }}>
                    Sugestão Estratégica de Fechamento
                  </strong>
                  {strategicSuggestion.message}
                </div>
              )}

              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  backgroundColor:
                    tablePrice === 0
                      ? 'rgba(59, 91, 120, 0.14)'
                      : isPersonalDiscountAuthorized
                      ? 'rgba(16, 185, 129, 0.12)'
                      : 'rgba(239, 68, 68, 0.14)',
                  border:
                    tablePrice === 0
                      ? '1px solid #3B5B78'
                      : isPersonalDiscountAuthorized
                      ? '1px solid #10B981'
                      : '1px solid #EF4444',
                  color:
                    tablePrice === 0
                      ? '#CBD5E1'
                      : isPersonalDiscountAuthorized
                      ? '#A7F3D0'
                      : '#FECACA',
                }}
              >
                {tablePrice === 0
                  ? 'Informe o valor da venda, sua comissão e o teto de desconto autorizado para simular o fechamento.'
                  : isPersonalDiscountAuthorized
                  ? `✓ Negociação dentro da alçada: fechando em ${formatBRL(finalClosingPrice)}, sua comissão líquida fica em ${formatBRL(netCommissionAfterDiscount)}.`
                  : `⚠️ Atenção: o desconto pedido (${formatBRL(clientDiscReais)}) deixa o valor em ${formatBRL(finalClosingPrice)}, abaixo do mínimo autorizado (${formatBRL(minAuthorizedClosingPrice)}).`}
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Calculadora Limpa (5 campos essenciais): Minha Empresa */}
            <div style={cardStyle}>
              <h2 style={{ margin: '0 0 16px 0', fontSize: '16px', fontWeight: 700 }}>
                Calculadora Comercial & Margem
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '12px' }}>
                <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  Preço de Venda (R$)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Ex: 119.99"
                    value={currentPrice}
                    onChange={(e) => setCurrentPrice(e.target.value)}
                    style={inputStyle}
                  />
                </label>

                <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  Custo do Produto / Serviço (R$)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0"
                    value={unitCost}
                    onChange={(e) => setUnitCost(e.target.value)}
                    style={inputStyle}
                  />
                </label>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                    Comissão do Funcionário (%)
                    <input
                      type="number"
                      min="0"
                      max="80"
                      step="0.5"
                      placeholder="Ex: 20"
                      value={commissionPercent}
                      onChange={(e) => setCommissionPercent(e.target.value)}
                      style={inputStyle}
                    />
                  </label>
                  <span style={{ fontSize: '11.5px', color: '#93C5FD', fontWeight: 600 }}>
                    Repasse por venda: {formatBRL(liveCommissionPerSale)}
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                    Imposto (%)
                    <input
                      type="number"
                      min="0"
                      max="80"
                      step="0.01"
                      placeholder="Ex: 6"
                      value={taxPercent}
                      onChange={(e) => {
                        setTaxManuallyEdited(true);
                        setTaxPercent(e.target.value);
                      }}
                      style={inputStyle}
                    />
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '11px', color: '#64748B' }}>
                      Padrão do Perfil: {activeRegimeLabel}
                    </span>
                    {taxManuallyEdited && (
                      <button
                        type="button"
                        onClick={() => {
                          const defaultTax = loadDefaultTaxFromProfile();
                          setTaxManuallyEdited(false);
                          setTaxPercent(defaultTax);
                          setSimSnapshot((prev) => ({
                            ...prev,
                            taxPct: Math.max(0, Math.min(80, parseLocalizedNumber(defaultTax))),
                          }));
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          color: '#93C5FD',
                          fontSize: '11px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          textDecoration: 'underline',
                        }}
                      >
                        Usar padrão do perfil
                      </button>
                    )}
                  </div>
                  {activeProfile.taxRegime === 'cnpj_tecnico' && (() => {
                    const cnpjTecInfo = getCnpjTecnicoRateByProfession(activeProfile.profession, activeProfile.segment);
                    return (
                      <span style={{ fontSize: '11px', color: '#93C5FD', lineHeight: 1.4 }}>
                        Estimativa nominal 2027 (CBS/IBS) para {cnpjTecInfo.reductionLabel} (~{formatPctBR(cnpjTecInfo.ratePct, cnpjTecInfo.ratePct % 1 === 0 ? 1 : 2)}) — ajuste manualmente se desejar. Não é DAS fixo; IRPF e INSS continuam no CPF.
                      </span>
                    );
                  })()}
                  {activeProfile.taxRegime === 'mei' && (
                    <span style={{ fontSize: '11px', color: '#93C5FD', lineHeight: 1.4 }}>
                      MEI paga guia fixa mensal (DAS) — não incide % automático por venda.
                    </span>
                  )}
                </div>

                <label style={{ gridColumn: '1 / -1', fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  Meta de Lucro Líquido no Mês (R$)
                  <input
                    type="number"
                    min="0"
                    step="10"
                    placeholder="Ex: 1000"
                    value={monthlyProfitGoal}
                    onChange={(e) => setMonthlyProfitGoal(e.target.value)}
                    style={inputStyle}
                  />
                </label>
              </div>

              {isLivePercentSumOverLimit && (
                <div
                  style={{
                    marginTop: '12px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    backgroundColor: 'rgba(239, 68, 68, 0.14)',
                    border: '1px solid #EF4444',
                    color: '#FECACA',
                    fontSize: '12.5px',
                    fontWeight: 600,
                  }}
                >
                  ⚠️ Atenção: Comissão ({formatPctBR(commPct)}) + Imposto ({formatPctBR(taxPct)}) soma {formatPctBR(commPct + taxPct)}, atingindo ou ultrapassando 100% do valor da venda.
                </div>
              )}

              {hasSimulated && hasPendingSimulationChanges && (
                <div
                  style={{
                    marginTop: '12px',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    backgroundColor: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.45)',
                    color: '#FDE68A',
                    fontSize: '12px',
                    fontWeight: 600,
                  }}
                >
                  Alterações pendentes — clique em Calcular e Simular
                </div>
              )}

              <button
                type="button"
                onClick={handleSimulateCorporate}
                style={{
                  marginTop: '16px',
                  width: '100%',
                  padding: '12px 18px',
                  borderRadius: '10px',
                  border: '1px solid #4A7296',
                  backgroundColor: '#2C4863',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Calcular e Simular
              </button>
              <div style={{ display: 'flex', justifyContent: 'center', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={handleClearSimulation}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: '4px 8px',
                    color: '#94A3B8',
                    fontSize: '12px',
                    cursor: 'pointer',
                    textDecoration: 'underline',
                  }}
                >
                  Limpar simulação
                </button>
              </div>
            </div>

            {/* Cards de Resultado: Minha Empresa */}
            <div style={cardStyle}>
              <h2 style={{ margin: '0 0 16px 0', fontSize: '16px', fontWeight: 700 }}>
                Resultado da Simulação
              </h2>
              {!hasSimulated ? (
                <div
                  style={{
                    backgroundColor: '#121417',
                    border: '1px dashed #334155',
                    borderRadius: '12px',
                    padding: '32px 20px',
                    textAlign: 'center',
                    color: '#94A3B8',
                    fontSize: '14px',
                    lineHeight: 1.6,
                  }}
                >
                  Preencha os valores ao lado e clique em <strong style={{ color: '#F8FAFC' }}>Calcular e Simular</strong> para ver seu lucro líquido, comissão e meta de vendas.
                </div>
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '12px', marginBottom: '14px' }}>
                    <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '14px' }}>
                      <div style={{ fontSize: '12px', color: '#94A3B8' }}>Lucro Líquido por Venda (R$)</div>
                      <div style={{ fontSize: '24px', fontWeight: 800, color: simNetProfitPerSale >= 0 ? '#10B981' : '#EF4444', marginTop: '4px' }}>
                        {formatBRL(simNetProfitPerSale)}
                      </div>
                      <div style={{ fontSize: '12px', color: '#94A3B8', marginTop: '2px' }}>
                        Margem líquida real: {formatPctBR(simNetMarginPct)} • Imposto: {formatBRL(simTaxReais)} ({formatPctBR(simSnapshot.taxPct)})
                      </div>
                    </div>

                    <div className="responsive-two-col-grid">
                      <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '14px' }}>
                        <div style={{ fontSize: '12px', color: '#94A3B8' }}>Comissão por Venda (R$)</div>
                        <div style={{ fontSize: '20px', fontWeight: 800, color: '#93C5FD', marginTop: '4px' }}>
                          {formatBRL(simCommissionReais)}
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '2px' }}>
                          {formatPctBR(simSnapshot.commissionPct)} sobre {formatBRL(simSnapshot.price)}
                        </div>
                      </div>

                      <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '14px' }}>
                        <div style={{ fontSize: '12px', color: '#94A3B8' }}>Vendas Necessárias no Mês</div>
                        <div style={{ fontSize: '20px', fontWeight: 800, color: '#F8FAFC', marginTop: '4px' }}>
                          {simRequiredSales} venda(s)
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '2px' }}>
                          Faturamento: {formatBRL(simRequiredRevenue)}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: '8px',
                      fontSize: '13px',
                      backgroundColor: simNetProfitPerSale > 0 ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.14)',
                      border: `1px solid ${simNetProfitPerSale > 0 ? '#10B981' : '#EF4444'}`,
                      color: simNetProfitPerSale > 0 ? '#A7F3D0' : '#FECACA',
                    }}
                  >
                    {isSimPercentSumOverLimit
                      ? `⚠️ Atenção: Comissão (${formatPctBR(simSnapshot.commissionPct)}) + Imposto (${formatPctBR(simSnapshot.taxPct)}) soma ${formatPctBR(simSnapshot.commissionPct + simSnapshot.taxPct)} (≥ 100% da venda). Reduza os percentuais.`
                      : simNetProfitPerSale > 0
                      ? `✓ Operação saudável: após ${formatPctBR(simSnapshot.taxPct)} de imposto e ${formatPctBR(simSnapshot.commissionPct)} de comissão, sobram ${formatBRL(simNetProfitPerSale)} limpos por venda.`
                      : `⚠️ Atenção: com os percentuais atuais, a operação não gera lucro líquido por venda. Revise preço, comissão ou custo.`}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* Simulador de Meta (Meu Trabalho) + Consultoria Mike • Finanças */}
      <div style={{ display: 'grid', gridTemplateColumns: isPersonalEnv ? 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))' : '1fr', gap: '18px' }}>
        {isPersonalEnv && (
          <div style={cardStyle}>
            <h2 style={{ margin: '0 0 12px 0', fontSize: '16px', fontWeight: 700 }}>
              Simulador de Meta de Comissão Mensal
            </h2>
            <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px' }}>
              Meta de Comissão Líquida no Mês (R$)
              <input
                type="number"
                min="0"
                step="100"
                placeholder="Ex: 8000"
                value={monthlyCommissionGoal}
                onChange={(e) => setMonthlyCommissionGoal(e.target.value)}
                style={inputStyle}
              />
            </label>
            <div style={{ fontSize: '14px', color: '#CBD5E1', lineHeight: 1.7 }}>
              <div>
                Vendas necessárias para bater a meta:{' '}
                <strong style={{ color: '#F8FAFC' }}>{salesNeededForCommissionGoal} venda(s)</strong>
              </div>
              <div>
                Volume total em vendas necessário:{' '}
                <strong style={{ color: '#4A7296' }}>
                  {formatBRL(salesNeededForCommissionGoal * finalClosingPrice)}
                </strong>
              </div>
            </div>
          </div>
        )}

        <div style={cardStyle}>
          <h2 style={{ margin: '0 0 10px 0', fontSize: '16px', fontWeight: 700 }}>
            Consultoria IA ({aiAgentBadge})
          </h2>
          <p style={{ margin: '0 0 12px 0', fontSize: '13px', color: '#94A3B8' }}>
            Pergunte sobre preços (ex: planos de R$ 39,99 e R$ 119,99), comissão e impostos para o Mike • Finanças calcular quanto repassar e quanto sobra limpo.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '12px' }}>
            <input
              type="text"
              value={aiQuestion}
              onChange={(e) => setAiQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isLoadingAi) {
                  e.preventDefault();
                  void handleAskMike(aiQuestion.trim() || undefined);
                }
              }}
              placeholder="Ex: Tenho planos de R$ 39,99 e R$ 119,99, quanto dar de comissão?"
              style={{ ...inputStyle, width: '100%' }}
            />
            <button
              type="button"
              disabled={isLoadingAi}
              onClick={() => handleAskMike(aiQuestion.trim() || undefined)}
              style={{
                width: '100%',
                padding: '11px 18px',
                borderRadius: '8px',
                border: '1px solid #4A7296',
                backgroundColor: '#2C4863',
                color: '#FFFFFF',
                fontWeight: 700,
                fontSize: '13.5px',
                cursor: isLoadingAi ? 'wait' : 'pointer',
              }}
            >
              {isLoadingAi ? aiLoadingLabel : 'Analisar com Mike • Finanças'}
            </button>
          </div>
          {aiNotice && (
            <div
              role="alert"
              style={{
                marginBottom: '10px',
                padding: '10px 12px',
                borderRadius: '8px',
                backgroundColor: 'rgba(245, 158, 11, 0.14)',
                border: '1px solid rgba(245, 158, 11, 0.5)',
                color: '#FDE68A',
                fontSize: '12.5px',
                fontWeight: 500,
              }}
            >
              ⚠️ {aiNotice}
            </div>
          )}
          {aiResponse && (
            <div
              style={{
                backgroundColor: '#121417',
                border: '1px solid #3B5B78',
                borderRadius: '10px',
                padding: '14px',
                fontSize: '13.5px',
                lineHeight: 1.65,
                color: '#E2E8F0',
              }}
            >
              {renderFormattedMarkdown(aiResponse)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
