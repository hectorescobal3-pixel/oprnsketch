import nodemailer from 'nodemailer';

import { SecretsVault } from './secrets-vault';

export interface PaymentInitiatedEmailParams {
  to: string;
  name?: string;
  planName: string;
  amountFormatted: string;
  checkoutUrl?: string | null;
}

export interface PaymentConfirmedEmailParams {
  to: string;
  name?: string;
  planName: string;
  isLifetime: boolean;
  nextBillingDate?: string | null;
}

export interface RenewalReminderEmailParams {
  to: string;
  name?: string;
  dueDate: string;
  checkoutUrl?: string | null;
}

export type RenewalReminder3DaysEmailParams = RenewalReminderEmailParams;
export type Overdue7DaysEmailParams = RenewalReminderEmailParams;

export interface CheckoutActivationEmailParams {
  to: string;
  name?: string;
  planName: string;
  isLifetime: boolean;
  activationUrl: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toSafeHttpUrl(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function getSmtpConfig() {
  const host = (process.env.SMTP_HOST || '').trim();
  const parsedPort = Number.parseInt(process.env.SMTP_PORT || '587', 10);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 587;
  const user = (process.env.SMTP_USER || '').trim();
  const pass = SecretsVault.get('SMTP_PASS') || process.env.SMTP_PASS || '';
  const from = (process.env.SMTP_FROM || user || 'ESCORP I.D.S. <escorpsystems@gmail.com>').trim();
  return { host, port, user, pass, from };
}

function formatDisplayDate(isoOrText?: string | null): string {
  if (!isoOrText) return '';
  const parsed = new Date(isoOrText);
  if (Number.isNaN(parsed.getTime())) return isoOrText;
  return parsed.toLocaleDateString('pt-BR');
}

async function dispatchEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<{ delivered: boolean; dryRun: boolean }> {
  const { host, port, user, pass, from } = getSmtpConfig();

  if (!host || !user || !pass) {
    const missingVars = [
      !host ? 'SMTP_HOST' : null,
      !user ? 'SMTP_USER' : null,
      !pass ? 'SMTP_PASS' : null,
    ].filter(Boolean);
    console.info(
      `[EmailService:dry-run] missing=${missingVars.join(',')} | to=${params.to} | subject="${params.subject}"`
    );
    return { delivered: false, dryRun: true };
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  await transporter.sendMail({
    from,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });

  return { delivered: true, dryRun: false };
}

export async function sendPaymentInitiatedEmail(
  params: PaymentInitiatedEmailParams
): Promise<{ delivered: boolean; dryRun: boolean }> {
  const cleanName = params.name?.trim() || '';
  const greeting = cleanName ? `Olá, ${cleanName}` : 'Olá';
  const safeCheckoutUrl = toSafeHttpUrl(params.checkoutUrl);
  const linkLine = safeCheckoutUrl
    ? `Conclua seu pagamento pelo link seguro: ${safeCheckoutUrl}`
    : 'Acesse sua conta no opensketch para concluir o pagamento.';
  const htmlLink = safeCheckoutUrl
    ? `<p><a href="${escapeHtml(safeCheckoutUrl)}" style="color:#2C4863;font-weight:700;">Concluir pagamento no PagBank</a></p>`
    : '';

  return dispatchEmail({
    to: params.to,
    subject: `opensketch • Pagamento iniciado (${params.planName})`,
    text: `${greeting},\n\nSeu checkout para o ${params.planName} (${params.amountFormatted}) foi iniciado no opensketch.\n${linkLine}\n\nEquipe opensketch • ESCORP I.D.S.`,
    html: `<p>${escapeHtml(greeting)},</p><p>Seu checkout para o <strong>${escapeHtml(params.planName)}</strong> (<strong>${escapeHtml(params.amountFormatted)}</strong>) foi iniciado no opensketch.</p>${htmlLink}<p>Equipe opensketch • ESCORP I.D.S.</p>`,
  });
}

export async function sendPaymentConfirmedEmail(
  params: PaymentConfirmedEmailParams
): Promise<{ delivered: boolean; dryRun: boolean }> {
  const cleanName = params.name?.trim() || '';
  const greeting = cleanName ? `Olá, ${cleanName}` : 'Olá';
  const appUrl = toSafeHttpUrl(process.env.APP_URL) || 'https://opensketch-e7eb1.web.app';
  const formattedNextBilling = formatDisplayDate(params.nextBillingDate);

  const subject = params.isLifetime
    ? 'Pagamento confirmado e acesso liberado — Plano Completo Vitalício no opensketch'
    : 'Pagamento confirmado e acesso liberado — Plano Essencial Mensal (30 dias) no opensketch';

  const unlockedToolsText = params.isLifetime
    ? 'Ferramentas liberadas: 100% do ambiente Meu Trabalho, ambiente Minha Empresa & Gestão B2B, Centro de Inteligência Financeira & Margem, Prospecção & Mercado B2B, Biblioteca & Playbooks e até 150 consultas de IA/mês.'
    : 'Ferramentas liberadas: 100% do ambiente Meu Trabalho, Prospecção & Mercado B2B (leads + IA), Biblioteca & Playbooks Comerciais e até 100 consultas de IA/mês.';

  const unlockedToolsHtml = params.isLifetime
    ? '<p><strong>Ferramentas liberadas:</strong> 100% do ambiente Meu Trabalho, Minha Empresa &amp; Gestão B2B, Centro de Inteligência Financeira &amp; Margem, Prospecção &amp; Mercado B2B, Biblioteca &amp; Playbooks e até 150 consultas de IA/mês.</p>'
    : '<p><strong>Ferramentas liberadas:</strong> 100% do ambiente Meu Trabalho, Prospecção &amp; Mercado B2B (leads + IA), Biblioteca &amp; Playbooks Comerciais e até 100 consultas de IA/mês.</p>';

  const planDetailsText = params.isLifetime
    ? `Seu pagamento único foi confirmado e o seu Plano Completo Vitalício já está ativo, sem mensalidades e sem data de vencimento.\n\n${unlockedToolsText}`
    : `Seu pagamento via PIX foi confirmado e o seu Plano Essencial Mensal já está ativo e válido por 30 dias.${
        formattedNextBilling ? ` A próxima renovação está prevista para ${formattedNextBilling}.` : ''
      } Para sua tranquilidade, enviaremos lembretes automáticos por e-mail 7 dias antes, 3 dias antes, no dia do vencimento e 3 dias após caso não haja renovação.\n\n${unlockedToolsText}`;

  const planDetailsHtml = params.isLifetime
    ? `<p>Seu pagamento único foi confirmado e o seu <strong>Plano Completo Vitalício</strong> já está ativo, sem mensalidades e sem data de vencimento.</p>${unlockedToolsHtml}`
    : `<p>Seu pagamento via PIX foi confirmado e o seu <strong>Plano Essencial Mensal</strong> já está ativo e válido por 30 dias.${
        formattedNextBilling
          ? ` A próxima renovação está prevista para <strong>${escapeHtml(formattedNextBilling)}</strong>.`
          : ''
      } Para sua tranquilidade, enviaremos lembretes automáticos por e-mail 7 dias antes, 3 dias antes, no dia do vencimento e 3 dias após caso não haja renovação.</p>${unlockedToolsHtml}`;

  const accessText = `Entre na plataforma usando a mesma conta utilizada na compra: ${appUrl}`;
  const closingText = 'Obrigado pela escolha. A ESCORP I.D.S. agradece a sua confiança.';

  const escapedAppUrl = escapeHtml(appUrl);
  const accessHtml = `<p>Entre na plataforma utilizando a mesma conta usada na compra:</p><p><a href="${escapedAppUrl}" style="display:inline-block;padding:12px 20px;background-color:#2C4863;color:#FFFFFF;text-decoration:none;border-radius:8px;font-weight:700;">Acessar o opensketch</a></p><p style="font-size:13px;color:#475569;">Ou acesse pelo link direto: <a href="${escapedAppUrl}" style="color:#2C4863;">${escapedAppUrl}</a></p>`;
  const closingHtml = '<p style="margin-top:20px;"><strong>Obrigado pela escolha. A ESCORP I.D.S. agradece a sua confiança.</strong></p>';

  return dispatchEmail({
    to: params.to,
    subject,
    text: `${greeting},\n\n${planDetailsText}\n\n${accessText}\n\n${closingText}`,
    html: `<p>${escapeHtml(greeting)},</p>${planDetailsHtml}${accessHtml}${closingHtml}`,
  });
}

export async function sendRenewalReminder7DaysEmail(
  params: RenewalReminderEmailParams
): Promise<{ delivered: boolean; dryRun: boolean }> {
  const cleanName = params.name?.trim() || '';
  const greeting = cleanName ? `Olá, ${cleanName}` : 'Olá';
  const formattedDue = formatDisplayDate(params.dueDate);
  const appUrl = toSafeHttpUrl(process.env.APP_URL) || 'https://opensketch-e7eb1.web.app';
  const renewUrl = toSafeHttpUrl(params.checkoutUrl) || `${appUrl.replace(/\/$/, '')}/planos`;

  const escapedRenewUrl = escapeHtml(renewUrl);
  const escapedAppUrl = escapeHtml(appUrl);

  return dispatchEmail({
    to: params.to,
    subject: `opensketch • Seu Plano Mensal vence em 7 dias (${formattedDue})`,
    text: `${greeting},\n\nSeu Plano Essencial Mensal (PIX avulso de 30 dias) vence em ${formattedDue} (daqui a 7 dias). Você pode renovar antecipadamente via PIX a qualquer momento para manter suas ferramentas liberadas sem interrupção.\n\nRenovar por +30 dias via PIX: ${renewUrl}\nEntrar na plataforma: ${appUrl}\n\nEquipe opensketch • ESCORP I.D.S.`,
    html: `<p>${escapeHtml(greeting)},</p><p>Seu <strong>Plano Essencial Mensal</strong> (PIX avulso de 30 dias) vence em <strong>${escapeHtml(formattedDue)}</strong> (daqui a 7 dias).</p><p>Renove antecipadamente via PIX para manter o Prospecção &amp; Mercado B2B, Biblioteca &amp; Playbooks e suas consultas de IA ativos sem interrupção.</p><p><a href="${escapedRenewUrl}" style="display:inline-block;padding:12px 20px;background-color:#2C4863;color:#FFFFFF;text-decoration:none;border-radius:8px;font-weight:700;">Renovar via PIX agora</a></p><p style="font-size:13px;color:#475569;">Ou acesse a plataforma: <a href="${escapedAppUrl}" style="color:#2C4863;">${escapedAppUrl}</a></p><p>Equipe opensketch • ESCORP I.D.S.</p>`,
  });
}

export async function sendRenewalReminder3DaysEmail(
  params: RenewalReminderEmailParams
): Promise<{ delivered: boolean; dryRun: boolean }> {
  const cleanName = params.name?.trim() || '';
  const greeting = cleanName ? `Olá, ${cleanName}` : 'Olá';
  const formattedDue = formatDisplayDate(params.dueDate);
  const appUrl = toSafeHttpUrl(process.env.APP_URL) || 'https://opensketch-e7eb1.web.app';
  const renewUrl = toSafeHttpUrl(params.checkoutUrl) || `${appUrl.replace(/\/$/, '')}/planos`;

  const escapedRenewUrl = escapeHtml(renewUrl);
  const escapedAppUrl = escapeHtml(appUrl);

  return dispatchEmail({
    to: params.to,
    subject: `Fique atento ao prazo da renovação da sua conta no opensketch (${formattedDue})`,
    text: `${greeting},\n\nFique atento ao prazo da renovação da sua conta no opensketch.\nSeu Plano Essencial Mensal vence em ${formattedDue} (daqui a 3 dias). Renove via PIX para manter todos os recursos ativos sem interrupção.\n\nAcesse para renovar: ${renewUrl}\nEntrar na plataforma: ${appUrl}\n\nEquipe opensketch • ESCORP I.D.S.`,
    html: `<p>${escapeHtml(greeting)},</p><p><strong>Fique atento ao prazo da renovação da sua conta no opensketch.</strong></p><p>Seu <strong>Plano Essencial Mensal</strong> vence em <strong>${escapeHtml(formattedDue)}</strong> (daqui a 3 dias). Renove via PIX para manter todos os recursos ativos sem interrupção.</p><p><a href="${escapedRenewUrl}" style="display:inline-block;padding:12px 20px;background-color:#2C4863;color:#FFFFFF;text-decoration:none;border-radius:8px;font-weight:700;">Renovar assinatura via PIX</a></p><p style="font-size:13px;color:#475569;">Ou acesse a plataforma: <a href="${escapedAppUrl}" style="color:#2C4863;">${escapedAppUrl}</a></p><p>Equipe opensketch • ESCORP I.D.S.</p>`,
  });
}

export async function sendRenewalDueTodayEmail(
  params: RenewalReminderEmailParams
): Promise<{ delivered: boolean; dryRun: boolean }> {
  const cleanName = params.name?.trim() || '';
  const greeting = cleanName ? `Olá, ${cleanName}` : 'Olá';
  const formattedDue = formatDisplayDate(params.dueDate);
  const appUrl = toSafeHttpUrl(process.env.APP_URL) || 'https://opensketch-e7eb1.web.app';
  const renewUrl = toSafeHttpUrl(params.checkoutUrl) || `${appUrl.replace(/\/$/, '')}/planos`;

  const escapedRenewUrl = escapeHtml(renewUrl);
  const escapedAppUrl = escapeHtml(appUrl);

  return dispatchEmail({
    to: params.to,
    subject: `opensketch • Hoje é o dia do vencimento do seu Plano Mensal (${formattedDue})`,
    text: `${greeting},\n\nSeu Plano Essencial Mensal (PIX avulso de 30 dias) vence hoje (${formattedDue}).\nFaça o pagamento via PIX para renovar por mais 30 dias com liberação automática e imediata.\n\nRenovar via PIX agora: ${renewUrl}\nEntrar na plataforma: ${appUrl}\n\nEquipe opensketch • ESCORP I.D.S.`,
    html: `<p>${escapeHtml(greeting)},</p><p><strong>Hoje (${escapeHtml(formattedDue)}) é o dia do vencimento do seu Plano Essencial Mensal.</strong></p><p>Faça o pagamento via PIX avulso para renovar por mais 30 dias com liberação 100% automática e imediata.</p><p><a href="${escapedRenewUrl}" style="display:inline-block;padding:12px 20px;background-color:#EA580C;color:#FFFFFF;text-decoration:none;border-radius:8px;font-weight:700;">Renovar via PIX hoje</a></p><p style="font-size:13px;color:#475569;">Ou acesse a plataforma: <a href="${escapedAppUrl}" style="color:#2C4863;">${escapedAppUrl}</a></p><p>Equipe opensketch • ESCORP I.D.S.</p>`,
  });
}

export async function sendOverdue3DaysEmail(
  params: RenewalReminderEmailParams
): Promise<{ delivered: boolean; dryRun: boolean }> {
  const cleanName = params.name?.trim() || '';
  const greeting = cleanName ? `Olá, ${cleanName}` : 'Olá';
  const formattedDue = formatDisplayDate(params.dueDate);
  const appUrl = toSafeHttpUrl(process.env.APP_URL) || 'https://opensketch-e7eb1.web.app';
  const renewUrl = toSafeHttpUrl(params.checkoutUrl) || `${appUrl.replace(/\/$/, '')}/planos`;

  const escapedAppUrl = escapeHtml(appUrl);
  const escapedRenewUrl = escapeHtml(renewUrl);

  return dispatchEmail({
    to: params.to,
    subject: `opensketch • Plano Mensal vencido há 3 dias (${formattedDue}) — Renove via PIX`,
    text: `${greeting},\n\nIdentificamos que sua assinatura do Plano Mensal venceu em ${formattedDue} (há 3 dias) e ainda não foi renovada. Para evitar a suspensão dos recursos Pro, gere um novo PIX avulso de 30 dias e a liberação será imediata após o pagamento.\n\nRecomendação importante: acesse Configurações > "Baixar meus dados" dentro do opensketch sempre que quiser salvar uma cópia de backup dos seus registros.\n\nRenovar via PIX agora: ${renewUrl}\nEntrar na plataforma: ${appUrl}\n\nEquipe opensketch • ESCORP I.D.S.`,
    html: `<p>${escapeHtml(greeting)},</p><p>Identificamos que sua assinatura do <strong>Plano Mensal</strong> venceu em <strong>${escapeHtml(formattedDue)}</strong> (há 3 dias) e ainda não foi renovada. Para manter os recursos Pro ativos, gere um novo PIX avulso de 30 dias com liberação imediata após o pagamento.</p><p style="padding:12px;background-color:#FFF7ED;border-left:4px solid #EA580C;color:#7C2D12;"><strong>Recomendação importante:</strong> acesse <strong>Configurações &gt; "Baixar meus dados"</strong> no opensketch sempre que quiser salvar uma cópia de backup dos seus registros.</p><p><a href="${escapedRenewUrl}" style="display:inline-block;padding:12px 20px;background-color:#EA580C;color:#FFFFFF;text-decoration:none;border-radius:8px;font-weight:700;">Renovar via PIX agora</a></p><p style="font-size:13px;color:#475569;">Acessar plataforma: <a href="${escapedAppUrl}" style="color:#2C4863;">${escapedAppUrl}</a></p><p>Equipe opensketch • ESCORP I.D.S.</p>`,
  });
}

export async function sendOverdue7DaysEmail(
  params: Overdue7DaysEmailParams
): Promise<{ delivered: boolean; dryRun: boolean }> {
  return sendOverdue3DaysEmail(params);
}

export async function sendCheckoutActivationEmail(
  params: CheckoutActivationEmailParams
): Promise<{ delivered: boolean; dryRun: boolean }> {
  const cleanName = params.name?.trim() || '';
  const greeting = cleanName ? `Olá, ${cleanName}` : 'Olá';
  const planSummary = params.isLifetime
    ? 'Seu pagamento único para o Plano Completo Vitalício foi confirmado! Sem mensalidades e com todas as futuras atualizações incluídas.'
    : 'Seu pagamento via PIX para o Plano Essencial Mensal foi confirmado! Sua assinatura já está ativa e válida por 30 dias.';
  const toolsSummary = params.isLifetime
    ? 'Ferramentas liberadas: 100% do ambiente Meu Trabalho, Minha Empresa & Gestão B2B, Centro de Inteligência Financeira & Margem, Prospecção & Mercado B2B, Biblioteca & Playbooks e até 150 consultas de IA/mês.'
    : 'Ferramentas liberadas: 100% do ambiente Meu Trabalho, Prospecção & Mercado B2B (leads + IA), Biblioteca & Playbooks Comerciais e até 100 consultas de IA/mês.';
  const safeActivationUrl = toSafeHttpUrl(params.activationUrl) || 'https://opensketch-e7eb1.web.app/criar-conta';
  const escapedActivationUrl = escapeHtml(safeActivationUrl);

  return dispatchEmail({
    to: params.to,
    subject: `opensketch • Pagamento confirmado e ferramentas liberadas (${params.planName})`,
    text: `${greeting},\n\n${planSummary}\n\n${toolsSummary}\n\nPara finalizar seu acesso imediatamente, crie sua senha pelo link abaixo ou clique em "Continuar com o Google" usando este mesmo e-mail (${params.to}):\n${safeActivationUrl}\n\nObrigado pela escolha. A ESCORP I.D.S. agradece a sua confiança.`,
    html: `<p>${escapeHtml(greeting)},</p><p>${escapeHtml(planSummary)}</p><p><strong>${escapeHtml(toolsSummary)}</strong></p><p>Para finalizar seu cadastro e liberar seu acesso imediatamente, clique no botão abaixo para definir sua senha (ou escolha <strong>"Continuar com o Google"</strong> usando este mesmo e-mail):</p><p><a href="${escapedActivationUrl}" style="display:inline-block;padding:12px 22px;background-color:#EA580C;color:#FFFFFF;text-decoration:none;border-radius:8px;font-weight:700;">Criar Senha ou Entrar com o Google</a></p><p style="font-size:13px;color:#475569;">Ou acesse pelo link direto: <a href="${escapedActivationUrl}" style="color:#2C4863;">${escapedActivationUrl}</a></p><p style="margin-top:20px;"><strong>Obrigado pela escolha. A ESCORP I.D.S. agradece a sua confiança.</strong></p>`,
  });
}
