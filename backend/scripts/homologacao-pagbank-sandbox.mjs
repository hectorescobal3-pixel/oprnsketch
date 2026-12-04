import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import dotenv from 'dotenv';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const backendEnvPath = path.join(repoRoot, 'backend', '.env');
dotenv.config({ path: backendEnvPath });

const SANDBOX_BASE_URL = 'https://sandbox.api.pagseguro.com';
const rawToken = (process.env.PAGBANK_SANDBOX_TOKEN || process.env.PAGBANK_TOKEN || '').trim();
const token = rawToken.replace(/^Bearer\s+/i, '').replace(/[\r\n]+/g, '').trim();

if (!token) {
  console.error('ERRO: PAGBANK_SANDBOX_TOKEN / PAGBANK_TOKEN não encontrado em backend/.env');
  process.exit(1);
}

const logPath = path.join(repoRoot, 'homologacao_pagbank_sandbox.log');

function pickRelevantHeaders(headers) {
  const result = {};
  for (const key of ['content-type', 'date', 'x-request-id', 'x-trace-id', 'cf-ray']) {
    const val = headers.get(key);
    if (val) result[key] = val;
  }
  return result;
}

async function runRequest(title, endpointPath, payload) {
  const url = `${SANDBOX_BASE_URL}${endpointPath}`;
  const reqHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const maskedReqHeaders = {
    ...reqHeaders,
    Authorization: 'Bearer ***',
  };

  const startedAt = new Date().toISOString();
  const res = await fetch(url, {
    method: 'POST',
    headers: reqHeaders,
    body: JSON.stringify(payload),
  });
  const rawBody = await res.text();
  let parsedBody;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    parsedBody = rawBody;
  }

  return {
    title,
    startedAt,
    method: 'POST',
    url,
    requestHeaders: maskedReqHeaders,
    requestBody: payload,
    responseStatus: `${res.status} ${res.statusText}`,
    responseHeaders: pickRelevantHeaders(res.headers),
    responseBody: parsedBody,
  };
}

function formatSection(entry) {
  return [
    `================================================================================`,
    `${entry.title}`,
    `Timestamp: ${entry.startedAt}`,
    `================================================================================`,
    `>>> REQUEST`,
    `${entry.method} ${entry.url}`,
    `Headers:`,
    JSON.stringify(entry.requestHeaders, null, 2),
    `Body:`,
    JSON.stringify(entry.requestBody, null, 2),
    ``,
    `<<< RESPONSE`,
    `HTTP Status: ${entry.responseStatus}`,
    `Headers:`,
    JSON.stringify(entry.responseHeaders, null, 2),
    `Body:`,
    typeof entry.responseBody === 'string'
      ? entry.responseBody
      : JSON.stringify(entry.responseBody, null, 2),
    ``,
  ].join('\n');
}

