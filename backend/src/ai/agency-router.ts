import fs from 'node:fs';
import path from 'node:path';

export type AgencyCategory = 'sales' | 'marketing' | 'paid-media' | 'finance' | 'strategy';

export interface AgencyAgentDefinition {
  id: string;
  category: AgencyCategory;
  categoryLabel: string;
  displayName: string;
  badge: string;
  name: string;
  description: string;
  emoji: string;
  instructions: string;
  filePath: string;
}

export const CATEGORY_PERSONA_MAP: Record<
  AgencyCategory,
  { displayName: string; badge: string; label: string; emoji: string }
> = {
  sales: { displayName: 'Lana', badge: 'Lana • Vendas', label: 'Vendas', emoji: '💼' },
  marketing: { displayName: 'Clowe', badge: 'Clowe • Marketing', label: 'Marketing', emoji: '📣' },
  'paid-media': { displayName: 'Lois', badge: 'Lois • Anúncios', label: 'Anúncios', emoji: '🎯' },
  finance: { displayName: 'Mike', badge: 'Mike • Finanças', label: 'Finanças', emoji: '💰' },
  strategy: { displayName: 'Lex', badge: 'Lex • Estratégia', label: 'Estratégia', emoji: '♟️' },
};

const ALLOWED_CATEGORIES: Array<{ dir: AgencyCategory; label: string }> = [
  { dir: 'sales', label: 'Vendas' },
  { dir: 'marketing', label: 'Marketing' },
  { dir: 'paid-media', label: 'Anúncios' },
  { dir: 'finance', label: 'Finanças' },
  { dir: 'strategy', label: 'Estratégia' },
];

const CATEGORY_KEYWORDS: Record<AgencyCategory, string[]> = {
  'paid-media': [
    'publicar um anuncio', 'publicar anuncio', 'fazer anuncio', 'fazer um anuncio',
    'criar anuncio', 'criar um anuncio', 'melhorar anuncio', 'avaliar anuncio',
    'ideias de anuncio', 'ideias de anuncios', 'ideia de anuncio',
    'campanha patrocinada', 'campanhas patrocinadas', 'trafego pago',
    'anuncio', 'anuncios', 'trafego', 'meta ads', 'facebook ads', 'instagram ads',
    'google ads', 'ppc', 'campanha', 'campanhas', 'campanha paga', 'roas', 'cpa', 'cpc', 'ctr', 'midia paga',
    'criativo', 'criativos', 'pixel', 'rastreamento', 'remarketing', 'patrocinado', 'patrocinada',
  ],
  finance: [
    'quanto preciso de margem', 'quanto preciso vender', 'quanto vender', 'ganhar r$', 'tirar r$',
    'por venda', 'lucro liquido', 'preco minimo', 'meta financeira', 'metas financeiras',
    'alternativa financeira', 'alternativas financeiras',
    'queimar minha margem', 'queimar margem', 'ate quanto consigo ceder', 'ate quanto posso ceder',
    'limite de desconto', 'sem perder margem', 'sem queimar',
    'financa', 'financas', 'financeiro', 'financeira', 'fluxo de caixa', 'dre', 'lucro', 'margem',
    'imposto', 'impostos', 'tributo', 'fiscal', 'preco', 'precificacao', 'orcamento',
    'custo', 'custos', 'despesa', 'faturamento', 'investimento', 'roi', 'payback', 'contabil',
    'avulso', 'avulsa', 'assinatura', 'recorrente', 'mensal', 'mensalidade', 'unico', 'auditoria', 'ancoragem',
  ],
  sales: [
    'clientes faltando', 'cliente faltando', 'reativar cliente', 'reativacao',
    'cliente que quer', 'fazer ele aceitar', 'fazer ela aceitar', 'convencer',
    'script', 'scripts', 'playbook', 'playbooks',
    'venda', 'vendas', 'vender', 'proposta', 'funil', 'pipeline',
    'objecao', 'objecoes', 'fechamento', 'fechar', 'prospeccao', 'prospectar', 'abordagem',
    'follow-up', 'followup', 'whatsapp', 'cold', 'outbound', 'b2b',
    'negociacao', 'negociar', 'desconto', 'vai pensar', 'comissao', 'meta comercial',
  ],
  marketing: [
    'atrair clientes', 'atrair mais clientes', 'conseguir clientes', 'conseguir mais clientes',
    'gerar leads', 'mais clientes', 'aumentar movimento', 'movimento da loja',
    'ideias de conteudo', 'ideia de conteudo',
    'divulgar', 'divulgacao', 'atrair', 'organico', 'organica', 'captacao',
    'marketing', 'conteudo', 'instagram', 'linkedin', 'tiktok', 'seo', 'copy', 'copywriting',
    'email marketing', 'e-mail marketing', 'newsletter', 'carrossel', 'video', 'reels',
    'engajamento', 'marca', 'posicionamento', 'crescimento', 'growth', 'redes sociais',
  ],
  strategy: [
    'modelo de negocio', 'modelos de negocio',
    'estrategia de vendas', 'estrategia comercial',
    'plano de acao', 'plano estrategico', 'plano comercial',
    'estrategia', 'estrategico', 'planejamento', 'expansao', 'escala', 'escalar',
    'lancamento', 'roadmap', 'diagnostico', 'swot', 'competitivo', 'diferencial', 'visao',
    'metodo ids',
  ],
};

