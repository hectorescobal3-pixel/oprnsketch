# Auditoria Técnica — Etapa 5 de 5: Integridade de Build, Performance e Prontidão para Deploy

**Projeto:** `opensketch` (ESCORP I.D.S.)  
**Data:** 2026-12-03  
**Escopo:** Configuração de build (`vite.config.ts`, `tsconfig.json`, `package.json`, `backend/Dockerfile`), vulnerabilidades de pacotes (`npm audit`), tamanho e composição dos bundles (`frontend/dist`), varredura de caminhos locais/localhost/sandbox e prontidão de infraestrutura (GitHub, Firebase Hosting e Render).

---

## 1. Integridade de Build e Configurações (`Vite`, `TypeScript`, `Docker`)

- **Compilação atual:**
  - `backend` (`npm run build` -> `tsc` + cópia de `src/ai/agency-agents` para `dist/ai/agency-agents`): **OK (`exit 0`)**, copiando 74 arquivos `.md` de sub-agentes.
  - `frontend` (`npm run build` -> `tsc && vite build`): **OK (`exit 0`)**, `sourcemap: false` em `vite.config.ts` (não expõe código-fonte original em produção).
- **Configurações de atenção:**
  - `frontend/tsconfig.json:15-16`: `noUnusedLocals: false` e `noUnusedParameters: false` permitem acúmulo silencioso de código morto.
  - `backend/tsconfig.json`: `strict: true`, `module: NodeNext`, `declaration: true` (saudável; `declaration: true` é opcional para app final, mas não traz erro).
  - `frontend/vite.config.ts:10`: usa `rollupOptions.output.manualChunks` no Vite 8 (Rolldown), com aviso de chunks > 500 KB a cada build.

---

## 2. Auditoria de Vulnerabilidades em Pacotes (`npm audit`)

### Backend (`backend/`)
- **`npm audit` (produção e completo):** **`found 0 vulnerabilities`** (100% limpo).

### Frontend (`frontend/`)
- **`npm audit` (produção e completo):** **`5 high severity vulnerabilities`**:
  1. **`websocket-driver <=0.8.1` (`high`, 3 advisories):** exaustão de memória em frames fragmentados / buffer pós-fechamento (`GHSA-7487-9gcw-9w8w`, `GHSA-v674-7268-hvqh`, `GHSA-j7r2-xppq-m353`). **Correção segura sem breaking change via `npm audit fix`.**
  2. **`@grpc/grpc-js <=1.13.5` (`high`, 2 advisories):** validação de certificados em `getAuthContext` e exposição de mensagens de erro (`GHSA-m9gg-hp2v-232j`, `GHSA-f596-whhp-79r4`), transitivo via `firebase@^13.4.0` -> `@firebase/firestore`. **Nota técnica:** `@grpc/grpc-js` não é empacotado no bundle Web do navegador pelo Vite (usado apenas em runtime Node), mas deve ser atualizado via bump da versão do `firebase` ou `overrides` no `package.json` — **nunca** rodar `npm audit fix --force`, pois faria downgrade destrutivo para `firebase@9.14.0`.

---

## 3. Análise de Performance e Tamanho do Bundle (`frontend/dist`)

**Tamanho total de `frontend/dist`:** **1.986,57 KB (1,94 MB)** (14 arquivos).

| Arquivo | Tamanho Bruto | Gzip | Observação |
|---|---:|---:|---|
| `assets/use-case-office.jpg` | **588,83 KB** | — | Maior arquivo do deploy (~30% do total). Deve ser convertido para WebP otimizado (~60–90 KB). |
| `assets/vendor-firebase-*.js` | **554,24 KB** | 170,73 KB | Acima do limite de 500 KB (SDK Firebase Auth + Firestore). |
| `assets/index-*.js` | **512,59 KB** | 131,77 KB | Acima do limite de 500 KB — todas as 10 views e a LandingPage são carregadas de forma síncrona em `App.tsx`, sem `React.lazy()` / `Suspense`. |
| `assets/vendor-react-*.js` | 136,54 KB | 45,32 KB | Adequado. |
| `hero-bg.jpg` | 81,14 KB | — | Adequado (pode ir para WebP). |
| `assets/opensketch-app-preview.jpg` | 59,07 KB | — | Adequado. |
| `assets/opensketch-brand-reference.jpg` | 44,17 KB | — | Adequado. |

