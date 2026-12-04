# Auditoria Técnica — Etapa 3 de 5: Segurança, Chaves de API, Segredos e Variáveis de Ambiente

**Projeto:** `opensketch` (ESCORP I.D.S.)  
**Data:** 2026-12-03  
**Escopo:** Rastreamento completo de chaves/segredos (`frontend/src`, `frontend/dist`, `backend/src`, `.env*`, `render.yaml`, `firebase.json`), autenticação/autorização, `firestore.rules`, PostgreSQL RLS, proteção contra XSS/SQLi/Injeção, CORS/CSP/Helmet, logs e validação de payloads.

---

## 1. Inventário de Chaves de API, Segredos e Variáveis de Ambiente

### 1.1 Exposição no Bundle do Frontend (`frontend/dist`)
- **Varredura no bundle compilado (`frontend/dist/assets/*.js`, `index.html`):**
  - **Zero chaves privadas vazadas:** não há `GEMINI_API_KEY`, `PAGBANK_TOKEN`, `PAGBANK_SANDBOX_TOKEN`, `SESSION_SECRET`, `DATABASE_URL`, `REDIS_URL`, `SMTP_PASS` nem `BEGIN PRIVATE KEY` no bundle.
  - **`VITE_FIREBASE_API_KEY` (`AIzaSyD5BulaOF...`, 4 ocorrências em `index-DM3rEag4.js`):** chave pública esperada do Firebase Web SDK. **Recomendação obrigatória:** restringir essa chave no Google Cloud Console (APIs & Services -> Credentials) por HTTP Referrer (`https://opensketch-e7eb1.web.app/*` e `https://opensketch-e7eb1.firebaseapp.com/*`) e limitar às APIs do Firebase Auth/Firestore.
  - **⚠️ Risco Crítico de Configuração Cruzada (`VITE_PAGBANK_PUBLIC_KEY`):** `frontend/.env` está atualmente configurado com a **Public Key de Sandbox** do PagBank, enquanto `render.yaml` define `PAGBANK_ENV=production`. Se o frontend for compilado e publicado no Firebase Hosting usando esse `.env`, o `PagSeguro.encryptCard()` criptografará cartões com a chave de Sandbox contra a API de Produção do PagBank (falha de cobrança real). Separar claramente `.env.development` (Sandbox) e `.env.production` (Public Key de Produção).

### 1.2 Inconsistências e Duplicidades nos Arquivos `.env` / Templates
- **`.env.example` (raiz) vs `backend/.env.example`:** duplicados e dessincronizados (`.env.example` da raiz não contém `FIREBASE_PROJECT_ID`, `PAGBANK_*`, `SMTP_*`, `FRONTEND_URL`, `APP_URL`, `ENCRYPTION_KEY`).
- **`frontend/.env.example` obsoleto:** lista apenas `VITE_GOOGLE_CLIENT_ID` (não utilizada em nenhum arquivo de `frontend/src`) e omite as 8 variáveis reais (`VITE_FIREBASE_*`, `VITE_API_BASE_URL`, `VITE_PAGBANK_PUBLIC_KEY`).
- **`backend/.env`:** `PAGBANK_WEBHOOK_SECRET` e `PAGBANK_WEBHOOK_URL` estão vazios; o serviço faz fallback para `PAGBANK_TOKEN` como segredo de assinatura de webhook.
- **Proteção no Git (`.gitignore`):** `.env`, `.env.*` (exceto `*.example`), `service-account.json`, `serviceAccountKey.json`, `*.pem`, `*.key`, `*.p12` e `*.pfx` estão bloqueados e confirmados como **não rastreados** pelo Git.

---

## 2. Vulnerabilidades Críticas e Médias Identificadas

### Crítico 1 — IDOR / Escalação de Tenant em `POST /api/auth/google` (`backend/src/server.ts:525-543`)
- **Evidência:** A rota lê `organizationId` diretamente de `req.body` e grava `[String(organizationId)]` em `session.allowedOrgIds` no Redis **sem validar no banco (`organization_members`)** se o usuário autenticado pertence àquela organização.
- **Impacto:** Qualquer usuário autenticado via Google OIDC pode informar o UUID de outra organização no login e passar a operar `/api/clients` e `/api/ads` daquele tenant, contornando a checagem `allowedList.includes(normalizedHeader)` em `auth-guard.ts:122`.
- **Correção:** Consultar `organization_members` no PostgreSQL (ou remover a rota órfã `/api/auth/google` caso o sistema padronize 100% em Firebase Auth).

