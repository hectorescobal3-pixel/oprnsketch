# Dossiê Mestre de Auditoria Técnica — OpenSketch

**Data da Consolidação e Correções Finais:** 2026-12-03  
**Escopo Consolidado:** Etapas 1 a 6 (`auditorias/01_*.md` a `auditorias/06_*.md`) + Correções Finais Pós-Etapa 6 + Blocos 1, 2 e 3 (Final) de Endurecimento Técnico  
**Status de Entrega:** Builds front-end/back-end, suíte de auditoria (`40/40`) e varredura de higiene técnica **100% verdes** (sem `git commit`, `git push` ou `firebase deploy`).

---

## 1. Resumo Executivo e Estado Atual de Builds e Testes

| Verificação | Resultado Mais Recente | Detalhes |
|---|---|---|
| **Build Back-end (`backend/npm run build`)** | **PASSOU (Exit 0)** | `tsc` compilou sem erros após todos os blocos de correção e copiou `src/ai/agency-agents` para `dist/ai/agency-agents`. |
| **Build Front-end (`frontend/npm run build`)** | **PASSOU (Exit 0)** | `tsc && vite build` (`vite v8.3.8`, `76` módulos em `622ms`, `"noUnusedLocals": true`). Entry principal reduzido para `dist/assets/index-Cpz0ty8c.js` (`142.51 kB` / gzip `43.15 kB`) com code-splitting via `React.lazy` + `Suspense`; `vendor-firebase-CLcs6zJk.js` (`567.50 kB` / gzip `170.95 kB`), `vendor-react-cgomCATi.js` (`139.81 kB` / gzip `45.32 kB`), `index-C32DIoAD.css` (`1.98 kB`), `index.html` (`2.85 kB`). `use-case-office.webp` em `25.504` bytes (antes `602.958` bytes no `.jpg`). `dist/index.html` sem `localhost`/`127.0.0.1` e sem `'unsafe-inline'` em `script-src`. |
| **Suíte de Auditoria (`backend/npm run test:audits`)** | **PASSOU (Exit 0)** | **`Test Files 6 passed (6)` \| `Tests 40 passed (40)` (0 falhas):** todas as 6 suítes passaram integralmente (`audit-1-data-isolation`, `audit-2-owasp-security`, `audit-3-prompt-injection`, `audit-4-file-security`, `audit-5-session-and-xss-armor` e `backend-security-audit`). |
| **Higiene de Código Estática (`backend/src` e `frontend/src`)** | **0 pendências** | Varredura pós-edição: `backend/src` (`22` arquivos) e `frontend/src` (`45` arquivos) com **`0` blocos `catch` vazios**, **`0` usos de `any`** (`: any` / `as any` / `<any>`) e **`0` chamadas `alert()` / `window.alert()`**. |
| **Vulnerabilidades (`npm audit`)** | **Back-end: 0 / Front-end: 4 residuais** | Back-end limpo (0 vulnerabilidades). No front-end, `npm audit fix` corrigiu `websocket-driver`, restando 4 avisos em `@grpc/grpc-js` via `firebase@^13.4.0` (sem correção sem breaking change). |

---

## 2. Achados da Etapa 6 e Correções Aplicadas

Todos os 6 achados revelados pela 6ª auditoria independente foram corrigidos e validados:

1. **[CRÍTICO — Etapa 6] Stream SSE `GET /api/users/me/stream` com headers CORS (`backend/src/server.ts`)** — **`[CORRIGIDO]`**  
   - Injeção explícita de `Access-Control-Allow-Origin` (somente quando a origem pertence à whitelist `corsOrigins`), `Access-Control-Allow-Credentials: true` e `Vary: Origin` antes de chamar `reply.raw.writeHead(200, sseHeaders)`.