- **Cache HTTP ausente em `firebase.json`:** `firebase.json` configura headers de segurança, mas não define `Cache-Control: no-cache` para `/index.html` nem `Cache-Control: public, max-age=31536000, immutable` para `/assets/**`. Sem `no-cache` no `index.html`, dispositivos (PC/tablet/celular) podem servir versão antiga da SPA após um novo deploy.

---

## 4. Prontidão para Deploy (GitHub / Firebase Hosting / Render)

### 4.1 Varredura de Caminhos Locais, `localhost` e Sandbox
- **Caminhos Windows hardcoded (`C:\...`, `Users\...`):** **0 ocorrências** em `frontend/src`, `backend/src`, `frontend/dist`, `firebase.json`, `render.yaml` e `Dockerfile`.
- **URLs de Sandbox em produção:**
  - `frontend/dist`: **0 ocorrências** da Public Key ou URL de Sandbox.
  - `backend/src/security/pagbank-service.ts:309`: `https://sandbox.api.pagseguro.com/orders` é usado apenas quando `PAGBANK_ENV === 'sandbox'`; `render.yaml` define `PAGBANK_ENV=production`.
- **Ocorrências de `localhost` / `127.0.0.1`:**
  - `frontend/index.html:21`: CSP ainda contém `http://localhost:3001 http://127.0.0.1:3001 ws://localhost:*` na meta tag servida em produção.
  - `backend/src/index.ts:37`, `server.ts:153, 164, 2344`: fallbacks seguros de desenvolvimento (sobrescritos por env vars em `render.yaml`).
  - `frontend/dist/assets/vendor-firebase-*.js`: string interna do emulador oficial do próprio SDK Firebase (inofensiva).

### 4.2 Achados Críticos e Altos Bloqueantes Antes do Deploy

