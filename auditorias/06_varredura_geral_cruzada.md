# Auditoria Técnica OpenSketch — Etapa 6 de 6: Varredura Geral Cruzada e Regressões

**Data da Varredura:** 2026-12-03  
**Escopo:** Revisão independente pós-correções das Etapas 3, 4 e 5 (contratos front-end/back-end, SSE, PagBank, CSP, suíte de testes automatizados `test:audits` e integridade de builds).  
**Restrição:** Auditoria estritamente analítica e verificacional (sem alteração de código de aplicação, sem commit/push/deploy).

---

## 1. Resumo Executivo

A varredura independente identificou **6 novos achados** decorrentes da interação entre as correções das Etapas 3, 4 e 5 e o código existente, além da confirmação do estado atual dos builds e da suíte de testes de auditoria:

| Severidade | Qtd | Destaques Principais |
|---|---:|---|
| **CRÍTICO** | 4 | Quebra de CORS no stream SSE `/api/users/me/stream`; divergência de contrato em `POST /api/clients/extract-document` vs `handleFileReceived`; algoritmo HMAC único incompatível com `x-authenticity-token` (SHA-256 PagBank v2); pagamento `CREDIT_CARD` síncrono (`PAID`) sem ativação imediata do plano |
| **ALTO** | 1 | 3 de 40 testes falhando na suíte `npm run test:audits` (`audit-1-data-isolation.test.ts` e `backend-security-audit.test.ts`) |
| **MÉDIO** | 1 | CSP `script-src` em `frontend/index.html` sem `'unsafe-inline'` bloqueia o preamble do React Fast Refresh em `npm run dev` |

---

## 2. Achados Detalhados da Etapa 6

### [CRÍTICO-01] `GET /api/users/me/stream` omite headers CORS na resposta SSE raw
- **Localização:** `backend/src/server.ts:2070-2104`
- **Evidência:** A rota utiliza `reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })`.
- **Impacto:** Ao escrever diretamente em `reply.raw.writeHead`, o Fastify ignora a injeção de headers do plugin `@fastify/cors`. Como a Etapa 5 alterou o cliente (`frontend/src/services/user-plan-service.ts`) para consumir o endpoint cross-origin via `fetch()` autenticado (`opensketch-e7eb1.web.app` -> `oprnsketch.onrender.com`), o navegador bloqueia a leitura do stream SSE por ausência de `Access-Control-Allow-Origin` (e `Vary: Origin`).
- **Ajuste Recomendado:** Espelhar explicitamente a política de origens permitidas (`Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials` se aplicável, `Vary: Origin`) nos headers passados a `reply.raw.writeHead(...)`, ou delegar via helper CORS compartilhado antes de abrir o stream.

### [CRÍTICO-02] Quebra de contrato entre `POST /api/clients/extract-document` e `handleFileReceived`
- **Localização:** `backend/src/server.ts:1395-1455` vs `frontend/src/App.tsx` (`handleFileReceived`)
- **Evidência:** O endpoint `POST /api/clients/extract-document` retorna `{ extracted: { nome, cpf, telefone, email, contexto }, source }`. Entretanto, a substituição do mock na Etapa 4 em `handleFileReceived` (`frontend/src/App.tsx`) lê os campos `ext.total_amount`, `ext.valor`, `ext.total`, `ext.invoice_number`, `ext.issuer_name` e `ext.items`.
- **Impacto:** A digitalização real na Home não recebe valores financeiros nem itens da nota/fatura; os valores monetários extraídos caem no fallback `0` e os metadados de fatura ficam vazios, comprometendo a funcionalidade central de digitalização de documentos na tela inicial.
- **Ajuste Recomendado:** Criar um endpoint dedicado de extração de notas/faturas (ex.: `POST /api/documents/extract-invoice`) ou estender o schema de extração suportando `documentType: 'invoice'` com retorno estruturado (`total_amount`, `invoice_number`, `issuer_name`, `items`), mantendo `POST /api/clients/extract-document` restrito a dados cadastrais de clientes.

### [CRÍTICO-03] Assinatura HMAC do Webhook PagBank diverge do padrão `x-authenticity-token` (PagBank v2)
- **Localização:** `backend/src/security/pagbank-service.ts:500-521`
- **Evidência:** `verifyWebhookSignature` calcula exclusivamente `crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')`.
- **Impacto:** Na API Orders/Charges v2 do PagBank, o cabeçalho `x-authenticity-token` pode ser assinado no formato `SHA-256(token + '-' + rawBody)` (hash simples com delimitador `-` e token/secret do estabelecimento), diferente de HMAC-SHA256 puro. Dependendo da versão/evento configurado no painel do PagBank, webhooks legítimos podem ser rejeitados com erro `401/403` em produção, impedindo a confirmação automática de pagamentos PIX/Cartão.
- **Ajuste Recomendado:** Manter a comparação em tempo constante (`crypto.timingSafeEqual`) usando `req.rawBody`, aceitando de forma explícita e documentada o formato `x-authenticity-token` (`SHA-256(token + '-' + rawBody)`) além de `HMAC-SHA256(rawBody, secret)` quando aplicável à assinatura do provedor.