### Crítico 2 — Verificação de Assinatura do Webhook PagBank sobre `JSON.stringify(req.body)` (`backend/src/server.ts:2267`)
- **Evidência:** `POST /api/webhooks/pagbank` monta `const rawBody = JSON.stringify(req.body || {});` em vez de capturar o buffer HTTP bruto original da requisição.
- **Impacto:** Diferenças de formatação/espaçamento ou ordem de chaves invalidam o HMAC/SHA-256 em produção, podendo rejeitar notificações legítimas de pagamento (`401 INVALID_WEBHOOK_SIGNATURE`). Além disso, `PAGBANK_WEBHOOK_SECRET` não está configurado em `backend/.env`.
- **Correção:** Registrar parser de conteúdo ou hook `preParsing` no Fastify para preservar o `rawBody` exato em bytes e configurar `PAGBANK_WEBHOOK_SECRET` dedicado no Render.

### Alto 3 — CSP Insegura no Frontend e Ausência de Headers HTTP de Segurança no Firebase Hosting
- **Evidência:**
  - `frontend/index.html:21` define `script-src 'self' 'unsafe-inline' blob: ...` (o `'unsafe-inline'` enfraquece a mitigação contra XSS) e `connect-src ... ws: http:;` (permite conexões sem TLS e não declara os domínios HTTPS de produção como `https://*.onrender.com`, `https://servicodados.ibge.gov.br`, `https://nominatim.openstreetmap.org`, `https://overpass-api.de`).
  - `firebase.json` não declara bloco `hosting.headers` para enviar via HTTP `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` e `Referrer-Policy` (a diretiva `frame-ancestors` não tem efeito quando colocada apenas em `<meta http-equiv="Content-Security-Policy">`).

### Alto 4 — TLS com `rejectUnauthorized: false` em Produção (`backend/src/index.ts:24, 31`)
- **Evidência:** Tanto `pg.Pool` (`ssl: isProduction ? { rejectUnauthorized: false } : undefined`) quanto `ioredis` (`tls: ... { rejectUnauthorized: false }`) desativam a validação da cadeia de certificados em produção.
- **Impacto:** Embora garanta compatibilidade imediata com provedores de certificado autoassinado, deixa a conexão vulnerável a ataques Man-in-the-Middle (MitM).
- **Correção:** Tornar configurável com padrão seguro (`rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false'`) e fornecer o CA do provedor gerenciado quando disponível.

### Médio 5 — `DELETE /api/users/me` Incompleto (`backend/src/server.ts:2011-2032`)
- **Evidência:** Apaga `clients` e `ads` (Postgres) e `users/{uid}` / `user_plans/{uid}` (Firestore), mas **não remove** as subcoleções `users/{uid}/workspaces/individual`, `users/{uid}/workspaces/empresa`, o documento `usage/{uid}` nem revoga/remove a conta no Firebase Auth.

### Médio 6 — Validação de Payload Manual Sem Schema (`backend/src/server.ts`)
- **Evidência:** Apesar de `zod` constar em `backend/package.json`, as rotas (`/api/clients`, `/api/ads`, `/api/payments/*`, `/api/ai/chat`) fazem coerção manual de `(req.body as any)`. Falta validação estrita de tipos, comprimentos máximos e formatos (ex.: e-mail, CPF/CNPJ, URLs).

### Médio 7 — Regra Permissiva em `users/{uid}/workspaces/{workspaceId}` (`firestore.rules:56-58`)
- **Evidência:** `allow read, write: if request.auth != null && request.auth.uid == uid;` permite criar documentos com qualquer `workspaceId` arbitrário e qualquer estrutura sob `workspaces/`.
- **Correção:** Restringir `workspaceId in ['individual', 'empresa']` (além de checar `request.resource.data.uid == uid` na escrita).

### Baixo 8 — Validação Fraca de Protocolo de Link Externo (`frontend/src/views/ProspeccaoView.tsx:1186`)
- **Evidência:** `href={selectedOpp.website.startsWith('http') ? selectedOpp.website : \`https://\${selectedOpp.website}\`}` testa apenas prefixo `'http'` em vez de `/^https?:\/\//i` (ex.: `http:javascript:...` passaria no `startsWith('http')`).

### Baixo 9 — Chave Gemini BYOK em `localStorage` (`frontend/src/views/ConfiguracoesView.tsx`)
- **Evidência:** A chave opcional do usuário (`opensketch_user_gemini_key`) fica em texto puro no `localStorage`. Qualquer script malicioso de terceiros ou XSS teria acesso de leitura. Manter alerta claro ao usuário ou migrar para `sessionStorage` / backend cifrado.

---

## 3. Controles de Segurança Confirmados como Sólidos