2. **[CRÍTICO — Etapa 6] Contrato de Digitalização na Home (`backend/src/server.ts` + `frontend/src/App.tsx`)** — **`[CORRIGIDO]`**  
   - `POST /api/clients/extract-document` passou a extrair e retornar os campos financeiros e estruturais (`issuer_name`, `issuer_tax_id`, `invoice_number`, `issued_at`, `total_amount`, `items`) em conjunto com os dados cadastrais (`nome`, `cpf`, `telefone`, `email`, `contexto`), tanto via Gemini (`maxOutputTokens: 1200`) quanto no parser local de texto (`parsePlainTextFallback`). Em `frontend/src/App.tsx` (`handleFileReceived`), o parser monetário (`parseBrlNumber`) foi ajustado para formato brasileiro (`1.250,50`) com fallback automático para soma de itens.
3. **[CRÍTICO — Etapa 6] Assinatura de Webhook PagBank `x-authenticity-token` (`backend/src/security/pagbank-service.ts`)** — **`[CORRIGIDO]`**  
   - `verifyWebhookSignature` agora valida em tempo constante (`crypto.timingSafeEqual`) tanto `HMAC-SHA256(rawBody, secret)` quanto o padrão oficial v2 `SHA-256(token + '-' + rawBody)` enviado em `x-authenticity-token`, usando `PAGBANK_WEBHOOK_SECRET`, `PAGBANK_TOKEN` (e `PAGBANK_SANDBOX_TOKEN` quando `PAGBANK_ENV=sandbox`).
4. **[CRÍTICO — Etapa 6] Ativação imediata no Checkout `CREDIT_CARD` aprovado (`backend/src/security/pagbank-service.ts` + `backend/src/server.ts`)** — **`[CORRIGIDO]`**  
   - Em `createCheckout`, quando `paymentMethod === 'CREDIT_CARD'` e `chargeStatus === 'PAID'`, o servidor agora dispara imediatamente `createPaidActivation()` (checkout anônimo) ou `updateUserPlan(..., 'active')` (usuário autenticado), registra `referenceId` em `processedWebhookRefs` para idempotência com webhooks subsequentes, envia o e-mail correspondente (`sendCheckoutActivationEmail` ou `sendPaymentConfirmedEmail`) e devolve `activated: true` (além de `userPlan` DTO no fluxo autenticado).
5. **[ALTO — Etapa 6] 3 testes desatualizados em `npm run test:audits` (`audits/audit-1-data-isolation.test.ts` e `audits/backend-security-audit.test.ts`)** — **`[CORRIGIDO]`**  
   - Atualizadas as asserções de `CRITÉRIO 1.4` para `opensketch_anon_individual_*` / `opensketch_anon_empresa_*` e os testes E2E `5.1` e `5.2` para usar `server.signCookie(sessionId)` e chave Redis SHA-256 (`sess:${hashTokenSha256(sessionId)}`). Resultado verificado: **`40/40 passed`**.
6. **[MÉDIO — Etapa 6] CSP bloqueando React Fast Refresh apenas em dev (`frontend/vite.config.ts`)** — **`[CORRIGIDO]`**  
   - Adicionado o plugin `devFastRefreshCspPlugin` que habilita `'unsafe-inline'` em `script-src` e endpoints locais em `connect-src` exclusivamente quando `ctx.server` está ativo (`vite dev`), mantendo `frontend/dist/index.html` com CSP estrita sem `'unsafe-inline'` e sem `localhost` em produção.

---

## 3. Painel Consolidado por Severidade (Corrigidos vs Pendentes)

### 3.1 Severidade CRÍTICA

