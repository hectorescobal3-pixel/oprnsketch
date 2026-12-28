export interface RawProfessionContextInput {
  profession?: string | null;
  areaAtuacao?: string | null;
  segment?: string | null;
  fallbackProfession?: string;
}

export interface UniversalProfessionContext {
  profileProfession: string;
  profileArea: string;
  hasSpecificArea: boolean;
  primarySpecialty: string;
  professionSignature: string;
  contextSummaryLine: string;
  universalSemanticDirective: string;
}

const CUSTOM_PROFESSION_SENTINEL_RE = /^(__custom_profession__|outra profiss[aã]o.*)$/i;
const CUSTOM_AREA_SENTINEL_RE = /^(__custom_area__|outro(\s+subnicho.*)?)$/i;

function normalizeSignaturePart(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveUniversalProfessionContext(
  input: RawProfessionContextInput
): UniversalProfessionContext {
  const fallbackProf = input.fallbackProfession || 'Profissional / Gestor de Negócios';
  const rawProf = String(input.profession || '').trim();
  const profileProfession =
    rawProf && !CUSTOM_PROFESSION_SENTINEL_RE.test(rawProf)
      ? rawProf.slice(0, 120)
      : fallbackProf;

  const rawArea = String(input.areaAtuacao || input.segment || '').trim();
  const profileArea =
    rawArea && !CUSTOM_AREA_SENTINEL_RE.test(rawArea)
      ? rawArea.slice(0, 140)
      : 'Geral';

  const hasSpecificArea =
    Boolean(profileArea) &&
    profileArea.toLowerCase() !== 'geral' &&
    profileArea.toLowerCase() !== profileProfession.toLowerCase();

  const primarySpecialty = hasSpecificArea ? profileArea : profileProfession;
  const professionSignature = `${normalizeSignaturePart(profileProfession)}::${normalizeSignaturePart(profileArea)}`;

  const contextSummaryLine = hasSpecificArea
    ? `Subnicho / Especialidade Principal (PRIORIDADE MÁXIMA): "${profileArea}" | Profissão Base: "${profileProfession}".`
    : `Profissão / Especialidade Principal (PRIORIDADE MÁXIMA): "${profileProfession}".`;

  const universalSemanticDirective =
    `ADEQUAÇÃO UNIVERSAL E ISOLAMENTO ESTRITO DE DOMÍNIO (REGRA INVIOLÁVEL PARA ALYA E TODOS OS ESPECIALISTAS): ` +
    `1) Opere RESTRITAMENTE dentro da profissão base ("${profileProfession}") e, com prioridade máxima, do subnicho/especialidade real do usuário ("${primarySpecialty}"). ` +
    `2) ISOLAMENTO ZERO-VAZAMENTO: É PROIBIDO misturar vocabulário, exemplos, analogias, rotinas, regras ou abordagens de outras profissões ou mercados não relacionados ao trabalho atual do usuário. ` +
    `3) Mesmo quando especialistas de apoio forem acionados (Vendas, Marketing, Anúncios, Finanças, Estratégia ou Prospecção), traduza TODAS as orientações exclusivamente para a realidade prática de "${primarySpecialty}" — nunca use exemplos genéricos de outros mercados. ` +
    `4) Quando o subnicho for digitado manualmente, informal, regional ou diferente de categorias tradicionais, interprete seu significado real pelo contexto e cruze automaticamente com o que o usuário relatar sobre o cliente final (necessidade, orçamento, dúvida, prazo ou objeção) para orientar atendimento, vendas, divulgação, prospecção ou precificação.`;

  return {
    profileProfession,
    profileArea,
    hasSpecificArea,
    primarySpecialty,
    professionSignature,
    contextSummaryLine,
    universalSemanticDirective,
  };
}
