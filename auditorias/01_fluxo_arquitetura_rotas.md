# Auditoria Técnica — Etapa 1 de 5: Arquitetura, Fluxo de Comunicação e Rotas

**Projeto:** `opensketch` (ESCORP I.D.S.)  
**Data:** 2026-12-03  
**Escopo:** `frontend/src/`, `backend/src/server.ts`, serviços de integração, `firebase.json`, `render.yaml` e `frontend/index.html`.

---

## 1. Visão Geral da Arquitetura e Topologia de Deploy

- **Frontend (SPA React/Vite):** publicado no Firebase Hosting (`https://opensketch-e7eb1.web.app`), com rewrite global `"**" -> "/index.html"` em `firebase.json` (sem proxy `/api/**`). Comunica-se com o backend via `VITE_API_BASE_URL` (`getApiBaseUrl()`), além de conectar diretamente ao **Firebase Auth**, **Cloud Firestore** (`onSnapshot` / `getDoc` / `setDoc`) e APIs públicas (IBGE, Nominatim, Overpass, Gemini BYOK).
- **Backend (Fastify + TypeScript):** implantado no Render (`render.yaml`, `plan: free`, `healthCheckPath: /api/health`), utilizando:
  - **PostgreSQL (`pg.Pool`)** e **Redis (`ioredis`)** (opcionais em runtime quando `DATABASE_URL` / `REDIS_URL` não estão configurados no Render; caem para fallback em memória no `DistributedRateLimiter` / `PagBankBillingService`).
  - **Firebase / Firestore REST API** via `google-auth-library` (`GoogleAuth` / Service Account).
  - **APIs Externas:** Google Gemini (`generativelanguage.googleapis.com`), PagBank Orders API v2 (`api.pagseguro.com/orders` ou `sandbox.api.pagseguro.com/orders`), Google Places API, OpenStreetMap (Nominatim + Overpass), Google OAuth2 / Firebase SecureToken certs e SMTP (`nodemailer`).

---

## 2. Mapeamento Completo das Rotas da API (`backend/src/server.ts`)