| # | Severidade | Achado / Pendência | Impacto em Produção |
|---|---|---|---|
| 1 | **CRÍTICO** | `frontend/.env.production` está com `VITE_PAGBANK_PUBLIC_KEY=` **vazia** | Pagamentos com **Cartão de Crédito** falharão em produção até inserir a Public Key de Produção do PagBank (após aprovação do chamado `1485183238`). |
| 2 | **CRÍTICO** | **Rotas quebradas da Etapa 1 ainda não corrigidas no Frontend:** `user-plan-service.ts:329` (`/api/users/me/plan` -> 404), `user-plan-service.ts:420` (`EventSource('/api/users/me/stream')` relativa) e `ai-conversational-service.ts:1428` (`'/api/prospecting/generate-phrases'` relativa sem Bearer) | Consultas imediatas de plano dão 404, SSE bate no HTML do Hosting e geração secundária de frases cai sempre no fallback local. |
| 3 | **CRÍTICO** | **Variáveis obrigatórias no Render (`render.yaml`):** `PAGBANK_WEBHOOK_SECRET`, `PAGBANK_WEBHOOK_URL`, `PAGBANK_TOKEN`, `GEMINI_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `SMTP_PASS` (`sync: false`) e ausência de `ENCRYPTION_KEY` dedicada | Sem `PAGBANK_WEBHOOK_SECRET`, o webhook falha/usa fallback; sem `ENCRYPTION_KEY` dedicada, qualquer rotação de `SESSION_SECRET` invalida `documentTaxId` cifrados no Postgres. |
| 4 | **ALTO** | **`render.yaml` em `plan: free` (hibernação após 15 min)** | Cold start de 30–60s pode causar timeout em webhooks do PagBank e falhas na primeira requisição de checkout/IA. |
| 5 | **ALTO** | **`5 high severity vulnerabilities` no `npm audit` do Frontend** (`websocket-driver` e `@grpc/grpc-js`) | Dependências com vulnerabilidades de alta severidade registradas no lockfile do frontend. |
| 6 | **ALTO** | **Performance & Cache:** 2 chunks JS > 500 KB (`index` 512 KB + `vendor-firebase` 554 KB), imagem `use-case-office.jpg` de **588,83 KB** sem compressão WebP e falta de `Cache-Control` em `firebase.json` | Carregamento inicial lento em 4G/mobile e risco de cache obsoleto de `index.html` após deploys. |
| 7 | **ALTO** | **Higiene Git antes do push:** `.firebase/hosting.*.cache` está rastreado no Git (deve ir para `.gitignore` + `git rm --cached`), e há arquivos novos não rastreados essenciais para o build (`ErrorBoundary.tsx`, `pagbank-sdk.ts`, `MinhaEquipeView.tsx`) além de 21 arquivos modificados pendentes de commit | Risco de commit parcial quebrar o build remoto ou poluir o repositório com cache local do Firebase CLI. |
| 8 | **MÉDIO** | `localhost` / `127.0.0.1` presentes na CSP de `frontend/index.html:21` e `noUnusedLocals: false` em `frontend/tsconfig.json` | Permite conexões locais na CSP de produção e oculta código morto no compilador. |


---

## 5. Status das Correções Aplicadas (2026-12-03)

| Item | Severidade | Status | Evidência / Arquivos Atualizados |
|---|---|---|---|
| 1. Correção de `/api/users/me/plan` -> `/api/users/me` | Crítico | **CORRIGIDO** | [`user-plan-service.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/services/user-plan-service.ts#L326-L334) atualizado para consultar `GET ${getApiBaseUrl()}/api/users/me`. |
| 2. Correção do streaming SSE `/api/users/me/stream` | Crítico | **CORRIGIDO** | [`user-plan-service.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/services/user-plan-service.ts#L418-L468) substituiu `EventSource('/api/users/me/stream')` relativo por `fetch` SSE autenticado apontando para `${getApiBaseUrl()}/api/users/me/stream` com `Authorization: Bearer` e `AbortController`. |
| 3. Correção de `/api/prospecting/generate-phrases` | Crítico | **CORRIGIDO** | [`ai-conversational-service.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/services/ai-conversational-service.ts#L1425-L1445) atualizado para usar `${getApiBaseUrl()}/api/prospecting/generate-phrases` com header `Authorization: Bearer`. |
| 4. Regras de `Cache-Control` no Firebase Hosting | Alto | **CORRIGIDO** | [`firebase.json`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/firebase.json#L22-L33) configurado com `no-cache, no-store, must-revalidate` em `/index.html` e `public, max-age=31536000, immutable` em `/assets/**`. |
| 5. Segurança de Pacotes (`npm audit fix`) e Higiene Git | Alto | **PARCIAL / CORRIGIDO** | `npm audit fix` (sem `--force`) em `frontend/` eliminou a vulnerabilidade de `websocket-driver`, restando apenas 4 advisories de `@grpc/grpc-js` (transitivo de `firebase@^13.4.0`, não empacotado no bundle Web, que exigiriam `--force` com downgrade para `firebase@9.14.0`). `.firebase/` adicionado ao [`.gitignore`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/.gitignore#L38-L39) e `.firebase/hosting.*.cache` removido do índice com `git rm -r --cached .firebase`. |

### Validação de Build Pós-Correções (sem commit/push)
- **Backend (`npm.cmd run build` em `backend/`):** concluído com código de saída `0`.
- **Frontend (`npm.cmd run build` em `frontend/`):** concluído com código de saída `0`.
