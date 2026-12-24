import { normalizeProfessionText, sanitizeCustomProfessionText } from './professionsConfig';

export interface PlaybookItem {
  id: string;
  title: string;
  agent: string;
  text: string;
}

export interface DynamicPlaybooksBundle {
  categoryLabel: string;
  profileDisplay: string;
  placeholder: string;
  playbooks: PlaybookItem[];
}

interface PlaybookMatcher {
  key: string;
  categoryLabel: string;
  stems: string[];
  placeholder: string;
  build: (profLabel: string, areaLabel: string) => PlaybookItem[];
}

const PLAYBOOK_MATCHERS: PlaybookMatcher[] = [
  {
    key: 'imobiliaria-locacao',
    categoryLabel: 'Imobiliária, Aluguéis & Locação',
    stems: [
      'alug',
      'locac',
      'inquilin',
      'imobil',
      'imovei',
      'corretor de imov',
      'condomin',
      'fiador',
      'caucao',
      'temporada',
    ],
    placeholder:
      'Descreva o cenário (ex: interessado no imóvel que pediu desconto no aluguel ou parcelamento da caução)',
    build: () => [
      {
        id: 'pb-imob-visita',
        title: 'Agendamento de Visita e Qualificação',
        agent: 'Lana • Vendas',
        text: 'Olá! O imóvel ainda está disponível e tem ótima localização. Para agilizar sua visita, qual o melhor dia/horário para você e qual modalidade de garantia prefere utilizar (caução, seguro-fiança ou fiador)?',
      },
      {
        id: 'pb-imob-garantia',
        title: 'Negociação de Aluguel e Garantia (Caução)',
        agent: 'Lana • Vendas + Mike',
        text: 'O valor do aluguel já está alinhado ao padrão da região. Em vez de reduzir o valor mensal, posso verificar com o proprietário uma condição facilitada na entrada ou na modalidade de garantia para fecharmos com segurança ainda esta semana.',
      },
      {
        id: 'pb-imob-fechamento',
        title: 'Follow-up de Fechamento de Contrato',
        agent: 'Lana • Vendas',
        text: 'Olá! Passando para saber o que achou do imóvel após a visita. Caso queira reservar a unidade, consigo priorizar a análise cadastral hoje e já encaminhar a minuta do contrato de locação.',
      },
    ],
  },
  {
    key: 'juridico',
    categoryLabel: 'Jurídico, Advocacia & Despachante',
    stems: ['advog', 'jurid', 'direito', 'cartor', 'despachant', 'trabalhist', 'previdenc', 'civel', 'tributar'],
    placeholder:
      'Descreva o cenário (ex: cliente que pediu análise do caso antes de assinar o contrato de honorários)',
    build: () => [
      {
        id: 'pb-jur-consulta',
        title: 'Primeiro Atendimento e Agendamento de Consulta',
        agent: 'Lana • Vendas',
        text: 'Olá! Para avaliar seu caso com segurança técnica e indicar o melhor caminho jurídico, precisamos de uma consulta de análise documental. Prefere agendar presencialmente ou por videochamada nesta semana?',
      },
      {
        id: 'pb-jur-honorarios',
        title: 'Defesa de Honorários e Segurança Jurídica',
        agent: 'Lana • Vendas + Mike',
        text: 'Nossos honorários contemplam o acompanhamento estratégico completo do processo, análise minuciosa de provas e transparência em cada etapa. Podemos estruturar o parcelamento da entrada para iniciar o protocolo imediatamente.',
      },
      {
        id: 'pb-jur-docs',
        title: 'Follow-up de Documentação e Procuração',
        agent: 'Lana • Vendas',
        text: 'Olá! Tudo certo com a proposta de atendimento? Assim que recebermos os documentos básicos e a procuração assinada, já damos entrada nos trâmites iniciais para proteger seus prazos.',
      },
    ],
  },
  {
    key: 'contabilidade-financas',
    categoryLabel: 'Contabilidade, Finanças & Perícia',
    stems: ['contab', 'contador', 'financ', 'perit', 'pericia', 'auditor', 'fiscal', 'imposto'],
    placeholder:
      'Descreva o cenário (ex: empresário com receio de trocar de contabilidade ou questionando honorários)',
    build: () => [
      {
        id: 'pb-cont-troca',
        title: 'Quebra de Objeção na Troca de Contabilidade',
        agent: 'Lana • Vendas',
        text: 'Fique tranquilo: nós cuidamos de toda a transição com o escritório anterior sem paralisar sua emissão de notas ou folha. O que você mais precisa resolver hoje — reduzir impostos ou ter atendimento mais próximo?',
      },
      {
        id: 'pb-cont-valor',
        title: 'Defesa de Honorários e Economia Tributária',
        agent: 'Lana • Vendas + Mike',
        text: 'Mais do que cumprir obrigações fiscais, nosso trabalho é revisar seu enquadramento tributário para evitar impostos pagos a maior e multas. O ganho em organização e economia costuma superar o valor da mensalidade.',
      },
      {
        id: 'pb-cont-followup',
        title: 'Follow-up Pós-Diagnóstico Fiscal',
        agent: 'Lana • Vendas',
        text: 'Olá! Conseguiu revisar a proposta que enviamos? Se aprovarmos até o fim desta semana, já iniciamos o checklist de documentos para virar a competência sem atrasos.',
      },
    ],
  },
  {
    key: 'saude-clinicas',
    categoryLabel: 'Saúde, Clínicas & Bem-Estar',
    stems: ['saude', 'clinic', 'odonto', 'dentist', 'psicol', 'medic', 'fisiot', 'nutric', 'fonoaud', 'terap', 'veterin'],
    placeholder:
      'Descreva o cenário (ex: paciente que fez avaliação e ficou de confirmar o início do tratamento)',
    build: () => [
      {
        id: 'pb-saude-agendamento',
        title: 'Confirmação de Avaliação / Primeira Consulta',
        agent: 'Lana • Vendas',
        text: 'Olá! Será um prazer cuidar de você. Temos horários disponíveis nesta semana para sua avaliação inicial com atendimento individualizado. Qual período funciona melhor para você: manhã ou tarde?',
      },
      {
        id: 'pb-saude-plano',
        title: 'Esclarecimento do Plano de Tratamento',
        agent: 'Lana • Vendas + Mike',
        text: 'O plano indicado prioriza resultado duradouro, segurança e acompanhamento próximo em todas as sessões. Se quiser facilitar o início, podemos dividir o investimento conforme as etapas do tratamento.',
      },
      {
        id: 'pb-saude-retorno',
        title: 'Retorno Humanizado Pós-Avaliação',
        agent: 'Lana • Vendas',
        text: 'Olá! Passando com carinho para saber se ficou alguma dúvida sobre a avaliação que realizamos. Quando quiser dar o primeiro passo, já deixo seu horário reservado com nossa equipe.',
      },
    ],
  },
  {
    key: 'engenharia-arquitetura',
    categoryLabel: 'Engenharia, Arquitetura & Obras',
    stems: ['engenh', 'arquitet', 'obra', 'construtor', 'reforma', 'laudo', 'topograf', 'regulariz'],
    placeholder:
      'Descreva o cenário (ex: cliente comparando orçamento de projeto ou pedindo prazo menor na obra)',
    build: () => [
      {
        id: 'pb-eng-visita',
        title: 'Agendamento de Visita Técnica / Levantamento',
        agent: 'Lana • Vendas',
        text: 'Olá! Para montar um orçamento preciso e evitar surpresas na execução, o ideal é fazermos um breve levantamento técnico no local (ou via planta). Qual o melhor dia desta semana para alinharmos?',
      },
      {
        id: 'pb-eng-orcamento',
        title: 'Defesa de Orçamento Técnico e Cronograma',
        agent: 'Lana • Vendas + Mike',
        text: 'Nosso orçamento detalha especificações técnicas, normas aplicáveis e cronograma realista para evitar retrabalho e custos extras na obra. Podemos ajustar o faseamento das entregas para caber no seu fluxo.',
      },
      {
        id: 'pb-eng-followup',
        title: 'Follow-up de Aprovação de Projeto',
        agent: 'Lana • Vendas',
        text: 'Olá! Conseguiu analisar a proposta técnica e o cronograma? Aprovando nesta semana, já reservamos a equipe para iniciar o levantamento e o projeto executivo.',
      },
    ],
  },
  {
    key: 'beleza-estetica',
    categoryLabel: 'Beleza, Estética & Barbearia',
    stems: ['belez', 'estetic', 'salao', 'barbear', 'barber', 'manicure', 'sobrancelh', 'cilios', 'cabeleireir', 'spa'],
    placeholder:
      'Descreva o cenário (ex: cliente que perguntou o preço no WhatsApp e não respondeu mais)',
    build: () => [
      {
        id: 'pb-bel-agenda',
        title: 'Resposta Rápida com Horários Disponíveis',
        agent: 'Lana • Vendas',
        text: 'Oi! Tudo bem? O procedimento inclui preparo completo e acabamento caprichado para durar muito mais. Ainda tenho dois horários livres nesta semana — quer que eu já reserve um deles para você?',
      },
      {
        id: 'pb-bel-combo',
        title: 'Apresentação de Pacote sem Queimar Preço',
        agent: 'Lana • Vendas + Mike',
        text: 'Trabalhamos com produtos de primeira linha e atendimento exclusivo no seu horário. Em vez de baixar o valor avulso, temos um combo/pacote de manutenção que sai muito mais vantajoso para você.',
      },
      {
        id: 'pb-bel-retorno',
        title: 'Lembrete de Retorno e Manutenção',
        agent: 'Lana • Vendas',
        text: 'Oi! Já está chegando o período ideal da sua manutenção para manter o resultado impecável. Quer garantir seu horário preferido antes que a agenda da semana feche?',
      },
    ],
  },
  {
    key: 'marketing-design-tech',
    categoryLabel: 'Marketing, Design & Tecnologia',
    stems: ['market', 'design', 'social media', 'trafego', 'anunc', 'fotograf', 'video', 'audiovisual', 'branding', 'agenc', 'software', 'tecnolog'],
    placeholder:
      'Descreva o cenário (ex: cliente querendo fechar pacote mensal de gestão/criativos com desconto)',
    build: () => [
      {
        id: 'pb-mkt-diagnostico',
        title: 'Diagnóstico Rápido Antes da Proposta',
        agent: 'Lana • Vendas',
        text: 'Olá! Antes de passar um valor fechado, quero entender exatamente seu objetivo nos próximos 90 dias (mais clientes, posicionamento ou lançamento). Podemos fazer uma call rápida de 15 minutos para desenhar o escopo ideal?',
      },
      {
        id: 'pb-mkt-escopo',
        title: 'Defesa de Escopo e Retorno (ROI)',
        agent: 'Lana • Vendas + Mike',
        text: 'Nosso foco não é apenas entregar peças soltas, mas construir uma estrutura que gere clientes de forma previsível. Se precisar adequar o investimento inicial, podemos começar com um escopo enxuto e escalar conforme o retorno.',
      },
      {
        id: 'pb-mkt-followup',
        title: 'Follow-up de Aprovação de Proposta',
        agent: 'Lana • Vendas',
        text: 'Olá! Passando para confirmar se a proposta ficou alinhada com o que vocês buscam. Aprovando hoje, já agendamos o briefing inicial e o calendário das primeiras entregas.',
      },
    ],
  },
  {
    key: 'comercial-vendas',
    categoryLabel: 'Comercial, Vendas & Representação',
    stems: ['comercial', 'vend', 'representac', 'sdr', 'b2b', 'segur', 'consorc', 'high-ticket'],
    placeholder:
      'Descreva o cenário (ex: comprador que pediu desconto maior ou disse que vai pensar)',
    build: () => [
      {
        id: 'pb-vnd-objecao',
        title: 'Quebra de Objeção: "Vou Pensar"',
        agent: 'Lana • Vendas',
        text: 'Perfeito! Só para eu te ajudar a decidir com clareza: o que falta validar hoje — é a condição comercial, o prazo ou algum detalhe da proposta? Posso ajustar um ponto agora mesmo.',
      },
      {
        id: 'pb-vnd-preco',
        title: 'Defesa de Preço Sem Queimar Margem',
        agent: 'Lana • Vendas + Mike',
        text: 'Nosso valor já inclui atendimento dedicado, suporte pós-venda e garantia completa de entrega. Em vez de reduzir a qualidade ou queimar margem, consigo facilitar a condição de pagamento para fecharmos esta semana.',
      },
      {
        id: 'pb-vnd-followup',
        title: 'Follow-up Objetivo Pós-Proposta',
        agent: 'Lana • Vendas',
        text: 'Olá! Passando para confirmar se a proposta comercial ficou clara. Se aprovarmos hoje, já garanto as condições combinadas e priorizamos o início do atendimento. Posso encaminhar o fechamento?',
      },
    ],
  },
];