| # | Método & Rota | Linha | Auth (`preHandler`) | Destino / Processamento | Retorno (`Response`) | Chamado pelo Frontend? |
|---|---|---:|---|---|---|---|
| 1 | `GET /health` | 502 | Público | Status em memória + flags de env (`geminiConfigured`) | `{ status: 'ok', service, timestamp, geminiConfigured }` | Não (Render usa `/api/health`) |
| 2 | `GET /api/health` | 511 | Público | Healthcheck do Render | `{ status: 'ok', service, timestamp }` | Não (Render healthCheckPath) |
| 3 | `POST /api/auth/google` | 524 | Público (Rate Limit 15/min) | Valida Google ID Token (`verifyGoogleIdToken`), cria sessão no Redis (`sess:<sha256>`) e seta cookie `__Host-opensketch_sid` | `{ user: { id, email, scope, organizationId } }` | **Não** (Frontend usa Firebase Auth direto) |
| 4 | `GET /api/auth/session` | 570 | `authGuard.authenticate` (Cookie + Redis) | Lê sessão validada do Redis | `{ user: toSessionUserDTO(user) }` | **Não** |
| 5 | `POST /api/auth/logout` | 575 | Cookie opcional | Revoga sessão no Redis e limpa cookie | `{ message }` | Sim (`App.tsx:1276`) |
| 6 | `GET /api/clients` | 591 | `authGuard.authenticate` (Cookie + Redis) | PostgreSQL (`TenantScopedRepository.listClients`) | `{ clients: ClientDTO[] }` | **Não** (Clientes usam `AppStorage` + Firestore) |
| 7 | `POST /api/clients` | 597 | `authGuard.authenticate` | PostgreSQL (`createClient` com `documentTaxId` em AES-256-GCM) | `201 { client: ClientDTO }` | **Não** |
| 8 | `PUT /api/clients/:id` | 624 | `authGuard.authenticate` | PostgreSQL (`updateClient`) | `{ client: ClientDTO }` | **Não** |
| 9 | `DELETE /api/clients/:id` | 636 | `authGuard.authenticate` | PostgreSQL (`deleteClient`) | `{ success: boolean }` | **Não** |
| 10 | `GET /api/ads` | 647 | `authGuard.authenticate` | PostgreSQL (`listAds`) | `{ ads: AdDTO[] }` | **Não** (Anúncios usam `AppStorage` + Firestore) |
| 11 | `POST /api/ads` | 653 | `authGuard.authenticate` | PostgreSQL (`createAd`) | `201 { ad: AdDTO }` | **Não** |
| 12 | `DELETE /api/ads/:id` | 676 | `authGuard.authenticate` | PostgreSQL (`deleteAd`) | `{ success: boolean }` | **Não** |
| 13 | `POST /api/prospecting/generate-phrases` | 687 | `requireAuth` | Gemini (`gemini-2.5-flash` / fallback, timeout 12s) -> 3 frases comerciais | `{ phrases: string[], source }` | Sim (`ai-conversational-service.ts:1318` e `:1428` ⚠️) |
| 14 | `GET /api/ai/agents` | 780 | `requireAuth` | Lista agentes de IA carregados no servidor | `{ agents }` | **Não** |
| 15 | `GET /api/ai/quota` | 789 | `requireAuth` | Firestore `usage/{uid}` + `users/{uid}` | `{ plan, isOwner, limit, used, remaining, unlimited, resetMonth }` | Sim (`ai-conversational-service.ts:441`) |
| 16 | `POST /api/ai/chat` | 832 | `requireAuth` | Checa cota mensal (`AiQuotaGuard`), chama Gemini (`timeout 35s`) com fallback local | `{ text, agentUsed, source, quota }` | Sim (`ai-conversational-service.ts:504`, `FinanceiroView.tsx:309`) |
| 17 | `POST /api/prospecting/search` | 1126 | `requireAuth` | Google Places API (`timeout 6s`) com fallback para catálogo local | `{ places, source }` | **Não** (substituído por `/api/ai/prospection`) |
| 18 | `POST /api/clients/extract-document` | 1255 | `requireAuth` | Gemini Vision (`timeout 9s`) para extrair dados de NF/documento (limite 8 MB) | `{ extracted, source }` ou fallback | Sim (`ClientesView.tsx:141`) |
| 19 | `POST /api/ai/prospection` | 1442 | `requireAuth` | Nominatim (`5s`) + Overpass API (`4.5s` por polo) + 3 polos B2B | `{ opportunities, source }` | Sim (`places-prospecting-service.ts:182`, `ProspeccaoView.tsx:257`) |
| 20 | `POST /api/users/me/init` | 1948 | `requireAuth` | Inicializa ou recupera plano em Firestore `users/{uid}` / `pending_subscriptions` | `UserPlanDTO` | Sim (`App.tsx:395`, `user-plan-service.ts:191`) |
| 21 | `GET /api/users/me` | 1981 | `requireAuth` | Lê plano atual em `PagBankBillingService` / Firestore | `UserPlanDTO` | **Não** (Frontend chama `/api/users/me/plan` quebrado ⚠️) |
| 22 | `DELETE /api/users/me` | 2011 | `requireAuth` | Apaga registros no Postgres + Firestore (`users`, `user_plans`), revoga Redis e limpa cookie | `{ deleted: true }` | **Não** (UI de encerramento não chama esta rota ainda) |
| 23 | `GET /api/users/me/stream` | 2034 | `requireAuth` | SSE (`text/event-stream`) com heartbeat e eventos do `PagBankBillingService` | Stream SSE de `UserPlanDTO` | Sim (`user-plan-service.ts:420` ⚠️ URL relativa quebrada) |
| 24 | `POST /api/payments/checkout` | 2074 | Público (Rate Limit 5/min) | Checkout anônimo PagBank Orders v2 (PIX `qr_codes` ou Cartão `card.encrypted`) | `{ mode, checkoutId, orderId, referenceId, pixCopyPaste, ... }` | Sim (`user-plan-service.ts:527`) |
| 25 | `GET /api/payments/activation-status` | 2114 | Público (Rate Limit 20/min) | Consulta `paid_activations/{tokenHash}` no Firestore | `{ valid, status, maskedEmail, plan }` | Sim (`user-plan-service.ts:574`) |
| 26 | `POST /api/payments/complete-activation` | 2163 | `requireAuth` | Ativa plano pago para `user.userId` e marca ativação como `completed` | `{ activated: true, userPlan: UserPlanDTO }` | Sim (`user-plan-service.ts:594`) |
| 27 | `POST /api/payments/create-checkout` | 2199 | `requireAuth` (Rate Limit 5/min) | Checkout autenticado PagBank Orders v2 (PIX ou Cartão `card.encrypted`) + e-mail SMTP | `{ mode, checkoutId, orderId, chargeId, chargeStatus, pixCopyPaste, ... }` | Sim (`user-plan-service.ts:472`) |
| 28 | `POST /api/webhooks/pagbank` | 2266 | Assinatura HMAC (`verifyWebhookSignature`) | Valida `PAID`/`AUTHORIZED`/`AVAILABLE`, ativa `users/{uid}` ou cria `paid_activations` + e-mail | `{ received: true }` | Externo (PagBank -> Render) |