- **Zero Sinks de XSS / Execução Dinâmica:** nenhuma ocorrência de `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval()` ou `new Function()` em `frontend/src` ou `backend/src`.
- **Proteção contra SQL Injection:** 100% das queries em `TenantScopedRepository`, `TenantContextRunner` e `server.ts` usam parâmetros posicionais (`$1, $2, ...`), sem concatenação de entrada do usuário em SQL.
- **PostgreSQL Row-Level Security (RLS):** `ENABLE` e `FORCE ROW LEVEL SECURITY` ativos em todas as tabelas críticas (`sales_documents`, `document_items`, `clients`, `ads`, `b2b_prospecting_leads`, `chat_messages`, `user_profiles`) com escopo transacional via `set_config('app.current_user_id', ..., true)`.
- **Proteção nOAuth / Account Takeover:** `email_verified === true` exigido em `auth-guard.ts`, `server.ts`, `pagbank-service.ts` e `firestore.rules` antes de reivindicar `pending_subscriptions` ou privilégio de conta mestre.
- **Criptografia e Redação de Segredos:**
  - `documentTaxId` cifrado em repouso com AES-256-GCM (`crypto-utils.ts`).
  - `sessionId` (CSPRNG 256-bit) e `activationToken` armazenados como hash SHA-256 no Redis/Firestore.
  - Cookies de sessão com prefixo `__Host-`, `HttpOnly`, `Secure` (prod), `SameSite=Strict` e `signed: true` validados via `unsignCookie`.
  - Cartão de Crédito: backend bloqueia explicitamente campos abertos (`RAW_CARD_DATA_FORBIDDEN`) e aceita apenas `card.encrypted` do SDK PagBank.
  - `handleServerError` + `SecretsVault.redactSensitiveData` impedem vazamento de stack traces, strings de conexão (`postgresql://`, `redis://`), chaves `AIzaSy...`, tokens `Bearer` e blocos PEM nos logs/respostas.
  - **CORS & Helmet no Backend:** lista branca estrita de origens (`corsOrigins`), HSTS com preload em produção, `frameguard: deny`, `noSniff: true`, limite global de 1 MB (8 MB apenas em rotas de upload/chat com anexo) e rate limiting por ação/IP/UID.


---

## 4. Status das Correções Aplicadas (2026-12-03)

| Item | Severidade | Status | Evidência / Arquivos Atualizados |
|---|---|---|---|
| 1. IDOR / Escalação de Tenant em `POST /api/auth/google` | Crítico | **CORRIGIDO** | [`backend/src/server.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/backend/src/server.ts#L550-L590) valida vínculo real em `organization_members` + `users` (`google_sub`) antes de atribuir `activeOrgId` e `allowedOrgIds`, retornando `403 FORBIDDEN_TENANT_ACCESS` caso contrário. |
| 2. Assinatura HMAC do Webhook PagBank sobre `rawBody` | Crítico | **CORRIGIDO** | [`backend/src/server.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/backend/src/server.ts#L210-L225) captura `(req as any).rawBody` no content-type parser `application/json` antes de `POST /api/webhooks/pagbank`, e [`backend/.env.example`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/backend/.env.example#L48-L53) explicita `PAGBANK_WEBHOOK_SECRET`. |
| 3. Separação de Ambientes PagBank (Sandbox vs Produção) | Crítico (Config) | **CORRIGIDO** | `VITE_PAGBANK_PUBLIC_KEY` de Sandbox movida para `frontend/.env.development`, criado `frontend/.env.production` com placeholder vazio e atualizados [`frontend/.env.example`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/.env.example) e [`frontend/.env.production.example`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/.env.production.example). Verificado que a chave de Sandbox não entra no `frontend/dist/`. |
| 4. CSP e Headers HTTP de Segurança | Alto | **CORRIGIDO** | [`frontend/index.html`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/index.html#L21) atualizado com `https://*.onrender.com`, `https://servicodados.ibge.gov.br`, `https://nominatim.openstreetmap.org`, `https://overpass-api.de`, `https://assets.pagseguro.com.br` e remoção de `'unsafe-inline'` em `script-src` e `http:` genérico. [`firebase.json`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/firebase.json#L9-L20) configurado com `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` e `Permissions-Policy`. |
| 5. Verificação Estrita de TLS no PostgreSQL e Redis | Alto | **CORRIGIDO** | [`backend/src/index.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/backend/src/index.ts#L21-L48) aplica `rejectUnauthorized: true` por padrão em produção, com suporte opcional a CA customizado via `DB_SSL_CA` / `TLS_CA_CERT`. |

### Validação de Build Pós-Correções
- **Backend (`npm.cmd run build` em `backend/`):** concluído com código de saída `0`.
- **Frontend (`npm.cmd run build` em `frontend/`):** concluído com código de saída `0`.
