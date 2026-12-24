import { AdEntity, ClientEntity } from '../modules/repository/tenant-scoped-repository';
import { AuthenticatedUserSession } from './auth-guard';
import { UserPlanRecord } from './pagbank-service';

export function toSessionUserDTO(session: AuthenticatedUserSession) {
  return {
    id: session.userId,
    email: session.email,
    scope: session.scope,
    organizationId: session.activeOrgId ?? null,
  };
}

export function maskTaxId(taxId?: string | null): string {
  const raw = String(taxId || '').trim();
  if (!raw || raw === 'Não informado') return raw;
  const clean = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (/^\d{11}$/.test(clean)) {
    return `***.***.***-${clean.slice(-2)}`;
  }
  if (/^[A-Z0-9]{14}$/.test(clean)) {
    return `**.***.***/****-${clean.slice(-2)}`;
  }
  return '[REDACTED_TAX_ID]';
}

export function toClientDTO(c: ClientEntity) {
  return {
    id: c.id,
    name: c.name,
    phone: c.phone ?? '',
    email: c.email,
    documentTaxId: maskTaxId(c.documentTaxId),
    segment: c.segment,
    status: c.status,
    notes: c.notes ?? '',
    totalInvoiced: c.totalInvoiced,
    invoicesCount: c.invoicesCount,
    lastInvoiceDate: c.lastInvoiceDate,
    createdAt: c.createdAt,
  };
}

export function toAdDTO(a: AdEntity) {
  return {
    id: a.id,
    title: a.title,
    format: a.format,
    caption: a.caption ?? '',
    imageUrl: a.imageUrl ?? '',
    status: a.status,
    aspectRatioLabel: a.aspectRatioLabel,
    createdAt: a.createdAt,
  };
}

export function toUserPlanDTO(u: UserPlanRecord) {
  return {
    uid: u.uid,
    email: u.email,
    name: u.name,
    role: u.role,
    isOwner: u.isOwner,
    plan: u.plan,
    planStatus: u.planStatus,
    lifetimeAccess: u.lifetimeAccess,
    unlimitedQuota: u.unlimitedQuota,
    hasCpfBound: Boolean(u.hasCpfBound || u.cpfHash),
    ...(u.cpfLast4 ? { cpfLast4: u.cpfLast4 } : {}),
    updatedAt: u.updatedAt,
  };
}

export function maskEmail(email?: string): string {
  const clean = String(email || '').trim();
  const [local, domain] = clean.split('@');
  if (!local || !domain) return '';
  const visible = local.slice(0, 2);
  return `${visible}***@${domain}`;
}