---

## 3. Pontos Quebrados, Destinos Errados e Inconsistências Encontradas

### Crítico 1 — Endpoint inexistente `/api/users/me/plan` (`404`)
- **Onde:** `frontend/src/services/user-plan-service.ts:329` (`fetch(\`\${getApiBaseUrl()}/api/users/me/plan\`, ...)`).
- **Problema:** O backend (`backend/src/server.ts`) expõe `GET /api/users/me` (linha 1981), **não** `/api/users/me/plan`. Todas as consultas imediatas de atualização de plano recebem `404 RESOURCE_NOT_FOUND` silenciosamente (capturado por `.catch(() => {})`).

### Crítico 2 — `EventSource('/api/users/me/stream')` com URL relativa e sem Bearer Token
- **Onde:** `frontend/src/services/user-plan-service.ts:420`.
- **Problema:**
  1. Usa URL relativa `'/api/users/me/stream'` em vez de `${getApiBaseUrl()}/api/users/me/stream`. Em produção no Firebase Hosting (`firebase.json` reescreve `**` para `/index.html`), a requisição SSE bate no Hosting e recebe HTML em vez de `text/event-stream`.
  2. Mesmo apontando para o Render, `EventSource` nativo não envia `Authorization: Bearer <idToken>`, e cookies `SameSite=Strict` não trafegam entre `opensketch-e7eb1.web.app` e `*.onrender.com`. O listener em tempo real só funciona hoje via **Firestore `onSnapshot`**.

### Crítico 3 — Chamada com URL relativa em `ai-conversational-service.ts:1428`
- **Onde:** `frontend/src/services/ai-conversational-service.ts:1428`.
- **Problema:** `fetchImpl('/api/prospecting/generate-phrases', ...)` omite `getApiBaseUrl()` (ao contrário da linha 1318 do mesmo arquivo que usa `${getApiBaseUrl()}/api/prospecting/generate-phrases`) e também não envia o header `Authorization: Bearer ${idToken}`, falhando em produção no Firebase Hosting e caindo sempre no gerador local.