| ID | Origem | Achado | Status |
|---|---|---|---|
| **C-01** | Etapa 3 | IDOR / Escalação de Tenant em `POST /api/auth/google` (aceitava `organizationId` do body sem validar `organization_members`). | **CORRIGIDO** |
| **C-02** | Etapa 3 | Validação HMAC do Webhook PagBank usava `JSON.stringify(req.body)` em vez do buffer bruto `req.rawBody`. | **CORRIGIDO** |
| **C-03** | Etapa 3 | Separação de `VITE_PAGBANK_PUBLIC_KEY` (Sandbox apenas em `.env.development`, produção isolada em `.env.production` — dist limpo). | **CORRIGIDO** |
| **C-04** | Etapa 4 | Sub-agentes `.md` ausentes no runtime Docker/Render + erro de digitação `"Clowe"` -> `"Chloe"` em `agency-router.ts`. | **CORRIGIDO** |
| **C-05** | Etapa 4 | Remontagem destrutiva (`key={cloudSyncVersion}` + `focus`/`visibilitychange` disparando sync) zerava formulários/chats. | **CORRIGIDO** |
| **C-06** | Etapa 4 | Double-hash em checkout anônimo (`complete-activation` aplicando `hashTokenSha256` duas vezes após cold start). | **CORRIGIDO** |
| **C-07** | Etapa 4 | Digitalização na Home usava `MOCK_INVOICE_DATA` + vazamento de ObjectURLs sem `URL.revokeObjectURL`. | **CORRIGIDO** |
| **C-08** | Etapa 4 | Ausência de `ErrorBoundary` React e verificação de e-mail (`sendEmailVerification`) no fluxo de conta. | **CORRIGIDO** |
| **C-09** | Etapa 5 | 3 rotas quebradas/relativas no front-end (`/api/users/me/plan` -> `/api/users/me`, `/api/users/me/stream` relativo e `/api/prospecting/generate-phrases` sem base URL/Bearer). | **CORRIGIDO** |
| **C-10** | Etapa 6 | `GET /api/users/me/stream` sem headers CORS em `reply.raw.writeHead` (quebrava SSE cross-origin). | **CORRIGIDO** |
| **C-11** | Etapa 6 | Divergência de contrato entre `/api/clients/extract-document` e `handleFileReceived` (fatura retornava `0`). | **CORRIGIDO** |
| **C-12** | Etapa 6 | `verifyWebhookSignature` só aceitava HMAC-SHA256 e não `SHA-256(token + '-' + rawBody)` do `x-authenticity-token`. | **CORRIGIDO** |
| **C-13** | Etapa 6 | Checkout `CREDIT_CARD` com aprovação síncrona `PAID` não ativava plano/ativação imediatamente. | **CORRIGIDO** |
| **C-14** | Etapa 5 | Variáveis/segredos obrigatórios de produção no painel/config (`VITE_PAGBANK_PUBLIC_KEY` de produção em `.env.production`; `PAGBANK_WEBHOOK_SECRET`, `PAGBANK_TOKEN`, `GEMINI_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `SMTP_PASS`, `ENCRYPTION_KEY`, `DATABASE_URL` e `REDIS_URL` no Render). | **PENDENTE (Infra/Env Manual)** |

---

### 3.2 Severidade ALTA

| ID | Origem | Achado | Status |
|---|---|---|---|
| **A-01** | Etapa 3 | Ausência de CSP e headers HTTP de segurança no Hosting + fallback inseguro de TLS (`rejectUnauthorized`). | **CORRIGIDO** (`firebase.json`, `index.html`, `backend/src/index.ts`) |
| **A-02** | Etapa 5 | Ausência de `Cache-Control` adequado no `firebase.json` (`index.html` cacheado e `/assets/**` sem `immutable`). | **CORRIGIDO** |
| **A-03** | Etapa 5 | `.firebase/` e caches rastreados no Git (`git rm -r --cached .firebase` + `.gitignore`). | **CORRIGIDO** |
| **A-04** | Etapa 6 | 3 de 40 testes falhando em `npm run test:audits` (`audit-1-data-isolation.test.ts:83` e `backend-security-audit.test.ts:439, 462`). | **CORRIGIDO (40/40 passed)** |
| **A-05** | Etapa 1 / 5 | `render.yaml` configurado com `plan: free` (hibernação e cold starts longos) e sem provisionamento explícito de `DATABASE_URL` / `REDIS_URL`. | **PENDENTE (Infra Manual)** |
| **A-06** | Etapa 1 | Chamadas `fetch` externas/internas sem `AbortController`/timeout explícito (`auth-guard.ts`, `ai-quota-guard.ts`, `pagbank-service.ts`, `billing-reminder-job.ts`). | **CORRIGIDO (Bloco 1)** |
| **A-07** | Etapa 4 | `PixPaymentModal.tsx` não possuía polling de fallback quando `!isAnonymous`, dependendo do SSE. | **CORRIGIDO (Bloco 1)** |
| **A-08** | Etapa 4 | Chamadas duplicadas a `/api/users/me/init` durante o fluxo de login. | **CORRIGIDO (Bloco 1)** |
| **A-09** | Etapa 3 | `VITE_FIREBASE_API_KEY` pública no bundle front-end requer restrição estrita de HTTP Referrer e APIs no Google Cloud Console. | **PENDENTE (GCP Manual)** |

---

### 3.3 Severidade MÉDIA

| ID | Origem | Achado | Status |
|---|---|---|---|
| **M-01** | Etapa 6 | CSP `script-src` em `frontend/index.html` bloqueava inline script do React Fast Refresh em `npm run dev`. | **CORRIGIDO** (`vite.config.ts` dev plugin) |
| **M-02** | Etapa 3 | `DELETE /api/users/me` limpa PostgreSQL e `users`/`user_plans` no Firestore, mas omitia `workspaces`, `usage` e conta no Firebase Authentication (LGPD). | **CORRIGIDO (Bloco 1)** |
| **M-03** | Etapa 3 | `firestore.rules` não restringia `workspaceId in ['individual', 'empresa']`. | **CORRIGIDO (Bloco 1)** |
| **M-04** | Etapa 3 | Validação manual de payloads nas rotas Fastify sem schema formal (JSON Schema). | **CORRIGIDO (Bloco 1)** |
| **M-05** | Etapa 3 | Validação fraca de URL em `ProspeccaoView.tsx` e armazenamento de chave BYOK em `localStorage`. | **CORRIGIDO (Bloco 1 — `sessionStorage` + sanitização `https://`)** |
| **M-06** | Etapa 3 | Arquivos `.env.example` fora de sincronia com todas as variáveis exigidas em produção. | **CORRIGIDO (Bloco 1)** |
| **M-07** | Etapa 4 | `billing-reminder-job.ts` usava `setInterval` sem `.unref()`, podendo impedir desligamento gracioso do processo Node. | **CORRIGIDO (Bloco 1)** |
| **M-08** | Etapa 4 | 68 blocos `catch` vazios que engoliam erros silenciosamente (55 no front-end, 13 no back-end) e handlers vazios de `onSnapshot`. | **CORRIGIDO (Bloco 3 — `safe-log.ts` no back/front; `0` catches vazios)** |
| **M-09** | Etapa 4 | 138 ocorrências de tipagem `any` (90 no back-end, 48 no front-end) e `noUnusedLocals: false` em `frontend/tsconfig.json`. | **CORRIGIDO (Bloco 3 — interfaces/guards estritos; `0` usos de `any` e `noUnusedLocals: true`)** |
| **M-10** | Etapa 5 | Presença de `localhost` nas regras de CSP de produção e bundle elevado (`use-case-office.jpg` de 602.958 bytes e views carregadas eager). | **CORRIGIDO (Bloco 3 — CSP dev-only no `vite.config.ts`, `use-case-office.webp` com 25.504 bytes, `React.lazy` + `Suspense`)** |
| **M-11** | Etapa 5 | 4 vulnerabilidades residuais no front-end em `@grpc/grpc-js` (dependência transitiva de `firebase@^13.4.0`). | **PENDENTE (Upstream/Monitorar)** |

---

### 3.4 Severidade BAIXA (Código Morto, Duplicidades e UX)

| ID | Origem | Achado | Status |
|---|---|---|---|
| **B-01** | Etapa 2 | Arquivos mortos: `PerfilView.tsx`, `invoice-extraction.schema.ts`, `document-service.ts`, `storage-service.ts`, `public/assets/` na raiz, `scratch/test-e2e.mjs`, scripts obsoletos em `frontend/scripts/` e PDFs/screenshots órfãos. | **CORRIGIDO (Bloco 2)** |
| **B-02** | Etapa 2 | Dependências não utilizadas no `package.json`: `@google-cloud/vertexai`, `zod`, `@google-cloud/storage`, `puppeteer-core`. | **CORRIGIDO (Bloco 2)** |
| **B-03** | Etapa 2 | Variáveis/imports não usados (TS6133 no front-end e `minDesired` no back-end). | **CORRIGIDO (Bloco 2 — com `noUnusedLocals: true` ativo)** |
| **B-04** | Etapa 2 | Código duplicado: `isMasterOwner`, `'escorpsystems@gmail.com'`, URL REST do Firestore, `showToast`, formatação BRL, dados geográficos. | **CORRIGIDO (Bloco 2 — centralizado em módulos compartilhados)** |
| **B-05** | Etapa 4 | Chamadas bloqueantes a `window.alert()` / `alert()` no front-end. | **CORRIGIDO (Bloco 3 — substituídas por `useToast` não bloqueante; `0` ocorrências)** |

---

## 4. Resumo Cronológico por Etapa (01 a 06 + Blocos 1 a 3)

- **Etapa 1 — Arquitetura, Rotas e Fluxos (`auditorias/01_fluxo_arquitetura_rotas.md`):** Mapeou todas as 28 rotas da API em `backend/src/server.ts`, consumidores no front-end, rotas órfãs e lacunas de timeout/infra.
- **Etapa 2 — Código Morto e Duplicidades (`auditorias/02_codigo_morto_duplicidades.md`):** Levantou arquivos órfãos, scripts auxiliares, pacotes sem uso, símbolos TS6133 e duplicações sistêmicas.
- **Etapa 3 — Segurança, Chaves e Env (`auditorias/03_seguranca_chaves_env.md`):** Corrigiu todos os 5 pontos críticos/altos imediatos (`POST /api/auth/google` contra IDOR, webhook HMAC com `rawBody`, separação `.env.development`/`.env.production` PagBank, headers CSP/segurança e TLS estrito).
- **Etapa 4 — Erros Graves e Estabilidade (`auditorias/04_erros_graves_ajustes.md`):** Corrigiu todos os bloqueadores críticos (cópia dos `.md` dos 5 sub-agentes no `Dockerfile`/build, `Clowe`->`Chloe`, fim da remontagem por `cloudSyncVersion`, fim do double-hash no checkout anônimo, remoção do mock na Home + `URL.revokeObjectURL`, `ErrorBoundary` e verificação de e-mail).
- **Etapa 5 — Build, Performance e Deploy (`auditorias/05_build_infra_producao.md`):** Corrigidas as 3 rotas do front-end (`/api/users/me`, SSE autenticado e `/api/prospecting/generate-phrases`), adicionados headers `Cache-Control` no `firebase.json`, executado `npm audit fix` e removido `.firebase/` do rastreamento Git.
- **Etapa 6 — Varredura Geral Cruzada (`auditorias/06_varredura_geral_cruzada.md`):** Corrigiu CORS no SSE `/api/users/me/stream`, contrato financeiro em `/api/clients/extract-document`, suporte a `x-authenticity-token` no webhook PagBank, ativação imediata em `CREDIT_CARD` `PAID`, atualização dos testes (`40/40`) e CSP dev para Fast Refresh.
- **Blocos 1, 2 e 3 (Endurecimento Final de Código):** Implementados timeouts `AbortController` (`A-06`), polling fallback no PIX autenticado (`A-07`), deduplicação de `/api/users/me/init` (`A-08`), exclusão completa LGPD em `DELETE /api/users/me` (`M-02`), regra `workspaceId` em `firestore.rules` (`M-03`), JSON Schemas no Fastify (`M-04`), BYOK em `sessionStorage` + sanitização de URL (`M-05`), sincronização `.env.example` (`M-06`), `.unref()` no scheduler (`M-07`), faxina completa de arquivos/deps/duplicidades (`B-01`..`B-04`), eliminação integral de `alert()` (`B-05`), eliminação de `catch` vazios (`M-08`), eliminação de `any` com `noUnusedLocals: true` (`M-09`) e otimização de CSP/WebP/lazy loading (`M-10`).

---

## 5. Pendências Restantes (Somente Infraestrutura, Segredos e Upstream)

Todos os itens resolvíveis em código no repositório estão **100% concluídos**. Restam apenas ações manuais externas de ambiente/console e monitoramento de dependência transitiva:

1. **[C-14] Preencher credenciais reais de produção:** `VITE_PAGBANK_PUBLIC_KEY` de produção em `frontend/.env.production` e segredos no painel do Render (`PAGBANK_TOKEN`, `PAGBANK_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `SMTP_PASS`, `ENCRYPTION_KEY`, `DATABASE_URL`, `REDIS_URL`).
2. **[A-05] Provisionamento Render:** Avaliar upgrade do plano Render (`plan: free` -> `starter` ou superior) e associar instâncias gerenciadas de PostgreSQL (`DATABASE_URL`) e Redis (`REDIS_URL`).
3. **[A-09] Google Cloud Console:** Restringir `VITE_FIREBASE_API_KEY` por HTTP Referrer (`opensketch-e7eb1.web.app` / domínio customizado) e limitar as APIs habilitadas à chave pública.
4. **[M-11] Dependência transitiva (`firebase@^13.4.0` -> `@grpc/grpc-js`):** Monitorar atualização major/patch upstream sem breaking change.

---

## 6. Checklist Obrigatório Pré-Deploy

- [x] **Correções de código 100% aplicadas (Etapas 1-6 + Blocos 1, 2 e 3):** Segurança, rotas, LGPD, tipagem estrita (`0` `any`, `noUnusedLocals: true`), tratamento de erros (`0` `catch` vazios), toasts não bloqueantes (`0` `alert`), lazy loading e asset WebP otimizado.
- [x] **Suíte de auditoria verde:** `cd backend && npm run test:audits` retornando **`Test Files 6 passed (6)` \| `Tests 40 passed (40)`**.
- [x] **Builds validados pós-ajustes finais:** `backend` (`npm run build` exit 0, `dist/ai/agency-agents/` com os 5 sub-agentes `.md`) e `frontend` (`npm run build` exit 0, entry principal `142.51 kB`, `dist/index.html` sem `localhost`, sem `'unsafe-inline'` em `script-src` e sem chave Sandbox).
- [ ] **Variáveis de Ambiente de Produção:**
  - `frontend/.env.production`: `VITE_PAGBANK_PUBLIC_KEY` (produção), `VITE_API_URL` apontando para o serviço HTTPS no Render e configs Firebase de produção.
  - Render Environment Variables: `DATABASE_URL`, `REDIS_URL`, `ENCRYPTION_KEY` (32+ bytes aleatórios dedicados), `PAGBANK_TOKEN`, `PAGBANK_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `SMTP_PASS`, `FRONTEND_URL` (`https://opensketch-e7eb1.web.app`), `NODE_ENV=production`.
- [ ] **Google Cloud / Firebase Console:**
  - `VITE_FIREBASE_API_KEY` restrita aos domínios autorizados no GCP.
  - `firestore.rules` publicadas após ajuste de `workspaceId`.
  - Domínio autorizado no Firebase Auth (`opensketch-e7eb1.web.app`).
- [ ] **Painel PagBank Produção:**
  - URL de webhook apontando para `https://<backend-render>/api/webhooks/pagbank`.
  - Token/Secret alinhado com `PAGBANK_WEBHOOK_SECRET` no Render.
- [ ] **Deploy Controlado (somente após aprovação explícita):**
  1. Subir back-end no Render e validar `/health` + SSE + logs de inicialização dos 5 agentes.
  2. Executar `firebase deploy --only hosting,firestore:rules` após `npm run build` em `frontend/`.
  3. Testar ponta a ponta: Login Google/E-mail, criação de caderno, chat com Lana/Chloe/Lois/Mike/Lex, digitalização de documento e checkout PIX/Cartão em produção.