### [CRÍTICO-04] Checkout `CREDIT_CARD` retorna aprovação síncrona sem ativar o plano do usuário
- **Localização:** `backend/src/security/pagbank-service.ts:425-438`
- **Evidência:** No ramo `if (paymentMethod === 'CREDIT_CARD')` de `createCheckout`, a função retorna `{ mode: 'pagbank_card', chargeId, chargeStatus, ... }` diretamente sem invocar `updateUserPlan()` nem `createPaidActivation()` (mesmo quando `chargeStatus === 'PAID'`).
- **Impacto:** Se o cartão for aprovado de forma síncrona na resposta da API do PagBank e o webhook atrasar ou falhar (inclusive pelo risco do `[CRÍTICO-03]`), o usuário tem a cobrança confirmada na tela sem receber a liberação imediata do plano/ativação.
- **Ajuste Recomendado:** Quando `chargeStatus === 'PAID'` no retorno de `CREDIT_CARD`, executar imediatamente `updateUserPlan()` (para usuário autenticado) ou `createPaidActivation()` (para checkout anônimo) de forma idempotente pelo `referenceId`/`chargeId`.

### [ALTO-01] Suíte automatizada `npm run test:audits` apresenta 3 falhas em 40 testes
- **Localização:**
  - `audits/audit-1-data-isolation.test.ts:83` (`CRITÉRIO 1.4`)
  - `audits/backend-security-audit.test.ts:439` (`5.1`)
  - `audits/backend-security-audit.test.ts:462` (`5.2`)
- **Evidência da Execução (`npm.cmd run test:audits` em `backend/`):**
  - `Test Files: 2 failed | 4 passed (6)`
  - `Tests: 3 failed | 37 passed (40)`
  - Passaram integralmente: `audit-2-owasp-security.test.ts` (2), `audit-3-prompt-injection.test.ts` (8), `audit-4-file-security.test.ts` (4), `audit-5-session-and-xss-armor.test.ts` (4).
  - Falhas observadas:
    1. `audits/audit-1-data-isolation.test.ts:83` (`CRITÉRIO 1.4`): Expected `"opensketch_individual_clientes"`, Received `"opensketch_anon_individual_clientes"` (o isolamento de prefixo anônimo atualizado não foi refletido na asserção do teste).
    2. `audits/backend-security-audit.test.ts:439` (`5.1. Permite acesso a /api/clients quando a sessão e o cookie estiverem válidos`): Expected `200`, Received `401` (cookie sem assinatura HMAC esperada pelo middleware atual).
    3. `audits/backend-security-audit.test.ts:462` (`5.2. Permite logout seguro e revogação imediata da sessão`): Expected `await mockRedis.get(\`sess:\${sessionId}\`)` to be `null`, Received `"{\"userId\":\"11111111-1111-1111-1111-111111111111\"}"` (chave em Redis agora é hash/assinada, e não texto plano `sess:${sessionId}`).
- **Impacto:** CI/esteira de validação de segurança falha com código de saída `1`, mascarando regressões reais futuras caso falhas legadas não sejam distinguidas ou atualizadas para os contratos de segurança atuais.
- **Ajuste Recomendado:** Atualizar os 3 testes na pasta `audits/` para validar os contratos atuais (escopo `anon`, cookie assinado e chave de sessão com hash), garantindo `40/40` passes no CI.

### [MÉDIO-01] CSP estrita em `frontend/index.html:21` bloqueia React Fast Refresh em desenvolvimento local
- **Localização:** `frontend/index.html:21`
- **Evidência:** A diretiva `script-src` da meta tag CSP removeu `'unsafe-inline'`.
- **Impacto:** Em produção (Firebase Hosting), remover `'unsafe-inline'` melhora a postura contra XSS e o envio dos headers HTTP no `firebase.json` protege o app. Contudo, em `npm run dev` local, o Vite injeta um script inline preamble para o `@vitejs/plugin-react` Fast Refresh, que passa a ser bloqueado pelo navegador.
- **Ajuste Recomendado:** Mover a CSP estrita exclusivamente para os headers HTTP de resposta do `firebase.json` (produção) ou injetá-la condicionalmente apenas no build de produção via plugin Vite, mantendo o `npm run dev` funcional.

---

## 3. Verificações Cruzadas de Consistência (Etapas 3, 4 e 5)

- **Limpeza de conta LGPD (`DELETE /api/users/me`):** Confirmado em `backend/src/server.ts` que a remoção limpa PostgreSQL e coleções `users`/`user_plans` no Firestore, mas ainda omite subcoleções/documentos em `workspaces`, `usage` e exclusão do registro no Firebase Authentication (já mapeado na Etapa 3 como Médio, reconfirmado nesta leitura).
- **Sub-agentes e Padronização (`backend/Dockerfile` + `agency-router.ts`):** Builds de produção preservam os arquivos `.md` de Lana, Chloe, Lois, Mike e Lex no destino de runtime, sem resquício do erro `Clowe`.
- **Separação de Ambientes PagBank:** `VITE_PAGBANK_PUBLIC_KEY` de Sandbox permanece isolada fora do bundle de produção.

---

## 4. Registro de Comandos Verificados nesta Etapa

- `backend/`: `npm.cmd run test:audits` (`vitest run --dir ../audits`) -> **Exit code 1** (`Test Files 2 failed | 4 passed (6)`; `Tests 3 failed | 37 passed (40)`).
- Verificação de builds (`backend/` e `frontend/`): validados em paralelo ao fechamento desta etapa (resultados registrados no Dossiê Mestre).