### Crítico 4 — CSP `connect-src` em `frontend/index.html:21` bloqueia APIs HTTPS externas em produção
- **Onde:** `frontend/index.html:21`.
- **Problema:** A diretiva `connect-src` lista apenas `'self'`, alguns domínios Google/BrasilAPI, `ws:` e `http:` (inseguro), mas **não** inclui `https://*.onrender.com` (backend em produção), `https://servicodados.ibge.gov.br`, `https://nominatim.openstreetmap.org` nem `https://overpass-api.de`. Navegadores estritos com a meta CSP bloqueiam requisições `fetch` para o backend no Render e para IBGE/OSM em HTTPS.

### Médio 5 — Desconexão entre rotas CRUD PostgreSQL e persistência real do Frontend
- **Onde:** `backend/src/server.ts` linhas 524–685 (`/api/auth/google`, `/api/auth/session`, `/api/clients`, `/api/ads`) vs `frontend/src/services/app-storage.ts` e `cloud-sync-service.ts`.
- **Problema:** O frontend autentica exclusivamente via Firebase Auth e sincroniza workspaces no Firestore (`users/{uid}/workspaces/{env}`). As rotas `/api/clients` e `/api/ads` (PostgreSQL com auth via cookie Redis de `/api/auth/google`) não são consumidas pelo frontend, assim como `DELETE /api/users/me` (criada no backend) ainda não é chamada pelo botão "Encerrar conta completa" em `ConfiguracoesView.tsx`.

---

## 4. Gargalos, Timeouts e Riscos de Sincronização

1. **Chamadas externas no Backend sem `AbortController` / timeout:**
   - `backend/src/security/auth-guard.ts:63`: `fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com')` é executado **a cada requisição autenticada** sem cache local e sem timeout — se o endpoint do Google oscilar, toda a API trava.
   - `backend/src/security/ai-quota-guard.ts:92, 125`, `backend/src/security/billing-reminder-job.ts:34, 61` e `backend/src/security/pagbank-service.ts:86, 142, 556, 629, 643, 699, 729`: chamadas REST ao Firestore sem `AbortController` timeout.
2. **Cold Start do Render (`plan: free` em `render.yaml`):**
   - Após 15 minutos de inatividade, o container no Render hiberna e leva ~30–60s para responder. Chamadas do frontend sem retry/backoff (ex.: `/api/users/me/init` ou `/api/payments/create-checkout`) podem sofrer timeout de conexão na primeira requisição.
3. **Ausência de `DATABASE_URL` e `REDIS_URL` no `render.yaml`:**
   - Sem essas variáveis configuradas no Render, o backend opera com fallback em memória para rate limit e ativações pendentes, perdendo estado em memória a cada restart/hibernação (embora `users/{uid}` e `paid_activations` persistam no Firestore).
4. **Loops Infinitos:**
   - Não foram encontrados loops infinitos de polling no frontend nem no backend; o SSE `/api/users/me/stream` possui apenas `setInterval` de heartbeat e `BillingReminderJob` roda em intervalo periódico com guarda `jobStarted`.

---

## 5. Resumo das Ações Recomendadas (para etapas seguintes)

1. Corrigir `/api/users/me/plan` -> `/api/users/me` e remover/corrigir `EventSource('/api/users/me/stream')` em `user-plan-service.ts`.
2. Corrigir `fetchImpl('/api/prospecting/generate-phrases')` em `ai-conversational-service.ts:1428` para usar `${getApiBaseUrl()}/api/prospecting/generate-phrases` com `Authorization: Bearer`.
3. Atualizar `connect-src` em `frontend/index.html` para permitir `https://*.onrender.com`, `https://servicodados.ibge.gov.br`, `https://nominatim.openstreetmap.org` e `https://overpass-api.de` (ou `https:`).
4. Adicionar cache em memória (respeitando `Cache-Control: max-age`) e `AbortController` timeout em `auth-guard.ts:63` e nas chamadas REST ao Firestore em `ai-quota-guard.ts` e `pagbank-service.ts`.
5. Conectar `handleTerminateFullAccount` em `App.tsx` / `ConfiguracoesView.tsx` à rota `DELETE /api/users/me` do backend.