async function main() {
  const runId = crypto.randomUUID().slice(0, 8);
  const pixExpirationIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  const pixPayload = {
    reference_id: `homolog_pix_${runId}`,
    customer: {
      name: 'Cliente Homologacao opensketch',
      email: 'homologacao@opensketch.app',
      tax_id: '12345678909',
      phones: [
        {
          country: '55',
          area: '92',
          number: '985858661',
          type: 'MOBILE',
        },
      ],
    },
    items: [
      {
        reference_id: 'essential_monthly',
        name: 'opensketch Essencial Mensal',
        quantity: 1,
        unit_amount: 1990,
      },
    ],
    qr_codes: [
      {
        amount: {
          value: 1990,
        },
        expiration_date: pixExpirationIso,
      },
    ],
    notification_urls: ['https://opensketch-e7eb1.web.app/api/webhooks/pagbank'],
  };

  let encryptedCard = (process.env.PAGBANK_SANDBOX_ENCRYPTED_CARD || '').trim();
  const publicKey = (process.env.PAGBANK_SANDBOX_PUBLIC_KEY || '').trim();
  if (!encryptedCard && publicKey) {
    const sdkRes = await fetch('https://assets.pagseguro.com.br/checkout-sdk-js/rc/dist/browser/pagseguro.min.js');
    if (sdkRes.ok) {
      const sdkCode = await sdkRes.text();
      const ctx = {
        window: {},
        self: {},
        navigator: { userAgent: 'Mozilla/5.0' },
        crypto: globalThis.crypto,
        Uint8Array,
        Array,
        Object,
        JSON,
        Math,
        Date,
        Error,
        TypeError,
        RegExp,
        String,
        Number,
        Boolean,
        parseInt,
        parseFloat,
        isNaN,
        encodeURIComponent,
        decodeURIComponent,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      };
      ctx.window = ctx;
      ctx.self = ctx;
      vm.runInNewContext(sdkCode, ctx);
      const out = ctx.PagSeguro.encryptCard({
        publicKey,
        holder: 'JOSE SILVA',
        number: '4111111111111111',
        expMonth: '12',
        expYear: '2030',
        securityCode: '123',
      });
      if (!out?.hasErrors && out?.encryptedCard) {
        encryptedCard = out.encryptedCard;
      }
    }
  }
  const creditCardPayload = {
    reference_id: `homolog_cc_${runId}`,
    customer: {
      name: 'Cliente Homologacao opensketch',
      email: 'homologacao@opensketch.app',
      tax_id: '12345678909',
      phones: [
        {
          country: '55',
          area: '92',
          number: '985858661',
          type: 'MOBILE',
        },
      ],
    },
    items: [
      {
        reference_id: 'pro_lifetime',
        name: 'opensketch Completo Vitalicio',
        quantity: 1,
        unit_amount: 9990,
      },
    ],
    charges: [
      {
        reference_id: `chg_cc_${runId}`,
        description: 'opensketch Completo Vitalicio - Homologacao Sandbox',
        amount: {
          value: 9990,
          currency: 'BRL',
        },
        payment_method: {
          type: 'CREDIT_CARD',
          installments: 1,
          capture: true,
          card: {
            encrypted: encryptedCard || 'REQUER_PAGBANK_SANDBOX_ENCRYPTED_CARD',
            store: false,
          },
          holder: {
            name: 'JOSE SILVA',
          },
        },
      },
    ],
    notification_urls: ['https://opensketch-e7eb1.web.app/api/webhooks/pagbank'],
  };

  const results = [];
  results.push(await runRequest('TESTE 1 — CRIAÇÃO DE PEDIDO PIX V2 (ORDERS API)', '/orders', pixPayload));
  if (encryptedCard) {
    results.push(await runRequest('TESTE 2 — CRIAÇÃO DE PEDIDO CARTÃO DE CRÉDITO CRIPTOGRAFADO (ORDERS API)', '/orders', creditCardPayload));
  } else {
    console.warn('AVISO: PAGBANK_SANDBOX_ENCRYPTED_CARD não definido em backend/.env — defina a Public Key / hash criptografado via SDK antes do Teste 2.');
  }

  const header = [
    `PAGBANK SANDBOX HOMOLOGATION LOG — opensketch (ESCORP I.D.S.)`,
    `Chamado PagBank: 1485183238`,
    `Ambiente: ${SANDBOX_BASE_URL}`,
    `Data/Hora UTC: ${new Date().toISOString()}`,
    ``,
  ].join('\n');

  const fullLog = header + results.map(formatSection).join('\n');
  fs.writeFileSync(logPath, fullLog, 'utf8');

  console.log(`Log salvo em: ${logPath}`);
  for (const r of results) {
    console.log(`- ${r.title}: ${r.responseStatus} | id=${r.responseBody?.id || 'N/A'}`);
  }
}

main().catch((err) => {
  console.error('Erro fatal na homologação Sandbox:', err);
  process.exit(1);
});