const EXCLUDED_PLAYBOOK_PATTERN =
  /baidu|bilibili|china|douyin|kuaishou|wechat|weibo|xiaohongshu|zhihu/i;

const PREFERRED_DEFAULT_AGENT_BY_CATEGORY: Record<AgencyCategory, string> = {
  sales: 'sales/sales-coach',
  marketing: 'marketing/marketing-growth-hacker',
  'paid-media': 'paid-media/paid-media-creative-strategist',
  finance: 'finance/finance-fpa-analyst',
  strategy: 'strategy/nexus-strategy',
};

let cachedAgents: AgencyAgentDefinition[] | null = null;

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: raw };
  }
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      meta[key] = val;
    }
  }
  return { meta, body: match[2].trim() };
}

function resolveAgentsRootDir(): string {
  const candidates = [
    path.resolve(__dirname, 'agency-agents'),
    path.resolve(process.cwd(), 'src', 'ai', 'agency-agents'),
    path.resolve(process.cwd(), 'backend', 'src', 'ai', 'agency-agents'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return candidates[0];
}

export function loadAgencyAgents(): AgencyAgentDefinition[] {
  if (cachedAgents) return cachedAgents;

  const rootDir = resolveAgentsRootDir();
  const loaded: AgencyAgentDefinition[] = [];

  for (const cat of ALLOWED_CATEGORIES) {
    const catDir = path.join(rootDir, cat.dir);
    if (!fs.existsSync(catDir)) continue;

    const entries = fs.readdirSync(catDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      if (entry.name === 'QUICKSTART.md' || entry.name === 'EXECUTIVE-BRIEF.md') continue;
      if (EXCLUDED_PLAYBOOK_PATTERN.test(entry.name)) continue;

      const fullPath = path.join(catDir, entry.name);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const { meta, body } = parseFrontmatter(raw);
      const id = `${cat.dir}/${entry.name.replace(/\.md$/i, '')}`;
      const fallbackName = entry.name
        .replace(/\.md$/i, '')
        .replace(/^(sales|marketing|paid-media|finance|strategy)-/, '')
        .replace(/-/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());

      const persona = CATEGORY_PERSONA_MAP[cat.dir];

      loaded.push({
        id,
        category: cat.dir,
        categoryLabel: persona.label,
        displayName: persona.displayName,
        badge: persona.badge,
        name: meta.name || fallbackName,
        description: meta.description || `Especialista em ${persona.label} da suíte opensketch.`,
        emoji: persona.emoji,
        instructions: body.slice(0, 1400),
        filePath: fullPath,
      });
    }
  }

  if (loaded.length > 0) {
    cachedAgents = loaded;
  }
  return loaded;
}

export function listAgencyAgentsSummary() {
  return loadAgencyAgents().map(({ id, category, categoryLabel, displayName, badge, name, description, emoji }) => ({
    id,
    category,
    categoryLabel,
    displayName,
    badge,
    name: displayName,
    technicalRole: name,
    description,
    emoji,
  }));
}

function normalizeText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export type ChatOperationMode = 'CONSULTATION_PLANNING' | 'LIVE_NEGOTIATION';

export interface ChatModeDetection {
  mode: ChatOperationMode;
  hasExplicitObjection: boolean;
}

const LIVE_NEGOTIATION_TRIGGERS = [
  'estou com ',
  'to com ',
  'falando com ',
  'conversando com ',
  'atendendo ',
  'na frente do cliente',
  'aqui comigo',
  'fechar agora',
  'fechar com ele',
  'fechar com ela',
  'preciso fechar',
  'vai pensar',
  'vou pensar',
  'disse que',
  'falou que',
  'respondeu que',
  'pediu desconto',
  'quer desconto',
  'dar desconto',
  'so fecha se',
  'achou caro',
  'ta caro',
  'esta caro',
  'muito caro',
  'contraproposta',
  'contra-proposta',
  'objecao',
  'nao quer fechar',
  'travou no preco',
];

const OBJECTION_DETAIL_TRIGGERS = [
  'vai pensar',
  'vou pensar',
  'desconto',
  'so fecha se',
  'caro',
  'preco',
  'parcela',
  'entrada',
  'agio',
  'condicao',
  'condicoes',
  'prazo',
  'concorrente',
  'disse que',
  'falou que',
  'respondeu',
  'objecao',
  'contraproposta',
  'contra-proposta',
  'sem dinheiro',
  'orcamento',
];

export function detectChatMode(prompt: string): ChatModeDetection {
  const norm = normalizeText(prompt);
  const isLive = LIVE_NEGOTIATION_TRIGGERS.some((t) => norm.includes(t));
  if (!isLive) {
    return { mode: 'CONSULTATION_PLANNING', hasExplicitObjection: false };
  }
  const hasExplicitObjection = OBJECTION_DETAIL_TRIGGERS.some((t) => norm.includes(t));
  return { mode: 'LIVE_NEGOTIATION', hasExplicitObjection };
}

function pickBestAgentInCategory(
  agents: AgencyAgentDefinition[],
  category: AgencyCategory,
  normPrompt: string
): AgencyAgentDefinition | null {
  const pool = agents.filter((a) => a.category === category);
  if (pool.length === 0) return null;

  const preferredId = PREFERRED_DEFAULT_AGENT_BY_CATEGORY[category];
  let bestAgent = pool.find((a) => a.id === preferredId) || pool[0];
  let bestAgentScore = 0;

  for (const agent of pool) {
    const haystack = normalizeText(`${agent.name} ${agent.description}`);
    let score = 0;
    for (const word of normPrompt.split(/[^a-z0-9]+/)) {
      if (word.length >= 4 && haystack.includes(word)) {
        score += 2;
      }
    }
    if (category === 'sales' && (normPrompt.includes('captac') || normPrompt.includes('prospect')) && agent.id.includes('outbound')) score += 4;
    if (category === 'sales' && normPrompt.includes('proposta') && agent.id.includes('proposal')) score += 5;
    if (category === 'sales' && normPrompt.includes('objec') && agent.id.includes('coach')) score += 4;
    if (category === 'paid-media' && (normPrompt.includes('meta') || normPrompt.includes('instagram') || normPrompt.includes('facebook')) && agent.id.includes('paid-social')) score += 5;
    if (category === 'paid-media' && normPrompt.includes('google') && agent.id.includes('ppc')) score += 5;
    if (category === 'paid-media' && (normPrompt.includes('criativo') || normPrompt.includes('publicar') || normPrompt.includes('fazer')) && agent.id.includes('creative')) score += 6;
    if (category === 'paid-media' && (normPrompt.includes('melhorar') || normPrompt.includes('avaliar') || normPrompt.includes('auditar')) && agent.id.includes('auditor')) score += 6;
    if (category === 'finance' && (normPrompt.includes('imposto') || normPrompt.includes('tribut')) && agent.id.includes('tax')) score += 5;
    if (category === 'finance' && (normPrompt.includes('fluxo') || normPrompt.includes('dre') || normPrompt.includes('margem')) && agent.id.includes('fpa')) score += 4;
    if (category === 'marketing' && (normPrompt.includes('atrair') || normPrompt.includes('conseguir') || normPrompt.includes('leads') || normPrompt.includes('movimento') || normPrompt.includes('divulgar')) && agent.id.includes('growth-hacker')) score += 8;
    if (category === 'marketing' && (normPrompt.includes('conteudo') || normPrompt.includes('post') || normPrompt.includes('copy')) && agent.id.includes('content-creator')) score += 6;
    if (category === 'marketing' && normPrompt.includes('instagram') && agent.id.includes('instagram')) score += 5;
    if (category === 'marketing' && normPrompt.includes('seo') && agent.id.includes('seo-specialist')) score += 5;
    if (category === 'marketing' && normPrompt.includes('email') && agent.id.includes('email')) score += 5;

    if (score > bestAgentScore) {
      bestAgentScore = score;
      bestAgent = agent;
    }
  }

  return bestAgent;
}

const NAME_MENTION_PATTERNS: Array<{ pattern: RegExp; category: AgencyCategory }> = [
  { pattern: /\blana\b/i, category: 'sales' },
  { pattern: /\b(?:clowe|chloe)\b/i, category: 'marketing' },
  { pattern: /\blois\b/i, category: 'paid-media' },
  { pattern: /\bmike\b/i, category: 'finance' },
  { pattern: /\blex\b/i, category: 'strategy' },
];

const PLATFORM_SUPPORT_PATTERNS: RegExp[] = [
  /\b(conversas antigas|historico de conversas|historico do chat|minhas conversas|nova conversa|aba chat)\b/i,
  /\b(meu plano|mudar (de |o |meu )?plano|trocar (de |o |meu )?plano|cancelar (a |minha )?assinatura|minha assinatura|plano gratis|plano essencial|plano vitalicio|fazer upgrade|minha cota|limite diario|pagbank)\b/i,
  /\b(minha conta|meu perfil|configuracoes|configurar (a |minha )?conta|vincular equipe|codigo de vinculo|excluir (a |minha )?conta|trocar senha|cpf vinculado)\b/i,
  /\b(onde vejo|onde fica|onde encontro|como uso|como usar|como acesso|como altero|como mudo|como configuro)\b.*\b(app|plataforma|sistema|opensketch|tela|aba|modulo|menu|chat|perfil|plano|conta|historico|conversa|configuracao|configuracoes|workspace)\b/i,
  /\b(erro no (app|sistema|chat)|bug no|nao carrega|nao esta carregando|nao abre|nao salva|nao esta salvando|tela travou|falha ao salvar|sem conexao com o servidor)\b/i,
];

export function isPlatformSupportIntent(prompt: string): boolean {
  const norm = normalizeText(prompt);
  return PLATFORM_SUPPORT_PATTERNS.some((rx) => rx.test(norm));
}

const SHORT_CONTINUATION_PATTERN =
  /^(refaca|refaz|refazer|melhora|melhore|melhorar|e agora|continua|continue|mais curto|mais direto|resuma|resume|tenta outro|tente outro|outra opcao|faz de novo|faca de novo|pode melhorar|ajusta|ajuste|ajusta isso|muda isso|e se ele|e se ela|e se o cliente|sim|nao|ok|beleza|fechou|manda|pode mandar)\b/i;

export function isShortContinuationPrompt(prompt: string): boolean {
  const norm = normalizeText(prompt).trim();
  if (!norm) return false;
  if (SHORT_CONTINUATION_PATTERN.test(norm)) return true;
  return norm.length <= 36 && !/[?]/.test(norm) && norm.split(/\s+/).length <= 5;
}

export function selectAgentsForPrompt(
  prompt: string,
  explicitAgentId?: string,
  mode: ChatOperationMode = 'CONSULTATION_PLANNING',
  recentContext?: string
): AgencyAgentDefinition[] {
  const agents = loadAgencyAgents();
  if (agents.length === 0) return [];

  if (explicitAgentId) {
    const exact = agents.find((a) => a.id === explicitAgentId || a.category === explicitAgentId);
    if (exact) return [exact];
  }

  const normPrompt = normalizeText(prompt);
  const normRecentContext = recentContext ? normalizeText(recentContext) : '';
  const isContinuation = Boolean(normRecentContext) && isShortContinuationPrompt(normPrompt);

  // 0. Trava explícita de suporte/plataforma (avaliada apenas na mensagem atual): somente Alya responde
  if (isPlatformSupportIntent(normPrompt)) {
    return [];
  }

  // 1. Detectar menções explícitas por nome próprio (ex: "Clowe e Lois", "Chloe", "Lois")
  const mentionedCategories: Array<{ category: AgencyCategory; index: number }> = [];
  for (const item of NAME_MENTION_PATTERNS) {
    const match = item.pattern.exec(normPrompt);
    if (match) {
      mentionedCategories.push({ category: item.category, index: match.index });
    }
  }

  if (mentionedCategories.length > 0) {
    mentionedCategories.sort((a, b) => a.index - b.index);
    const chosen: AgencyAgentDefinition[] = [];
    for (const m of mentionedCategories) {
      if (chosen.some((c) => c.category === m.category)) continue;
      const picked = pickBestAgentInCategory(agents, m.category, normPrompt);
      if (picked) chosen.push(picked);
    }
    if (chosen.length > 0) return chosen.slice(0, 3);
  }

  // 2. Perguntas sobre limite de desconto e margem -> acionar Mike • Finanças + Lana • Vendas
  const evalPromptForDiscount = isContinuation ? `${normRecentContext} ${normPrompt}` : normPrompt;
  const asksDiscountMargin =
    (evalPromptForDiscount.includes('desconto') || evalPromptForDiscount.includes('ceder')) &&
    (evalPromptForDiscount.includes('margem') || evalPromptForDiscount.includes('lucro') || evalPromptForDiscount.includes('custo') || evalPromptForDiscount.includes('queimar'));

  if (asksDiscountMargin) {
    const mike = pickBestAgentInCategory(agents, 'finance', evalPromptForDiscount);
    const lana = pickBestAgentInCategory(agents, 'sales', evalPromptForDiscount);
    const combo = [mike, lana].filter(Boolean) as AgencyAgentDefinition[];
    if (combo.length > 0) return combo;
  }

  // 2b. Perguntas gerais ou de identidade -> Alya (IA mestra) responde diretamente sem forçar especialista
  const isIdentityOrGreeting =
    /\b(quem e voce|quem e vc|qual (e )?(a )?sua funcao|o que voce faz|como voce funciona|como voce pode me ajudar|quem sao voces|fala alya|oi alya|ola alya)\b/i.test(
      normPrompt
    ) || /^(oi|ola|bom dia|boa tarde|boa noite|tudo bem|e ai|hey|hello)[!?. ]*$/i.test(normPrompt);

  if (isIdentityOrGreeting && mode !== 'LIVE_NEGOTIATION') {
    return [];
  }

  // 3. Modo Negociação ao Vivo sem menção explícita a outros especialistas
  if (mode === 'LIVE_NEGOTIATION') {
    const isDiscountOrMargin =
      normPrompt.includes('desconto') ||
      normPrompt.includes('margem') ||
      normPrompt.includes('agio') ||
      normPrompt.includes('parcela') ||
      normPrompt.includes('caro');
    const preferredIds = isDiscountOrMargin
      ? ['sales/sales-deal-strategist', 'sales/sales-coach']
      : ['sales/sales-coach', 'sales/sales-deal-strategist'];
    for (const pid of preferredIds) {
      const found = agents.find((a) => a.id === pid);
      if (found) return [found];
    }
  }

  // 4. Pontuar todas as categorias (usando contexto recente em mensagens curtas de continuação)
  const scoreSourceRaw = isContinuation && recentContext ? `${recentContext} ${prompt}` : prompt;
  const scoreSourceNorm = isContinuation ? `${normRecentContext} ${normPrompt}` : normPrompt;
  const monetaryMatches = scoreSourceRaw.match(/(?:r\$\s*\d[\d.,]*|\b\d{1,6},\d{2}\b)/gi) || [];
  const categoryScores: Array<{ category: AgencyCategory; score: number }> = [];
  for (const cat of Object.keys(CATEGORY_KEYWORDS) as AgencyCategory[]) {
    let score = 0;
    for (const kw of CATEGORY_KEYWORDS[cat]) {
      if (scoreSourceNorm.includes(kw)) {
        score += kw.includes(' ') ? 3 : 2;
      }
    }
    if (cat === 'finance' && monetaryMatches.length > 0) {
      score += monetaryMatches.length >= 2 ? 4 : 3;
    }
    categoryScores.push({ category: cat, score });
  }

  categoryScores.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.category === 'strategy') return -1;
    if (b.category === 'strategy') return 1;
    return 0;
  });
  const top = categoryScores[0];

  if (!top || top.score === 0) {
    // Sem palavra-chave de especialidade: Alya (IA mestra) responde diretamente
    return [];
  }

  const selectedCategories: AgencyCategory[] = [top.category];
  // No máximo 2 especialistas por roteamento automático (mantém resposta enxuta no mobile/tablet)
  for (const candidate of categoryScores.slice(1)) {
    if (candidate.score >= 4 || (top.score >= 3 && candidate.score >= 3)) {
      selectedCategories.push(candidate.category);
    }
    if (selectedCategories.length >= 2) break;
  }

  const result: AgencyAgentDefinition[] = [];
  for (const cat of selectedCategories) {
    const picked = pickBestAgentInCategory(agents, cat, scoreSourceNorm);
    if (picked) result.push(picked);
  }

  return result.length > 0 ? result : [agents[0]];
}

export function selectBestAgentForPrompt(
  prompt: string,
  explicitAgentId?: string,
  mode: ChatOperationMode = 'CONSULTATION_PLANNING'
): AgencyAgentDefinition | null {
  return selectAgentsForPrompt(prompt, explicitAgentId, mode)[0] ?? null;
}