export function getDynamicPlaybooksForProfile(
  rawProfession?: string | null,
  rawSegment?: string | null
): DynamicPlaybooksBundle {
  const cleanProf = sanitizeCustomProfessionText(rawProfession, 100);
  const cleanArea = sanitizeCustomProfessionText(rawSegment, 120);
  const combinedNorm = normalizeProfessionText(`${cleanProf} ${cleanArea}`);
  const displayProf = cleanProf || 'seu negócio';
  const profileDisplay =
    cleanProf && cleanArea && normalizeProfessionText(cleanArea) !== normalizeProfessionText(cleanProf)
      ? `${cleanProf} • ${cleanArea}`
      : cleanProf || cleanArea || 'Atendimento Comercial';

  if (combinedNorm) {
    for (const matcher of PLAYBOOK_MATCHERS) {
      if (matcher.stems.some((stem) => combinedNorm.includes(stem))) {
        return {
          categoryLabel: matcher.categoryLabel,
          profileDisplay,
          placeholder: matcher.placeholder,
          playbooks: matcher.build(displayProf, cleanArea),
        };
      }
    }
  }

  // Fallback personalizado para qualquer profissão/subnicho manual fora das categorias mapeadas
  const areaSuffix =
    cleanArea && normalizeProfessionText(cleanArea) !== normalizeProfessionText(displayProf)
      ? ` (${cleanArea})`
      : '';

  return {
    categoryLabel: profileDisplay,
    profileDisplay,
    placeholder: `Descreva o cenário em ${displayProf}${areaSuffix} (ex: cliente pediu desconto, prazo ou ficou de responder)`,
    playbooks: [
      {
        id: 'pb-custom-objecao',
        title: `Quebra de Objeção em ${displayProf}`,
        agent: 'Lana • Vendas',
        text: `Perfeito! Para eu te ajudar com o melhor atendimento em ${displayProf}${areaSuffix}: o que falta alinhar hoje — o valor, o prazo ou algum detalhe do serviço? Posso ajustar agora mesmo para facilitar sua decisão.`,
      },
      {
        id: 'pb-custom-valor',
        title: `Defesa de Valor em ${displayProf}`,
        agent: 'Lana • Vendas + Mike',
        text: `Nosso trabalho em ${displayProf}${areaSuffix} já inclui atendimento dedicado, cuidado em cada detalhe e garantia de qualidade. Em vez de reduzir o padrão, podemos combinar uma condição facilitada para você começar ainda esta semana.`,
      },
      {
        id: 'pb-custom-followup',
        title: `Follow-up Pós-Orçamento (${displayProf})`,
        agent: 'Lana • Vendas',
        text: `Olá! Passando para saber se ficou alguma dúvida sobre o orçamento de ${displayProf}${areaSuffix}. Se quiser confirmar hoje, já reservo sua vaga na agenda para iniciarmos o atendimento.`,
      },
    ],
  };
}
