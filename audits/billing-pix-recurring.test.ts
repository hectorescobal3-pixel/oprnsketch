import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nodemailer from 'nodemailer';
import { buildServer } from '../backend/src/server';
import { PagBankBillingService } from '../backend/src/security/pagbank-service';
import {
  resetBillingReminderMemoryForTests,
  runBillingReminderCheck,
} from '../backend/src/security/billing-reminder-job';

describe('Assinatura Mensal PIX Avulso 30 Dias e Régua de Cobrança', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetBillingReminderMemoryForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('aplica tabela oficial server-side por método de pagamento (PIX vs Cartão)', async () => {
    const service = new PagBankBillingService();
    const resMonthlyPix = await service.createCheckout({
      uid: 'user-monthly-1',
      plan: 'essential_monthly',
      customerEmail: 'mensal@escorp.systems',
      customerName: 'Assinante Mensal',
      customerTaxId: '52998224725',
      paymentMethod: 'PIX',
    });
    const resMonthlyCard = await service.createCheckout({
      uid: 'user-monthly-1',
      plan: 'essential_monthly',
      customerEmail: 'mensal@escorp.systems',
      customerName: 'Assinante Mensal',
      customerTaxId: '52998224725',
      paymentMethod: 'CREDIT_CARD',
      encryptedCard: 'enc-dummy',
    });
    const resLifetimePix = await service.createCheckout({
      uid: 'user-life-1',
      plan: 'pro_lifetime',
      customerEmail: 'life@escorp.systems',
      customerName: 'Cliente Vitalício',
      customerTaxId: '52998224725',
      paymentMethod: 'PIX',
    });
    const resLifetimeCard = await service.createCheckout({
      uid: 'user-life-1',
      plan: 'pro_lifetime',
      customerEmail: 'life@escorp.systems',
      customerName: 'Cliente Vitalício',
      customerTaxId: '52998224725',
      paymentMethod: 'CREDIT_CARD',
      encryptedCard: 'enc-dummy',
      installments: 3,
    });

    expect(resMonthlyPix.amountCents).toBe(3990);
    expect(resMonthlyCard.amountCents).toBe(4290);
    expect(resLifetimePix.amountCents).toBe(11990);
    expect(resLifetimeCard.amountCents).toBe(12990);
  });

  it('aprovação de PIX via webhook libera essential_monthly imediatamente, grava renovação para +30 dias e envia e-mail com ferramentas liberadas', async () => {
    process.env.PAGBANK_WEBHOOK_SECRET = 'whsec_test_monthly_pix_30d';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'noreply@opensketch.app';
    process.env.SMTP_PASS = 'smtp_secret_test';

    const sentMails: Array<{ to: string; subject: string; text: string; html: string }> = [];
    vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: vi.fn(async (mail: { to: string; subject: string; text: string; html: string }) => {
        sentMails.push(mail);
        return { messageId: 'msg-test-1' };
      }),
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const updateSpy = vi.spyOn(PagBankBillingService.prototype, 'updateUserPlan');
    const server = await buildServer();

    const beforeMs = Date.now();
    const webhookBody = JSON.stringify({
      reference_id: 'uid_monthly_pix_1:essential_monthly:chk_pix_30d',
      status: 'PAID',
      charges: [{ status: 'PAID', amount: { value: 3990 } }],
      customer: { email: 'cliente.pix@escorp.systems', name: 'Cliente PIX' },
    });
    const sig = crypto
      .createHmac('sha256', process.env.PAGBANK_WEBHOOK_SECRET)
      .update(webhookBody, 'utf8')
      .digest('hex');

    const res = await server.inject({
      method: 'POST',
      url: '/api/webhooks/pagbank',
      headers: {
        'content-type': 'application/json',
        'x-pagbank-signature': sig,
      },
      payload: webhookBody,
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ received: true });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    const updatedRecord = await updateSpy.mock.results[0].value;
    expect(updatedRecord.plan).toBe('essential_monthly');
    expect(updatedRecord.planStatus).toBe('active');
    expect(updatedRecord.nextBillingDate).toBeTruthy();
    expect(updatedRecord.planExpiresAt).toBe(updatedRecord.nextBillingDate);

    const nextDueMs = new Date(updatedRecord.nextBillingDate!).getTime();
    const diffDays = (nextDueMs - beforeMs) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThanOrEqual(29.9);
    expect(diffDays).toBeLessThanOrEqual(30.1);

    await new Promise((r) => setTimeout(r, 20));
    expect(sentMails.length).toBe(1);
    expect(sentMails[0].to).toBe('cliente.pix@escorp.systems');
    expect(sentMails[0].subject).toMatch(/Pagamento confirmado e acesso liberado/i);
    expect(sentMails[0].text).toMatch(/Ferramentas liberadas:/i);
    expect(sentMails[0].text).toMatch(/30 dias/i);
  });

  it('dispara régua de e-mails (7d antes, 3d antes, dia do vencimento e 3d após) evitando envios duplicados', async () => {
    process.env.FIREBASE_PROJECT_ID = 'opensketch-test';
    process.env.GOOGLE_CLIENT_EMAIL = 'test@opensketch-test.iam.gserviceaccount.com';
    process.env.GOOGLE_PRIVATE_KEY = 'dummy';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'noreply@opensketch.app';
    process.env.SMTP_PASS = 'smtp_secret_test';

    const googleAuthHelper = await import('../backend/src/security/google-auth-helper');
    const authClient = await googleAuthHelper.createFirestoreGoogleAuth().getClient().catch(() => null);
    void authClient;

    // Mock GoogleAuth prototype getClient so no real RSA key is needed
    const { GoogleAuth } = await import('google-auth-library');
    vi.spyOn(GoogleAuth.prototype, 'getClient').mockResolvedValue({
      getAccessToken: async () => ({ token: 'fake-google-access-token' }),
    } as never);

    const sentMails: Array<{ to: string; subject: string }> = [];
    vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: vi.fn(async (mail: { to: string; subject: string }) => {
        sentMails.push({ to: mail.to, subject: mail.subject });
        return { messageId: 'msg-reminder' };
      }),
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const nextBillingDate = '2026-12-31T15:00:00.000Z';
    const userFields: Record<string, { stringValue?: string; booleanValue?: boolean; timestampValue?: string }> = {
      plan: { stringValue: 'essential_monthly' },
      planStatus: { stringValue: 'active' },
      lifetimeAccess: { booleanValue: false },
      email: { stringValue: 'assinante@escorp.systems' },
      name: { stringValue: 'Assinante' },
      nextBillingDate: { timestampValue: nextBillingDate },
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes(':runQuery')) {
        return new Response(
          JSON.stringify([
            {
              document: {
                name: 'projects/opensketch-test/databases/(default)/documents/users/uid-r1',
                fields: { ...userFields },
              },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (init?.method === 'PATCH' && url.includes('users/uid-r1')) {
        const body = JSON.parse(String(init.body || '{}')) as {
          fields?: Record<string, { stringValue?: string }>;
        };
        for (const [k, v] of Object.entries(body.fields || {})) {
          userFields[k] = v;
        }
        return new Response(JSON.stringify({ fields: userFields }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    // 1) 7 dias antes (24/12) + segunda rodada no mesmo dia (não pode duplicar)
    await runBillingReminderCheck({ now: new Date('2026-12-24T15:00:00.000Z') });
    await runBillingReminderCheck({ now: new Date('2026-12-24T21:00:00.000Z') });
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0].subject).toMatch(/7 dias/i);
    expect(userFields.reminder7DaysSentFor?.stringValue).toBe(nextBillingDate);

    // 2) 3 dias antes (28/12) + segunda rodada (não pode duplicar)
    await runBillingReminderCheck({ now: new Date('2026-12-28T15:00:00.000Z') });
    await runBillingReminderCheck({ now: new Date('2026-12-28T21:00:00.000Z') });
    expect(sentMails).toHaveLength(2);
    expect(sentMails[1].subject).toMatch(/renova/i);
    expect(userFields.reminder3DaysSentFor?.stringValue).toBe(nextBillingDate);

    // 3) No dia do vencimento (31/12) + segunda rodada (não pode duplicar)
    await runBillingReminderCheck({ now: new Date('2026-12-31T12:00:00.000Z') });
    await runBillingReminderCheck({ now: new Date('2026-12-31T18:00:00.000Z') });
    expect(sentMails).toHaveLength(3);
    expect(sentMails[2].subject).toMatch(/Hoje é o dia do vencimento/i);
    expect(userFields.dueDaySentFor?.stringValue).toBe(nextBillingDate);

    // 4) 3 dias após o vencimento (03/01) + segunda rodada (não pode duplicar)
    await runBillingReminderCheck({ now: new Date('2027-01-03T15:00:00.000Z') });
    await runBillingReminderCheck({ now: new Date('2027-01-03T21:00:00.000Z') });
    expect(sentMails).toHaveLength(4);
    expect(sentMails[3].subject).toMatch(/vencido há 3 dias/i);
    expect(userFields.overdue3DaysSentFor?.stringValue).toBe(nextBillingDate);

    // 5) Renovação por mais 30 dias limpa a pendência: não dispara nada fora da janela
    userFields.nextBillingDate = { timestampValue: '2027-02-02T15:00:00.000Z' };
    await runBillingReminderCheck({ now: new Date('2027-01-04T15:00:00.000Z') });
    expect(sentMails).toHaveLength(4);

    void fetchMock;
  });

  it('rebaixa automaticamente essential_monthly expirado para free em getOrInitUserPlan', async () => {
    const service = new PagBankBillingService();
    const uid = 'uid_expired_monthly_1';
    const activated = await service.updateUserPlan(uid, 'essential_monthly', 'active', {
      email: 'expirado@escorp.systems',
      name: 'Assinante Expirado',
    });
    // Simula vencimento passado (há 2 dias)
    activated.planExpiresAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    activated.nextBillingDate = activated.planExpiresAt;

    const checked = await service.getOrInitUserPlan(uid);
    expect(checked.plan).toBe('free');
    expect(checked.planStatus).toBe('canceled');
    expect(checked.lifetimeAccess).toBe(false);
  });

  it('soma 30 dias sobre os dias restantes quando o usuário renova essential_monthly antes do vencimento', async () => {
    const service = new PagBankBillingService();
    const uid = 'uid_early_renew_1';
    const first = await service.updateUserPlan(uid, 'essential_monthly', 'active', {
      email: 'renova@escorp.systems',
      name: 'Assinante Fiel',
    });
    const firstExpiresMs = Date.parse(first.planExpiresAt!);

    // Renova imediatamente (ainda restam ~30 dias): deve acumular ~60 dias totais
    const renewed = await service.updateUserPlan(uid, 'essential_monthly', 'active');
    const renewedExpiresMs = Date.parse(renewed.planExpiresAt!);
    const addedDays = (renewedExpiresMs - firstExpiresMs) / (24 * 60 * 60 * 1000);
    expect(addedDays).toBeGreaterThanOrEqual(29.9);
    expect(addedDays).toBeLessThanOrEqual(30.1);
  });

  it('protege pro_lifetime ativo contra webhook tardio de revogação de cobrança essential_monthly', async () => {
    process.env.PAGBANK_WEBHOOK_SECRET = 'whsec_test_protect_lifetime';
    const server = await buildServer();
    const uid = 'uid_lifetime_protected_1';

    // 1) Ativa pro_lifetime via webhook PAID
    const paidBody = JSON.stringify({
      reference_id: `${uid}:pro_lifetime:chk_life_ok`,
      status: 'PAID',
      charges: [{ status: 'PAID', amount: { value: 11990 } }],
      customer: { email: 'vip@escorp.systems', name: 'Cliente VIP' },
    });
    const paidSig = crypto
      .createHmac('sha256', process.env.PAGBANK_WEBHOOK_SECRET)
      .update(paidBody, 'utf8')
      .digest('hex');
    const paidRes = await server.inject({
      method: 'POST',
      url: '/api/webhooks/pagbank',
      headers: { 'content-type': 'application/json', 'x-pagbank-signature': paidSig },
      payload: paidBody,
    });
    expect(paidRes.statusCode).toBe(200);

    // 2) Chega webhook tardio CANCELED de uma cobrança essential_monthly anterior
    const lateCancelBody = JSON.stringify({
      reference_id: `${uid}:essential_monthly:chk_old_pix`,
      status: 'CANCELED',
      charges: [{ status: 'CANCELED', amount: { value: 3990 } }],
      customer: { email: 'vip@escorp.systems', name: 'Cliente VIP' },
    });
    const cancelSig = crypto
      .createHmac('sha256', process.env.PAGBANK_WEBHOOK_SECRET)
      .update(lateCancelBody, 'utf8')
      .digest('hex');
    const cancelRes = await server.inject({
      method: 'POST',
      url: '/api/webhooks/pagbank',
      headers: { 'content-type': 'application/json', 'x-pagbank-signature': cancelSig },
      payload: lateCancelBody,
    });
    expect(cancelRes.statusCode).toBe(200);
    const parsedCancel = JSON.parse(cancelRes.body);
    expect(parsedCancel.ignored).toBe(true);
    expect(parsedCancel.protectedPlan).toBe('pro_lifetime');
  });
});
