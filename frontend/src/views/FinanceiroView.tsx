import React, { useEffect, useRef, useState } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import { AiConversationalService } from '../services/ai-conversational-service';
import { AppStorage, TAX_REGIME_OPTIONS } from '../services/app-storage';
import { fetchWithAuthRetry } from '../services/firebase-client';
import { getApiBaseUrl } from '../services/user-plan-service';
import { formatBRL } from '../utils/formatters';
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
    return typeof profile.defaultTaxRate === 'number' ? String(profile.defaultTaxRate) : '0';
  };

  const initialSim = AppStorage.getFinancialSim(context.type);

  // === Estado: Minha Empresa (CORPORATE - 5 campos essenciais) ===
  const [currentPrice, setCurrentPrice] = useState<string>(() => initialSim.currentPrice || '119.99');
  const [unitCost, setUnitCost] = useState<string>(() => initialSim.unitCost || '0');
  const [commissionPercent, setCommissionPercent] = useState<string>(() => initialSim.commissionPercent || '20');
  const [taxPercent, setTaxPercent] = useState<string>(() => initialSim.taxPercent || loadDefaultTaxFromProfile());
  const [monthlyProfitGoal, setMonthlyProfitGoal] = useState<string>(() => initialSim.monthlyProfitGoal || '1000');

  const [simSnapshot, setSimSnapshot] = useState(() => ({
    price: Math.max(0, Number(initialSim.currentPrice || '119.99') || 0),
    cost: Math.max(0, Number(initialSim.unitCost || '0') || 0),
    commissionPct: Math.max(0, Math.min(80, Number(initialSim.commissionPercent || '20') || 0)),
    taxPct: Math.max(0, Math.min(80, Number(initialSim.taxPercent || loadDefaultTaxFromProfile()) || 0)),
    profitGoal: Math.max(0, Number(initialSim.monthlyProfitGoal || '1000') || 0),
  }));

  // === Estado: Meu Trabalho (PERSONAL) ===
  const [saleTablePrice, setSaleTablePrice] = useState<string>(() => initialSim.saleTablePrice || '0');
  const [personalCommissionPct, setPersonalCommissionPct] = useState<string>(() => initialSim.personalCommissionPct || '0');
  const [maxAuthorizedDiscountPct, setMaxAuthorizedDiscountPct] = useState<string>(() => initialSim.maxAuthorizedDiscountPct || '0');
  const [clientRequestedDiscount, setClientRequestedDiscount] = useState<string>(() => initialSim.clientRequestedDiscount || '0');
  const [monthlyCommissionGoal, setMonthlyCommissionGoal] = useState<string>(() => initialSim.monthlyCommissionGoal || '0');

  useEffect(() => {
    const saved = AppStorage.getFinancialSim(context.type);
    const nextTax = saved.taxPercent || loadDefaultTaxFromProfile();
    const nextPrice = saved.currentPrice || '119.99';
    const nextCost = saved.unitCost || '0';
    const nextComm = saved.commissionPercent || '20';
    const nextGoal = saved.monthlyProfitGoal || '1000';

    setCurrentPrice(nextPrice);
    setUnitCost(nextCost);
    setCommissionPercent(nextComm);
    setTaxPercent(nextTax);
    setMonthlyProfitGoal(nextGoal);
    setSimSnapshot({
      price: Math.max(0, Number(nextPrice) || 0),
      cost: Math.max(0, Number(nextCost) || 0),
      commissionPct: Math.max(0, Math.min(80, Number(nextComm) || 0)),
      taxPct: Math.max(0, Math.min(80, Number(nextTax) || 0)),
      profitGoal: Math.max(0, Number(nextGoal) || 0),
    });

    setSaleTablePrice(saved.saleTablePrice || '0');
    setPersonalCommissionPct(saved.personalCommissionPct || '0');
    setMaxAuthorizedDiscountPct(saved.maxAuthorizedDiscountPct || '0');
    setClientRequestedDiscount(saved.clientRequestedDiscount || '0');
    setMonthlyCommissionGoal(saved.monthlyCommissionGoal || '0');
  }, [context.type]);

  useEffect(() => {
    const timer = setTimeout(() => {
      AppStorage.saveFinancialSim(context.type, {
        currentPrice,
        unitCost,
        commissionPercent,
        taxPercent,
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
    currentPrice,
    unitCost,
    commissionPercent,
    taxPercent,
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
  const [aiAgentBadge, setAiAgentBadge] = useState<string>('Mike • Finanças');
  const [isLoadingAi, setIsLoadingAi] = useState<boolean>(false);
  const [isImportingDoc, setIsImportingDoc] = useState<boolean>(false);
  const [importFeedback, setImportFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const financeFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleImportFinancialDoc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsImportingDoc(true);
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
        const valStr = resolvedValue.toFixed(2);
        if (isPersonalEnv) {
          setSaleTablePrice(valStr);
        } else {
          setCurrentPrice(valStr);
          setSimSnapshot((prev) => ({ ...prev, price: resolvedValue }));
        }
        setImportFeedback({
          type: 'success',
          text: `✓ Valor ${formatBRL(resolvedValue)} importado${ext.issuer_name ? ` (${ext.issuer_name})` : ''} para a calculadora!`,
        });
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

  const activeProfile = AppStorage.getProfile(context.type);
  const activeRegimeLabel =
    TAX_REGIME_OPTIONS.find((r) => r.id === activeProfile.taxRegime)?.label || 'Não definido (0%)';

  // Cálculos ao vivo dos inputs + snapshot confirmado em "Calcular e Simular"
  const price = Math.max(0, Number(currentPrice) || 0);
  const cost = Math.max(0, Number(unitCost) || 0);
  const commPct = Math.max(0, Math.min(80, Number(commissionPercent) || 0));
  const taxPct = Math.max(0, Math.min(80, Number(taxPercent) || 0));
  const profitGoal = Math.max(0, Number(monthlyProfitGoal) || 0);
  const liveCommissionPerSale = price * (commPct / 100);

  const handleSimulateCorporate = () => {
    setSimSnapshot({
      price,
      cost,
      commissionPct: commPct,
      taxPct,
      profitGoal,
    });
  };

  const simCommissionReais = simSnapshot.price * (simSnapshot.commissionPct / 100);
  const simTaxReais = simSnapshot.price * (simSnapshot.taxPct / 100);
  const simNetProfitPerSale = simSnapshot.price - simSnapshot.cost - simCommissionReais - simTaxReais;
  const simNetMarginPct = simSnapshot.price > 0 ? (simNetProfitPerSale / simSnapshot.price) * 100 : 0;
  const simRequiredSales =
    simNetProfitPerSale > 0 ? Math.ceil(simSnapshot.profitGoal / simNetProfitPerSale) : 0;
  const simRequiredRevenue = simRequiredSales * simSnapshot.price;

  // Cálculos: Meu Trabalho (Comissão & Desconto Estratégico)
  const tablePrice = Math.max(0, Number(saleTablePrice) || 0);
  const sellerCommRate = Math.max(0, Math.min(100, Number(personalCommissionPct) || 0)) / 100;
  const maxAuthDiscRate = Math.max(0, Math.min(100, Number(maxAuthorizedDiscountPct) || 0)) / 100;
  const clientDiscReais = Math.max(0, Number(clientRequestedDiscount) || 0);
  const commGoal = Math.max(0, Number(monthlyCommissionGoal) || 0);

  const minAuthorizedClosingPrice = tablePrice * (1 - maxAuthDiscRate);
  const grossCommission = tablePrice * sellerCommRate;
  const finalClosingPrice = Math.max(0, tablePrice - clientDiscReais);
  const netCommissionAfterDiscount = finalClosingPrice * sellerCommRate;
  const maxAllowedDiscountReais = tablePrice * maxAuthDiscRate;
  const remainingMarginReais = Math.max(0, finalClosingPrice - minAuthorizedClosingPrice);
  const remainingMarginPct = tablePrice > 0 ? (remainingMarginReais / tablePrice) * 100 : 0;
  const isPersonalDiscountAuthorized = finalClosingPrice >= minAuthorizedClosingPrice && tablePrice > 0;
  const salesNeededForCommissionGoal =
    netCommissionAfterDiscount > 0 ? Math.ceil(commGoal / netCommissionAfterDiscount) : 0;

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
        : `Ofereça um desconto estratégico de ${formatBRL(suggestedDiscReais)} (${suggestedDiscPct.toFixed(1)}%), fechando em ${formatBRL(suggestedFinalPrice)}. Assim você atende o cliente dentro da alçada, garante ${formatBRL(preservedComm)} de comissão líquida e preserva ${formatBRL(Math.max(0, savedComparedToFloor))} extras acima do piso mínimo.`;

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
        `- **Preço de Tabela:** ${formatBRL(tablePrice)} | **Comissão:** ${personalCommissionPct}% (${formatBRL(grossCommission)})`,
        `- **Fechamento com Desconto:** ${formatBRL(finalClosingPrice)} | **Sua Comissão Líquida:** ${formatBRL(netCommissionAfterDiscount)}`,
        `- **Meta Mensal:** ${formatBRL(commGoal)} (${salesNeededForCommissionGoal} venda(s) necessária(s))`,
        questionText
          ? `- **Resposta à sua pergunta:** "${questionText}" — preserve seu piso mínimo de ${formatBRL(minAuthorizedClosingPrice)} e ancore valor em entrega e prazo antes de ceder desconto.`
          : `- **Recomendação:** Defenda o valor cheio de ${formatBRL(tablePrice)} e só use até ${maxAuthorizedDiscountPct}% de desconto em último caso.`,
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
      `Considerando **Imposto de ${taxPct}%** (${activeRegimeLabel}), **Custo de ${formatBRL(cost)}** e **${hasCommissionIntent ? 'Comissão sugerida' : 'Comissão'} de ${effectiveCommPct}%**${collaboratorName ? ` para **${collaboratorName}**` : ''}:`,
    ];

    targetPrices.forEach((p, idx) => {
      const commVal = p * (effectiveCommPct / 100);
      const taxVal = p * (taxPct / 100);
      const netVal = p - cost - commVal - taxVal;
      const netPct = p > 0 ? (netVal / p) * 100 : 0;
      const salesGoal = netVal > 0 && profitGoal > 0 ? Math.ceil(profitGoal / netVal) : 0;
      const isCalcFallback = uniqueMentioned.length > 0 && Math.abs(p - price) < 0.01 && !uniqueMentioned.includes(p);

      lines.push(
        `- **${isCalcFallback ? 'Cenário da Calculadora' : `Plano/Valor ${targetPrices.length > 1 ? idx + 1 : 'Atual'}`} (${formatBRL(p)}):** Repasse para ${collaboratorName || 'o colaborador'} = **${effectiveCommPct}% (${formatBRL(commVal)})** | Imposto = **${formatBRL(taxVal)}** | Lucro líquido limpo = **${formatBRL(netVal)} (${netPct.toFixed(1)}%)**${salesGoal > 0 ? ` • **${salesGoal} venda(s)** para bater ${formatBRL(profitGoal)}` : ''}`
      );
    });

    lines.push(
      `- **Regra de Ouro:** Para manter saúde de caixa com ${taxPct}% de imposto, mantenha a comissão entre **15% e ${Math.min(30, Math.max(15, Math.round(100 - taxPct - 45)))}%**, garantindo margem líquida positiva acima de **45%** por venda.`
    );
    return lines.join('\n');
  };

  const handleAskMike = async (customPrompt?: string) => {
    setIsLoadingAi(true);
    setAiAgentBadge('Mike • Finanças');
    const cleanQuestion = (customPrompt ?? aiQuestion).trim();

    try {
      const snapshot = AiConversationalService.collectActiveWorkspaceSnapshot(context.type);
      const contextSummary = isPersonalEnv
        ? `Ambiente Meu Trabalho: valor de tabela ${formatBRL(tablePrice)}, comissão ${personalCommissionPct}%, desconto máximo ${maxAuthorizedDiscountPct}%, desconto pedido ${formatBRL(clientDiscReais)}, meta ${formatBRL(commGoal)}.`
        : `Ambiente Minha Empresa (Centro de Inteligência): Preço de Venda ${formatBRL(price)}, Custo ${formatBRL(cost)}, Comissão do Funcionário ${commPct}% (${formatBRL(liveCommissionPerSale)} por venda), Imposto ${taxPct}% (${activeRegimeLabel}), Meta de Lucro Líquido Mensal ${formatBRL(profitGoal)}, Lucro Líquido por Venda ${formatBRL(price - cost - liveCommissionPerSale - price * (taxPct / 100))}.`;

      const promptToSend = cleanQuestion
        ? `${cleanQuestion}\n\n[Dados atuais da calculadora: ${contextSummary}] Responda exclusivamente como Mike • Finanças de forma prática, calculando individualmente cada valor citado (mesmo sem R$), com comissão em % e R$, imposto, lucro líquido limpo e vendas para a meta.`
        : `Analise os números atuais da calculadora e diga quanto dar de comissão (% e R$), quanto vai de imposto e quanto sobra limpo para a empresa:\n${contextSummary}`;

      const apiBase = getApiBaseUrl();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 16000);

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
          const data = (await res.json()) as { text?: string; fallback?: boolean; agentUsed?: { badge?: string; name?: string; role?: string } | null; error?: string; message?: string };
          if (data?.text && !data.fallback) {
            setAiResponse(String(data.text));
            if (data?.agentUsed?.badge) {
              setAiAgentBadge(String(data.agentUsed.badge));
            }
            return;
          }
        }
      } catch {
        clearTimeout(timeout);
      }

      // Contingência dinâmica do próprio Mike • Finanças (nunca retorna template estático da Lana)
      setAiResponse(buildDynamicMikeAnalysis(cleanQuestion));
    } finally {
      setIsLoadingAi(false);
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
            {isPersonalEnv ? 'Ambiente: Meu Trabalho' : 'Plano Completo Vitalício Ativo'}
          </span>
        </div>
      </div>

      {importFeedback && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: '10px',
            fontSize: '13px',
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
          {importFeedback.text}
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
                    {formatBRL(remainingMarginReais)} ({remainingMarginPct.toFixed(1)}%)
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
                  marginBottom: '12px',
                }}
              >
                Calcular Desconto Estratégico de Fechamento
              </button>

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
                      onChange={(e) => setTaxPercent(e.target.value)}
                      style={inputStyle}
                    />
                  </label>
                  <span style={{ fontSize: '11px', color: '#64748B' }}>
                    Padrão do Perfil: {activeRegimeLabel}
                  </span>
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
            </div>

            {/* Cards de Resultado: Minha Empresa */}
            <div style={cardStyle}>
              <h2 style={{ margin: '0 0 16px 0', fontSize: '16px', fontWeight: 700 }}>
                Resultado da Simulação
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '12px', marginBottom: '14px' }}>
                <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '14px' }}>
                  <div style={{ fontSize: '12px', color: '#94A3B8' }}>Lucro Líquido por Venda (R$)</div>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: simNetProfitPerSale >= 0 ? '#10B981' : '#EF4444', marginTop: '4px' }}>
                    {formatBRL(simNetProfitPerSale)}
                  </div>
                  <div style={{ fontSize: '12px', color: '#94A3B8', marginTop: '2px' }}>
                    Margem líquida real: {simNetMarginPct.toFixed(1)}% • Imposto: {formatBRL(simTaxReais)} ({simSnapshot.taxPct}%)
                  </div>
                </div>

                <div className="responsive-two-col-grid">
                  <div style={{ backgroundColor: '#121417', border: '1px solid #272C34', borderRadius: '10px', padding: '14px' }}>
                    <div style={{ fontSize: '12px', color: '#94A3B8' }}>Comissão por Venda (R$)</div>
                    <div style={{ fontSize: '20px', fontWeight: 800, color: '#93C5FD', marginTop: '4px' }}>
                      {formatBRL(simCommissionReais)}
                    </div>
                    <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '2px' }}>
                      {simSnapshot.commissionPct}% sobre {formatBRL(simSnapshot.price)}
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
                {simNetProfitPerSale > 0
                  ? `✓ Operação saudável: após ${simSnapshot.taxPct}% de imposto e ${simSnapshot.commissionPct}% de comissão, sobram ${formatBRL(simNetProfitPerSale)} limpos por venda.`
                  : `⚠️ Atenção: com os percentuais atuais, a operação não gera lucro líquido por venda. Revise preço, comissão ou custo.`}
              </div>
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
              {isLoadingAi ? 'Analisando...' : 'Analisar com Mike • Finanças'}
            </button>
          </div>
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
