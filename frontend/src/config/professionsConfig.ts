export type ClientRegistrationMode = 'full' | 'rapid';

export type HomePriorityKey =
  | 'clientes'
  | 'metas'
  | 'anuncios'
  | 'prospeccao'
  | 'biblioteca'
  | 'financeiro';

export interface ProfessionAiProfile {
  objective: string;
  documentCollectionFocus: boolean;
  instruction: string;
}

export interface TargetAudienceSuggestion {
  label: string;
  segmentCategory: string;
}

export interface ProfessionAdTemplate {
  title: string;
  caption: string;
}

export interface ProfessionConfig {
  id: string;
  title: string;
  subtitle: string;
  icon: string;
  areas: string[];
  clientRegistrationMode: ClientRegistrationMode;
  homePriorities: HomePriorityKey[];
  aiProfile: ProfessionAiProfile;
  prospeccaoCategory: string;
  idealTargetAudiences: TargetAudienceSuggestion[];
  adTemplate: ProfessionAdTemplate;
}

export function normalizeProfessionText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function sanitizeCustomProfessionText(raw?: string | null, maxLen = 100): string {
  return String(raw || '')
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const FULL_REGISTRATION_STEMS: readonly string[] = [
  // Jurídico & Cartório
  'advog', 'jurid', 'direito', 'cartor', 'tabeli', 'notar', 'despachant', 'tributar', 'trabalhist', 'previdenciar', 'criminalist', 'mediador', 'escritor',
  // Contábil, Finanças, Perícia, Auditoria & Seguros
  'contab', 'contador', 'auditor', 'perit', 'pericia', 'corretor', 'imobil', 'imovei', 'segur', 'consorc', 'financ', 'credit', 'invest', 'previdenc', 'atuar', 'financiament', 'nota fiscal',
  // Saúde & Clínicas
  'medic', 'clinic', 'odonto', 'dentist', 'psicol', 'psiquiat', 'terap', 'fisiot', 'nutric', 'fonoaud', 'enferm', 'biomed', 'farmac', 'veterin', 'hospital', 'laborat', 'saude', 'cirurg', 'oftalmo', 'dermato', 'ortoped', 'ortodont', 'podolog', 'osteopat', 'quiroprax', 'prontuar',
  // Locação, Aluguel, Logística & Contratos Formais
  'locac', 'alugu', 'locador', 'arrend', 'frota', 'transportador', 'frete', 'desembara', 'importac', 'exportac', 'agencia de viag', 'turism',
  // Engenharia, Arquitetura, Construção & Consultoria Formal
  'engenh', 'arquitet', 'topograf', 'agrimens', 'construtor', 'incorpor', 'laudo', 'regulariz', 'licenc', 'consultor', 'assessor', 'compliance', 'b2b', 'corporat', 'contrat', 'representac', 'vistoria',
];

const RAPID_REGISTRATION_STEMS: readonly string[] = [
  'barbear', 'barbeir', 'manicur', 'pedicur', 'cabeleir', 'maquiag', 'sobrancelh', 'social media', 'freelanc', 'personal trainer', 'diarist', 'faxin', 'doceir', 'confeit', 'marmit', 'lanch', 'motoboy', 'pet sitter', 'passeador',
];

export function classifyCustomClientRegistrationMode(
  rawProfession?: string | null,
  rawArea?: string | null
): ClientRegistrationMode {
  const combined = normalizeProfessionText(`${rawProfession || ''} ${rawArea || ''}`);
  if (!combined) return 'rapid';
  if (FULL_REGISTRATION_STEMS.some((stem) => combined.includes(stem))) {
    return 'full';
  }
  if (RAPID_REGISTRATION_STEMS.some((stem) => combined.includes(stem))) {
    return 'rapid';
  }
  // Fallback seguro para textos ambíguos: inicia em Cadastro Rápido com botão "+ Mostrar mais campos"
  return 'rapid';
}

export const PROFESSIONS_CONFIG: ProfessionConfig[] = [
  // =========================================================================
  // GRUPO A — clientRegistrationMode: 'full' (7 profissões)
  // =========================================================================
  {
    id: 'comercial-vendas',
    title: 'Comercial & Vendas',
    subtitle: 'Corretor de Imóveis, Seguros, B2B, Representação e Vendas Consultivas',
    icon: '🤝',
    areas: [
      'Corretor de Imóveis & Imobiliário',
      'Seguros & Consórcios',
      'Vendas B2B / Corporativas',
      'Representação Comercial',
      'Vendas Consultivas / High-Ticket',
      'SDR / Prospecção',
    ],
    clientRegistrationMode: 'full',
    homePriorities: ['clientes', 'prospeccao', 'metas', 'financeiro'],
    aiProfile: {
      objective: 'Qualificar leads de alto valor, conduzir negociações consultivas e estruturar propostas e contratos.',
      documentCollectionFocus: true,
      instruction:
        'Atue como estrategista comercial sênior. Como este perfil opera com ficha cadastral completa, oriente a coleta organizada de dados do cliente (CPF/CNPJ, contato, e-mail e documentos) para propostas, contratos e fechamento.',
    },
    prospeccaoCategory: 'Comércio & Varejo',
    idealTargetAudiences: [
      { label: 'Médicos & Clínicas', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Advogados & Escritórios', segmentCategory: 'Advocacia & Jurídico' },
      { label: 'Empresários & Consultorias', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Construtoras & Engenharia', segmentCategory: 'Engenharia & Construção' },
      { label: 'Executivos de Tech', segmentCategory: 'Tecnologia & Software' },
    ],
    adTemplate: {
      title: 'Consultoria Comercial & Condições Exclusivas',
      caption:
        'Quer fechar com segurança, agilidade e condições sob medida? Fale comigo no WhatsApp e receba uma avaliação personalizada hoje mesmo.',
    },
  },
  {
    id: 'saude-clinicas',
    title: 'Saúde & Clínicas',
    subtitle: 'Odontologia, Psicologia, Medicina, Fisioterapia, Nutrição e Especialidades',
    icon: '🩺',
    areas: [
      'Clínica Odontológica',
      'Psicologia & Terapia',
      'Clínica Médica / Consultório',
      'Fisioterapia & Reabilitação',
      'Nutrição',
      'Fonoaudiologia & Especialidades',
    ],
    clientRegistrationMode: 'full',
    homePriorities: ['clientes', 'metas', 'anuncios', 'biblioteca'],
    aiProfile: {
      objective: 'Organizar prontuário/ficha completa de pacientes, fidelizar retornos e captar novos agendamentos.',
      documentCollectionFocus: true,
      instruction:
        'Atue como gestor de clínicas e atendimento humanizado. Oriente o registro completo do paciente (nome, CPF, RG, contato e histórico) e sugira ações éticas de retorno e agendamento.',
    },
    prospeccaoCategory: 'Saúde & Clínicas',
    idealTargetAudiences: [
      { label: 'Empresas & Convênios RH', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Escolas & Educação', segmentCategory: 'Comércio & Varejo' },
      { label: 'Academias & Bem-Estar', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Clínicas Parceiras', segmentCategory: 'Clínica Odontológica' },
      { label: 'Condomínios & Comércio Local', segmentCategory: 'Corretor de Imóveis' },
    ],
    adTemplate: {
      title: 'Avaliação Preventiva & Atendimento Humanizado',
      caption:
        'Cuide da sua saúde com acompanhamento especializado e horário marcado sem filas. Agende sua consulta ou avaliação pelo WhatsApp!',
    },
  },
  {
    id: 'direito-juridico',
    title: 'Direito & Jurídico',
    subtitle: 'Advocacia Cível, Trabalhista, Tributária, Previdenciária e Contratos',
    icon: '⚖️',
    areas: [
      'Advocacia Cível & Família',
      'Trabalhista',
      'Tributário & Empresarial',
      'Previdenciário',
      'Criminal',
      'Imobiliário & Contratos',
    ],
    clientRegistrationMode: 'full',
    homePriorities: ['clientes', 'biblioteca', 'metas', 'prospeccao'],
    aiProfile: {
      objective: 'Estruturar dossiês de clientes com documentação completa, contratos e acompanhamento de casos.',
      documentCollectionFocus: true,
      instruction:
        'Atue como consultor jurídico-comercial (observando sobriedade ética). Priorize a coleta completa de identificação (CPF/CNPJ, RG, endereço, e-mail) e documentos comprobatórios do cliente.',
    },
    prospeccaoCategory: 'Advocacia & Jurídico',
    idealTargetAudiences: [
      { label: 'Comércio & Varejo', segmentCategory: 'Comércio & Varejo' },
      { label: 'Empresas de Software', segmentCategory: 'Tecnologia & Software' },
      { label: 'Indústria & Fabricação', segmentCategory: 'Indústria & Fabricação' },
      { label: 'Engenharia & Obras', segmentCategory: 'Engenharia & Construção' },
      { label: 'Imobiliárias & Corretores', segmentCategory: 'Corretor de Imóveis' },
    ],
    adTemplate: {
      title: 'Assessoria Jurídica Preventiva & Análise Contratual',
      caption:
        'Proteja seus direitos e a segurança jurídica do seu patrimônio ou empresa com orientação especializada. Agende uma consulta inicial.',
    },
  },
  {
    id: 'contabilidade-financas',
    title: 'Contabilidade & Finanças',
    subtitle: 'Escritório Contábil, BPO Financeiro, Tributário, Consultoria e Auditoria',
    icon: '📑',
    areas: [
      'Escritório Contábil',
      'BPO Financeiro',
      'Planejamento Tributário',
      'Consultoria Financeira',
      'Auditoria & Perícia',
    ],
    clientRegistrationMode: 'full',
    homePriorities: ['clientes', 'financeiro', 'metas', 'prospeccao'],
    aiProfile: {
      objective: 'Manter cadastro fiscal completo (CNPJ/CPF), margem recorrente e acompanhamento de honorários.',
      documentCollectionFocus: true,
      instruction:
        'Atue como diretor financeiro e contábil. Enfatize precisão cadastral (CNPJ/CPF, endereço, regime tributário, documentos fiscais) e foco em contratos de recorrência mensal.',
    },
    prospeccaoCategory: 'Consultoria & Gestão',
    idealTargetAudiences: [
      { label: 'Comércio & Varejo', segmentCategory: 'Comércio & Varejo' },
      { label: 'Clínicas & Médicos', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Empresas de Tecnologia', segmentCategory: 'Tecnologia & Software' },
      { label: 'Engenharia & Construtoras', segmentCategory: 'Engenharia & Construção' },
      { label: 'Restaurantes & Alimentação', segmentCategory: 'Alimentação & Gastronomia' },
    ],
    adTemplate: {
      title: 'Planejamento Tributário & BPO Financeiro para PMEs',
      caption:
        'Pague apenas o imposto justo e tenha clareza total do caixa da sua empresa. Solicite um diagnóstico contábil sem compromisso.',
    },
  },
  {
    id: 'recursos-humanos-dp',
    title: 'Recursos Humanos & DP',
    subtitle: 'Recrutamento, Departamento Pessoal, Treinamento e Consultoria de RH',
    icon: '👥',
    areas: [
      'Recrutamento & Seleção',
      'Departamento Pessoal / Folha',
      'Treinamento & Desenvolvimento',
      'Consultoria de RH',
    ],
    clientRegistrationMode: 'full',
    homePriorities: ['clientes', 'biblioteca', 'prospeccao', 'metas'],
    aiProfile: {
      objective: 'Gerenciar empresas clientes, candidatos e documentos admissionais com organização cadastral.',
      documentCollectionFocus: true,
      instruction:
        'Atue como especialista em Gestão de Pessoas e DP. Como o fluxo exige ficha completa, oriente a coleta de dados completos (CPF/CNPJ, RG, e-mail, endereço) e playbooks de entrevista/onboarding.',
    },
    prospeccaoCategory: 'Consultoria & Gestão',
    idealTargetAudiences: [
      { label: 'Indústria & Manufatura', segmentCategory: 'Indústria & Fabricação' },
      { label: 'Comércio & Redes de Lojas', segmentCategory: 'Comércio & Varejo' },
      { label: 'Tecnologia & Software', segmentCategory: 'Tecnologia & Software' },
      { label: 'Clínicas & Saúde', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Logística & Transporte', segmentCategory: 'Comércio & Varejo' },
    ],
    adTemplate: {
      title: 'Recrutamento Estratégico & Gestão de DP',
      caption:
        'Contrate os profissionais certos e reduza passivos trabalhistas com processos estruturados de RH. Fale com nossa equipe!',
    },
  },
  {
    id: 'engenharia-construcao',
    title: 'Engenharia & Construção',
    subtitle: 'Obras Civis, Reformas, Elétrica/Solar, Laudos e Projetos Estruturais',
    icon: '🏗️',
    areas: [
      'Construção Civil & Obras',
      'Reformas & Manutenção Predial',
      'Engenharia Elétrica / Solar',
      'Laudos & Perícias',
      'Projetos Estruturais',
    ],
    clientRegistrationMode: 'full',
    homePriorities: ['clientes', 'financeiro', 'metas', 'prospeccao'],
    aiProfile: {
      objective: 'Controlar orçamentos de obra, contratos, documentação técnica e margem de projetos.',
      documentCollectionFocus: true,
      instruction:
        'Atue como gestor de engenharia e obras. Incentive cadastro completo do contratante (CPF/CNPJ, endereço da obra, contato) e controle rigoroso de custos e margem por projeto.',
    },
    prospeccaoCategory: 'Engenharia & Construção',
    idealTargetAudiences: [
      { label: 'Imobiliárias & Lançamentos', segmentCategory: 'Corretor de Imóveis' },
      { label: 'Indústrias & Galpões', segmentCategory: 'Indústria & Fabricação' },
      { label: 'Clínicas & Consultórios', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Comércio & Franquias', segmentCategory: 'Comércio & Varejo' },
      { label: 'Agronegócio & Fazendas', segmentCategory: 'Consultoria & Gestão' },
    ],
    adTemplate: {
      title: 'Projetos, Obras & Energia Solar com Garantia Técnica',
      caption:
        'Do projeto à execução com prazo definido, orçamento transparente e responsabilidade técnica. Solicite uma visita ou orçamento!',
    },
  },
  {
    id: 'arquitetura-design',
    title: 'Arquitetura & Design',
    subtitle: 'Arquitetura Residencial, Interiores, Comercial, Paisagismo e Branding',
    icon: '📐',
    areas: [
      'Arquitetura Residencial',
      'Interiores & Decoração',
      'Projetos Comerciais',
      'Paisagismo',
      'Design Gráfico & Branding',
    ],
    clientRegistrationMode: 'full',
    homePriorities: ['clientes', 'anuncios', 'metas', 'financeiro'],
    aiProfile: {
      objective: 'Converter reuniões de briefing em contratos assinados com ficha completa e portfólio visual.',
      documentCollectionFocus: true,
      instruction:
        'Atue como diretor de estúdio de arquitetura e design. Valorize o cadastro completo do cliente (CPF/CNPJ, endereço do projeto, briefing) e apresentações visuais de alto valor agregado.',
    },
    prospeccaoCategory: 'Engenharia & Construção',
    idealTargetAudiences: [
      { label: 'Imobiliárias & Alto Padrão', segmentCategory: 'Corretor de Imóveis' },
      { label: 'Clínicas & Consultórios', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Restaurantes & Cafeterias', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Lojas & Varejo', segmentCategory: 'Comércio & Varejo' },
      { label: 'Construtoras & Incorporadoras', segmentCategory: 'Engenharia & Construção' },
    ],
    adTemplate: {
      title: 'Projetos de Arquitetura & Interiores Sob Medida',
      caption:
        'Transforme seu espaço com funcionalidade, estética e planejamento completo de obra. Agende seu briefing criativo conosco!',
    },
  },

  // =========================================================================
  // GRUPO B — clientRegistrationMode: 'rapid' (12 profissões)
  // =========================================================================
  {
    id: 'varejo-lojas-mercadinhos',
    title: 'Varejo, Lojas & Mercadinhos',
    subtitle: 'Mercadinhos, Lojas de Roupas, E-commerce, Pet Shop e Material de Construção',
    icon: '🛍️',
    areas: [
      'Mercadinho / Minimercado',
      'Loja de Roupas & Calçados',
      'E-commerce / Loja Online',
      'Material de Construção',
      'Pet Shop',
      'Cosméticos & Perfumaria',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['metas', 'anuncios', 'clientes', 'financeiro'],
    aiProfile: {
      objective: 'Aumentar giro diário, ticket médio, promoções em WhatsApp/Instagram e recompra rápida.',
      documentCollectionFocus: false,
      instruction:
        'Atue como especialista em varejo ágil. Não exija coleta burocrática de RG/CPF ou documentos extensos no atendimento; priorize nome, WhatsApp, ofertas rápidas e recorrência de compra.',
    },
    prospeccaoCategory: 'Comércio & Varejo',
    idealTargetAudiences: [
      { label: 'Comércio Local & Bairros', segmentCategory: 'Comércio & Varejo' },
      { label: 'Restaurantes & Mercados', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Salões & Estética', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Construtores & Obras', segmentCategory: 'Engenharia & Construção' },
      { label: 'Empresas da Região', segmentCategory: 'Consultoria & Gestão' },
    ],
    adTemplate: {
      title: 'Ofertas da Semana & Atendimento Direto no WhatsApp',
      caption:
        'Novidades fresquinhas com preço especial e entrega rápida na sua região. Chame no WhatsApp e garanta o seu antes que acabe!',
    },
  },
  {
    id: 'gastronomia-alimentacao',
    title: 'Gastronomia & Alimentação',
    subtitle: 'Restaurantes, Hamburguerias, Pizzarias, Confeitaria, Marmitaria e Cafeterias',
    icon: '🍽️',
    areas: [
      'Restaurante',
      'Hamburgueria / Lanchonete',
      'Pizzaria',
      'Confeitaria & Doceria',
      'Marmitaria / Delivery',
      'Cafeteria & Padaria',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['anuncios', 'metas', 'clientes', 'financeiro'],
    aiProfile: {
      objective: 'Atrair pedidos no horário de pico, fidelizar clientes recorrentes no WhatsApp e divulgar cardápio.',
      documentCollectionFocus: false,
      instruction:
        'Atue como consultor de food service e delivery. Mantenha o atendimento e cadastro ultra rápidos (apenas nome, WhatsApp e preferência do pedido), sem sugerir coleta de documentos ou burocracia.',
    },
    prospeccaoCategory: 'Alimentação & Gastronomia',
    idealTargetAudiences: [
      { label: 'Empresas & Escritórios (Almoço/Eventos)', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Comércio & Lojas Locais', segmentCategory: 'Comércio & Varejo' },
      { label: 'Clínicas & Consultórios', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Escolas & Faculdades', segmentCategory: 'Comércio & Varejo' },
      { label: 'Eventos & Buffets', segmentCategory: 'Alimentação & Gastronomia' },
    ],
    adTemplate: {
      title: 'Cardápio Especial & Pedido Rápido no WhatsApp',
      caption:
        'Sabor artesanal preparado na hora com entrega quentinha até você. Peça agora pelo WhatsApp e aproveite o combo do dia!',
    },
  },
  {
    id: 'logistica-transporte',
    title: 'Logística & Transporte',
    subtitle: 'Transportadoras, Motoboy, Mudanças, Fretes, Distribuidoras e Armazenagem',
    icon: '🚚',
    areas: [
      'Transportadora',
      'Entregas / Motoboy',
      'Mudanças & Fretes',
      'Distribuidora',
      'Armazenagem & Estoque',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['clientes', 'metas', 'prospeccao', 'financeiro'],
    aiProfile: {
      objective: 'Fechar rotas recorrentes, otimizar fretes e responder cotações com agilidade.',
      documentCollectionFocus: false,
      instruction:
        'Atue como coordenador operacional de logística e fretes. Priorize agilidade na cotação (nome, WhatsApp, origem/destino) sem burocratizar o primeiro contato do cliente.',
    },
    prospeccaoCategory: 'Comércio & Varejo',
    idealTargetAudiences: [
      { label: 'Indústrias & Fábricas', segmentCategory: 'Indústria & Fabricação' },
      { label: 'E-commerce & Lojas', segmentCategory: 'Comércio & Varejo' },
      { label: 'Distribuidoras & Alimentos', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Obras & Materiais', segmentCategory: 'Engenharia & Construção' },
      { label: 'Imobiliárias (Mudanças)', segmentCategory: 'Corretor de Imóveis' },
    ],
    adTemplate: {
      title: 'Fretes, Entregas & Logística Pontual para sua Empresa',
      caption:
        'Coleta rápida, rastreamento transparente e pontualidade garantida na entrega. Solicite sua cotação de frete agora mesmo!',
    },
  },
  {
    id: 'industria-manufatura',
    title: 'Indústria & Manufatura',
    subtitle: 'Confecção, Alimentos, Marcenaria, Metalúrgica, Serralheria e Gráfica',
    icon: '🏭',
    areas: [
      'Confecção & Têxtil',
      'Alimentos & Bebidas',
      'Marcenaria & Móveis',
      'Metalúrgica & Serralheria',
      'Embalagens & Gráfica',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['prospeccao', 'metas', 'clientes', 'financeiro'],
    aiProfile: {
      objective: 'Gerar pedidos de produção/atacado, acompanhar margem por lote e prospectar distribuidores.',
      documentCollectionFocus: false,
      instruction:
        'Atue como gerente comercial industrial. Foque em agilidade de orçamento, volume de pedido, prazo de entrega e contato direto por WhatsApp, sem travar o início com ficha documental extensa.',
    },
    prospeccaoCategory: 'Indústria & Fabricação',
    idealTargetAudiences: [
      { label: 'Comércio & Lojistas', segmentCategory: 'Comércio & Varejo' },
      { label: 'Construtoras & Engenharia', segmentCategory: 'Engenharia & Construção' },
      { label: 'Restaurantes & Mercados', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Distribuidores B2B', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Outras Indústrias', segmentCategory: 'Indústria & Fabricação' },
    ],
    adTemplate: {
      title: 'Fabricação Própria & Condições Especiais para Atacado',
      caption:
        'Qualidade direto da fábrica com prazo ágil de produção e entrega. Peça nosso catálogo e tabela comercial no WhatsApp!',
    },
  },
  {
    id: 'agronegocio-agropecuaria',
    title: 'Agronegócio & Agropecuária',
    subtitle: 'Pecuária, Agricultura, Insumos, Maquinário, Hortifruti e Consultoria Rural',
    icon: '🌾',
    areas: [
      'Pecuária',
      'Agricultura / Lavoura',
      'Insumos & Maquinário',
      'Hortifruti & Produção Local',
      'Consultoria Rural',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['clientes', 'financeiro', 'metas', 'prospeccao'],
    aiProfile: {
      objective: 'Acompanhar safras/vendas diretas, clientes compradores e margem de escoamento.',
      documentCollectionFocus: false,
      instruction:
        'Atue como assessor comercial do agronegócio. Foque em relacionamento direto no campo, contato rápido via WhatsApp, escoamento de produção e controle de margem.',
    },
    prospeccaoCategory: 'Comércio & Varejo',
    idealTargetAudiences: [
      { label: 'Mercados & Hortifruti', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Distribuidoras & Atacado', segmentCategory: 'Comércio & Varejo' },
      { label: 'Indústrias de Alimentos', segmentCategory: 'Indústria & Fabricação' },
      { label: 'Consultorias & Cooperativas', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Restaurantes Regionais', segmentCategory: 'Alimentação & Gastronomia' },
    ],
    adTemplate: {
      title: 'Produção Rural & Fornecimento Direto com Qualidade',
      caption:
        'Atendimento direto do produtor/fornecedor para sua empresa ou fazenda. Fale no WhatsApp para consultar disponibilidade e preços!',
    },
  },
  {
    id: 'automotivo-mecanica',
    title: 'Automotivo & Mecânica',
    subtitle: 'Oficinas, Auto Elétrica, Funilaria, Estética Automotiva, Peças e Borracharia',
    icon: '🔧',
    areas: [
      'Oficina Mecânica',
      'Auto Elétrica',
      'Funilaria & Pintura',
      'Estética Automotiva / Lava-Jato',
      'Auto Peças',
      'Borracharia & Alinhamento',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['clientes', 'anuncios', 'metas', 'financeiro'],
    aiProfile: {
      objective: 'Agilizar entrada de veículos na oficina, enviar orçamentos no WhatsApp e lembrar revisões.',
      documentCollectionFocus: false,
      instruction:
        'Atue como consultor de pós-venda automotivo. Mantenha o cadastro enxuto (nome, WhatsApp e observação do veículo/serviço), sem solicitar documentos pessoais como RG ou ficha extensa.',
    },
    prospeccaoCategory: 'Comércio & Varejo',
    idealTargetAudiences: [
      { label: 'Frotas & Transportadoras', segmentCategory: 'Comércio & Varejo' },
      { label: 'Empresas com Veículos', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Motoristas & Entregadores', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Locadoras & Seminovos', segmentCategory: 'Corretor de Imóveis' },
      { label: 'Comércio Local', segmentCategory: 'Comércio & Varejo' },
    ],
    adTemplate: {
      title: 'Revisão Completa & Estética Automotiva com Garantia',
      caption:
        'Cuide do seu carro com diagnóstico transparente e entrega rápida. Agende seu horário pelo WhatsApp e evite imprevistos!',
    },
  },
  {
    id: 'marketing-trafego-pago',
    title: 'Marketing & Tráfego Pago',
    subtitle: 'Tráfego Pago, Social Media, Agência Full-Service, SEO, Copy e Lançamentos',
    icon: '📢',
    areas: [
      'Gestão de Tráfego Pago',
      'Social Media & Conteúdo',
      'Agência Full-Service',
      'SEO & Copywriting',
      'Lançamentos Digitais',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['prospeccao', 'anuncios', 'clientes', 'metas'],
    aiProfile: {
      objective: 'Prospectar novos clientes locais/digitais, criar copys de anúncios e escalar contratos mensais.',
      documentCollectionFocus: false,
      instruction:
        'Atue como estrategista de growth e marketing digital. Priorize captação rápida de leads (nome, WhatsApp e nicho), produção de criativos e propostas ágeis sem travar por burocracia documental.',
    },
    prospeccaoCategory: 'Tecnologia & Software',
    idealTargetAudiences: [
      { label: 'Clínicas Odontológicas', segmentCategory: 'Clínica Odontológica' },
      { label: 'Saúde & Clínicas', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Imobiliárias & Corretores', segmentCategory: 'Corretor de Imóveis' },
      { label: 'Restaurantes & Delivery', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Comércio & E-commerce', segmentCategory: 'Comércio & Varejo' },
    ],
    adTemplate: {
      title: 'Mais Clientes Todos os Dias com Tráfego & Posicionamento',
      caption:
        'Chega de depender só de indicação. Estruture seus anúncios e seu atendimento para gerar pedidos reais no WhatsApp toda semana!',
    },
  },
  {
    id: 'tecnologia-software',
    title: 'Tecnologia & Software',
    subtitle: 'Desenvolvimento Web/Apps, SaaS, Suporte TI, Automação/IA e Cibersegurança',
    icon: '💻',
    areas: [
      'Desenvolvimento Web & Apps',
      'SaaS / Produto Digital',
      'Suporte Técnico & TI',
      'Automação & IA',
      'Cibersegurança & Auditoria',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['prospeccao', 'metas', 'clientes', 'biblioteca'],
    aiProfile: {
      objective: 'Validar demanda B2B, agendar demos rápidas e converter planos recorrentes ou projetos.',
      documentCollectionFocus: false,
      instruction:
        'Atue como líder de produto e vendas tech. Mantenha o onboarding de leads ágil (nome, WhatsApp, dor técnica), evitando exigir coleta documental pesada antes da demonstração.',
    },
    prospeccaoCategory: 'Tecnologia & Software',
    idealTargetAudiences: [
      { label: 'Comércio & Varejo', segmentCategory: 'Comércio & Varejo' },
      { label: 'Consultoria & Gestão', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Saúde & Clínicas', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Indústria & Fabricação', segmentCategory: 'Indústria & Fabricação' },
      { label: 'Advocacia & Jurídico', segmentCategory: 'Advocacia & Jurídico' },
    ],
    adTemplate: {
      title: 'Sistemas, Automação & IA para Escalar sua Operação',
      caption:
        'Elimine planilhas manuais e ganhe velocidade com tecnologia sob medida para o seu negócio. Agende uma conversa rápida!',
    },
  },
  {
    id: 'educacao-cursos',
    title: 'Educação & Cursos',
    subtitle: 'Cursos Online, Escolas, Aulas Particulares, Idiomas e Mentoria',
    icon: '🎓',
    areas: [
      'Cursos Online / Infoprodutos',
      'Escola / Colégio',
      'Aulas Particulares & Reforço',
      'Idiomas',
      'Mentoria & Treinamento',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['anuncios', 'clientes', 'metas', 'biblioteca'],
    aiProfile: {
      objective: 'Captar alunos/mentorados, responder dúvidas no WhatsApp e acompanhar matrículas.',
      documentCollectionFocus: false,
      instruction:
        'Atue como especialista em captação educacional e infoprodutos. Priorize contato direto com interessados (nome e WhatsApp), scripts de conversão e matrículas sem fricção.',
    },
    prospeccaoCategory: 'Consultoria & Gestão',
    idealTargetAudiences: [
      { label: 'Empresas & Equipes (Treinamento)', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Tecnologia & Profissionais', segmentCategory: 'Tecnologia & Software' },
      { label: 'Clínicas & Especialistas', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Comércio & Vendedores', segmentCategory: 'Comércio & Varejo' },
      { label: 'Escritórios & Gestão', segmentCategory: 'Advocacia & Jurídico' },
    ],
    adTemplate: {
      title: 'Vagas Abertas: Aprenda na Prática e Acelere Resultados',
      caption:
        'Metodologia direta ao ponto com acompanhamento próximo para você evoluir de verdade. Garanta sua vaga pelo WhatsApp!',
    },
  },
  {
    id: 'beleza-estetica',
    title: 'Beleza & Estética',
    subtitle: 'Salão de Beleza, Barbearia, Estética Facial/Corporal, Nails e Maquiagem',
    icon: '✨',
    areas: [
      'Salão de Beleza',
      'Barbearia',
      'Estética Facial & Corporal',
      'Manicure & Nail Design',
      'Sobrancelha, Cílios & Maquiagem',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['anuncios', 'clientes', 'metas', 'financeiro'],
    aiProfile: {
      objective: 'Lotar a agenda da semana, divulgar transformações e reativar clientes no WhatsApp.',
      documentCollectionFocus: false,
      instruction:
        'Atue como gestor de estúdio de beleza e estética. O cadastro deve ser leve (apenas nome, WhatsApp e serviço favorito), sem solicitar CPF, RG ou documentação burocrática.',
    },
    prospeccaoCategory: 'Saúde & Clínicas',
    idealTargetAudiences: [
      { label: 'Comércio & Lojas Locais', segmentCategory: 'Comércio & Varejo' },
      { label: 'Clínicas & Bem-Estar', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Boutiques & Moda', segmentCategory: 'Comércio & Varejo' },
      { label: 'Eventos & Noivas', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Academias da Região', segmentCategory: 'Saúde & Clínicas' },
    ],
    adTemplate: {
      title: 'Realce sua Beleza • Horários Disponíveis esta Semana',
      caption:
        'Atendimento exclusivo para você sair se sentindo incrível. Reserve seu horário pelo WhatsApp com confirmação imediata!',
    },
  },
  {
    id: 'academia-fitness',
    title: 'Academia & Fitness',
    subtitle: 'Musculação, Personal Trainer, Crossfit, Pilates, Yoga e Artes Marciais',
    icon: '🏋️',
    areas: [
      'Academia / Musculação',
      'Personal Trainer',
      'Crossfit / Funcional',
      'Pilates & Yoga',
      'Artes Marciais & Dança',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['metas', 'anuncios', 'clientes', 'financeiro'],
    aiProfile: {
      objective: 'Converter aulas experimentais em planos mensais e manter alunos engajados.',
      documentCollectionFocus: false,
      instruction:
        'Atue como consultor fitness e retenção de alunos. Mantenha o registro de leads e alunos rápido (nome, WhatsApp e objetivo), sem burocracia documental.',
    },
    prospeccaoCategory: 'Saúde & Clínicas',
    idealTargetAudiences: [
      { label: 'Empresas (Convênio Bem-Estar)', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Clínicas & Fisioterapia', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Lojas de Suplementos & Moda', segmentCategory: 'Comércio & Varejo' },
      { label: 'Alimentação Saudável', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Condomínios & Bairros', segmentCategory: 'Corretor de Imóveis' },
    ],
    adTemplate: {
      title: 'Agende sua Aula Experimental Gratuita',
      caption:
        'Treino acompanhado de perto, energia lá em cima e plano ideal para o seu ritmo. Chame no WhatsApp e comece hoje!',
    },
  },
  {
    id: 'fotografia-audiovisual',
    title: 'Fotografia & Audiovisual',
    subtitle: 'Eventos, Ensaios, Produção de Vídeo/Reels, Edição e Produtos',
    icon: '📷',
    areas: [
      'Fotografia de Eventos',
      'Ensaios & Retratos',
      'Produção de Vídeo / Reels',
      'Edição & Pós-Produção',
      'Cobertura Comercial / Produtos',
    ],
    clientRegistrationMode: 'rapid',
    homePriorities: ['anuncios', 'prospeccao', 'clientes', 'metas'],
    aiProfile: {
      objective: 'Vender pacotes de ensaio/vídeo, mostrar portfólio e fechar recorrência com empresas.',
      documentCollectionFocus: false,
      instruction:
        'Atue como produtor comercial audiovisual. Priorize captação rápida de contatos (nome, WhatsApp, data/tipo de produção), divulgação visual e propostas objetivas sem burocracia.',
    },
    prospeccaoCategory: 'Tecnologia & Software',
    idealTargetAudiences: [
      { label: 'Restaurantes & Gastronomia', segmentCategory: 'Alimentação & Gastronomia' },
      { label: 'Clínicas & Estética', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Imobiliárias & Lançamentos', segmentCategory: 'Corretor de Imóveis' },
      { label: 'Lojas & E-commerce', segmentCategory: 'Comércio & Varejo' },
      { label: 'Empresas & Eventos B2B', segmentCategory: 'Consultoria & Gestão' },
    ],
    adTemplate: {
      title: 'Fotos & Vídeos Profissionais que Vendem pela Imagem',
      caption:
        'Eleve o nível da sua marca ou registre seus melhores momentos com qualidade cinematográfica. Peça orçamento no WhatsApp!',
    },
  },
];

// Compatibilidade com perfis legados salvos em localStorage / Firestore
const LEGACY_PROFESSION_ALIASES: Record<string, { professionId: string; defaultArea?: string }> = {
  'e-commerce & varejo': {
    professionId: 'varejo-lojas-mercadinhos',
    defaultArea: 'E-commerce / Loja Online',
  },
  'clinica odontologica': {
    professionId: 'saude-clinicas',
    defaultArea: 'Clínica Odontológica',
  },
  'psicologia & terapia': {
    professionId: 'saude-clinicas',
    defaultArea: 'Psicologia & Terapia',
  },
  'corretor de imoveis & imobiliario': {
    professionId: 'comercial-vendas',
    defaultArea: 'Corretor de Imóveis & Imobiliário',
  },
  'corretor de imoveis': {
    professionId: 'comercial-vendas',
    defaultArea: 'Corretor de Imóveis & Imobiliário',
  },
  'seguros & consorcios': {
    professionId: 'comercial-vendas',
    defaultArea: 'Seguros & Consórcios',
  },
  'prestacao de servicos gerais': {
    professionId: 'engenharia-construcao',
    defaultArea: 'Reformas & Manutenção Predial',
  },
  'comercio & varejo': {
    professionId: 'varejo-lojas-mercadinhos',
  },
  'advocacia & juridico': {
    professionId: 'direito-juridico',
  },
  'alimentacao & gastronomia': {
    professionId: 'gastronomia-alimentacao',
  },
  'industria & fabricacao': {
    professionId: 'industria-manufatura',
  },
  'consultoria & gestao': {
    professionId: 'comercial-vendas',
    defaultArea: 'Vendas Consultivas / High-Ticket',
  },
};

export const FALLBACK_FREE_PROFESSION_AREAS: string[] = [
  'Atendimento ao Cliente Final (B2C)',
  'Atendimento a Empresas (B2B)',
  'Consultoria Especializada',
  'Vendas & Prospecção Comercial',
  'Serviços Recorrentes / Mensalidade',
  'Atendimento Online / Remoto',
];

export interface ResolvedProfessionContext {
  config: ProfessionConfig | null;
  professionTitle: string;
  areaTitle: string;
  clientRegistrationMode: ClientRegistrationMode;
  detectedClientRegistrationMode: ClientRegistrationMode;
  isModeOverridden: boolean;
  homePriorities: HomePriorityKey[];
  aiProfile: ProfessionAiProfile;
  prospeccaoCategory: string;
  idealTargetAudiences: TargetAudienceSuggestion[];
  adTemplate: ProfessionAdTemplate;
  isCustomFreeText: boolean;
}

export function resolveProfessionConfig(
  rawProfession?: string | null,
  rawArea?: string | null,
  modeOverride?: ClientRegistrationMode | null
): ResolvedProfessionContext {
  const cleanProf = sanitizeCustomProfessionText(rawProfession, 100);
  const cleanArea = sanitizeCustomProfessionText(rawArea, 120);
  const normProf = normalizeProfessionText(cleanProf);
  const validOverride: ClientRegistrationMode | null =
    modeOverride === 'full' || modeOverride === 'rapid' ? modeOverride : null;

  let matched: ProfessionConfig | null = null;
  let inferredAreaFromLegacy: string | undefined;

  if (normProf) {
    // 1. Match exato por id ou título
    matched =
      PROFESSIONS_CONFIG.find(
        (p) => p.id === normProf || normalizeProfessionText(p.title) === normProf
      ) || null;

    // 2. Match via aliases legados
    if (!matched && LEGACY_PROFESSION_ALIASES[normProf]) {
      const alias = LEGACY_PROFESSION_ALIASES[normProf];
      matched = PROFESSIONS_CONFIG.find((p) => p.id === alias.professionId) || null;
      inferredAreaFromLegacy = alias.defaultArea;
    }

    // 3. Match parcial por título ou subnicho (areas)
    if (!matched) {
      matched =
        PROFESSIONS_CONFIG.find(
          (p) =>
            normalizeProfessionText(p.title).includes(normProf) ||
            normProf.includes(normalizeProfessionText(p.title)) ||
            p.areas.some((a) => normalizeProfessionText(a) === normProf)
        ) || null;
    }
  }

  if (matched) {
    const isCustomSubniche =
      Boolean(cleanArea) &&
      !matched.areas.some((a) => normalizeProfessionText(a) === normalizeProfessionText(cleanArea));
    // Se a profissão fixa for 'rapid' mas o subnicho manual exigir contrato/documentos (ex: Locação), promove para 'full'
    const detectedMode: ClientRegistrationMode =
      matched.clientRegistrationMode === 'rapid' &&
      isCustomSubniche &&
      classifyCustomClientRegistrationMode('', cleanArea) === 'full'
        ? 'full'
        : matched.clientRegistrationMode;
    const effectiveMode = validOverride || detectedMode;
    const isOverridden = Boolean(validOverride && validOverride !== detectedMode);
    const effectiveAiProfile: ProfessionAiProfile = isOverridden
      ? {
          objective: matched.aiProfile.objective,
          documentCollectionFocus: effectiveMode === 'full',
          instruction:
            effectiveMode === 'full'
              ? `Atue como especialista em ${matched.title}. Este perfil usa Ficha Completa de clientes: oriente a coleta organizada de dados (nome, telefone, e-mail, CPF/CNPJ, RG e endereço) para propostas e contratos.`
              : `Atue como especialista em ${matched.title}. Este perfil usa Ficha Rápida de clientes: priorize agilidade (nome e WhatsApp), sem exigir documentação extensa a menos que o usuário peça.`,
        }
      : matched.aiProfile;

    return {
      config: matched,
      professionTitle: matched.title,
      areaTitle: cleanArea || inferredAreaFromLegacy || matched.areas[0] || 'Geral',
      clientRegistrationMode: effectiveMode,
      detectedClientRegistrationMode: detectedMode,
      isModeOverridden: isOverridden,
      homePriorities: matched.homePriorities,
      aiProfile: effectiveAiProfile,
      prospeccaoCategory: matched.prospeccaoCategory,
      idealTargetAudiences: matched.idealTargetAudiences,
      adTemplate: matched.adTemplate,
      isCustomFreeText: false,
    };
  }

  // Fallback inteligente para profissão/subnicho digitados livremente com classificação determinística
  const displayProf = cleanProf || 'Atendimento Comercial';
  const displayArea = cleanArea || displayProf;
  const detectedMode = classifyCustomClientRegistrationMode(cleanProf, cleanArea);
  const effectiveMode = validOverride || detectedMode;
  const isOverridden = Boolean(validOverride && validOverride !== detectedMode);
  const isFull = effectiveMode === 'full';

  return {
    config: null,
    professionTitle: displayProf,
    areaTitle: displayArea,
    clientRegistrationMode: effectiveMode,
    detectedClientRegistrationMode: detectedMode,
    isModeOverridden: isOverridden,
    homePriorities: isFull
      ? ['clientes', 'metas', 'prospeccao', 'financeiro']
      : ['metas', 'clientes', 'anuncios', 'prospeccao'],
    aiProfile: isFull
      ? {
          objective: `Apoiar atendimento consultivo, propostas e gestão de clientes em ${displayProf}${cleanArea ? ` (${cleanArea})` : ''}.`,
          documentCollectionFocus: true,
          instruction: `Atue como especialista comercial e operacional em ${displayProf}${cleanArea ? ` com foco em ${cleanArea}` : ''}. Como este perfil opera com Ficha Completa, oriente o registro estruturado do cliente (nome, telefone, e-mail, CPF/CNPJ, RG e endereço) quando relevante para contratos e propostas.`,
        }
      : {
          objective: `Apoiar a rotina comercial, atendimento ágil e vendas em ${displayProf}${cleanArea ? ` (${cleanArea})` : ''}.`,
          documentCollectionFocus: false,
          instruction: `Atue como copiloto comercial prático especializado em ${displayProf}${cleanArea ? ` (${cleanArea})` : ''}. Mantenha o cadastro ágil (nome e WhatsApp por padrão), sem exigir documentação extensa a menos que o usuário peça.`,
        },
    prospeccaoCategory: cleanProf || 'Todas as Profissões',
    idealTargetAudiences: [
      { label: 'Comércio & Varejo', segmentCategory: 'Comércio & Varejo' },
      { label: 'Consultoria & Gestão', segmentCategory: 'Consultoria & Gestão' },
      { label: 'Tecnologia & Software', segmentCategory: 'Tecnologia & Software' },
      { label: 'Saúde & Clínicas', segmentCategory: 'Saúde & Clínicas' },
      { label: 'Alimentação & Gastronomia', segmentCategory: 'Alimentação & Gastronomia' },
    ],
    adTemplate: {
      title: `Serviços Especializados em ${displayProf}`,
      caption: `Soluções sob medida em ${displayProf}${cleanArea ? ` (${cleanArea})` : ''} com atendimento ágil e foco em resultados reais. Chame no WhatsApp e solicite um orçamento!`,
    },
    isCustomFreeText: true,
  };
}

export const PROSPECCAO_FILTER_PROFESSIONS: string[] = [
  'Todas as Profissões',
  ...Array.from(
    new Set([
      ...PROFESSIONS_CONFIG.map((p) => p.title),
      'Corretor de Imóveis',
      'Clínica Odontológica',
      'Comércio & Varejo',
      'Consultoria & Gestão',
      'Indústria & Fabricação',
      'Advocacia & Jurídico',
      'Alimentação & Gastronomia',
    ])
  ),
];
