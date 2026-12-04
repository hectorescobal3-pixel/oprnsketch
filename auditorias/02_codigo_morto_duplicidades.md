# Auditoria Técnica — Etapa 2 de 5: Código Morto, Arquivos Órfãos, Dependências e Duplicidades

**Projeto:** `opensketch` (ESCORP I.D.S.)  
**Data:** 2026-12-03  
**Escopo:** Varredura estática completa de grafo de imports, `tsc --noEmit --noUnusedLocals --noUnusedParameters`, `package.json`, `git ls-files` e análise de padrões duplicados em `frontend/` e `backend/`.

---

## 1. Arquivos Mortos, Componentes Não Utilizados e Artefatos Legados

### 1.1 Código-fonte morto em `frontend/src/` e `backend/src/`
| Arquivo | Tamanho / Linhas | Motivo | Pode remover com segurança? |
|---|---:|---|---|
| `frontend/src/views/PerfilView.tsx` | 843 linhas | Importado em `frontend/src/App.tsx:42`, mas **nunca renderizado** (`TS6133`). Toda a edição de perfil foi absorvida por `ConfiguracoesView.tsx`. | **Sim** (removendo também o import na linha 42 de `App.tsx`) |
| `backend/src/ai/schemas/invoice-extraction.schema.ts` | — | Não importado em nenhum arquivo de `backend/src` nem em `audits/`. | **Sim** |
| `backend/src/modules/documents/document-service.ts` | — | Não importado em nenhum arquivo de `backend/src` nem em `audits/`. | **Sim** |
| `backend/src/modules/documents/storage-service.ts` | — | Não importado em nenhum arquivo de `backend/src` nem em `audits/`. Único consumidor de `@google-cloud/storage`. | **Sim** |

### 1.2 Assets e Artefatos Legados Rastreados no Git
- **Pasta `public/assets/` duplicada na raiz (3 arquivos):** `public/assets/opensketch-brand-reference.jpg`, `public/assets/opensketch-logo.svg` e `public/assets/opensketch-monogram.svg` são cópias exatas de `frontend/public/assets/` (único diretório empacotado pelo Vite/Firebase Hosting).
- **`scratch/test-e2e.mjs` (18.439 B):** cópia antiga rastreada no Git, duplicada de `frontend/scripts/test-e2e.mjs` (18.416 B).
- **21 scripts avulsos em `frontend/scripts/*.mjs`:** 4 geradores de PDF e 17 scripts Puppeteer E2E antigos, nenhum vinculado a `package.json` (`scripts`).
- **44 screenshots PNG em `frontend/test-screenshots/*.png`:** rastreados no Git apesar de `test-screenshots/*.png` constar no `.gitignore` (foram comitados antes da regra).
- **6 PDFs de relatórios anteriores na raiz (~2 MB):** `dossie-auditoria-geral-opensketch.pdf`, `Dossie_Auditoria_Tecnica_Completa_opensketch_ESCORP_IDS.pdf`, `..._Atualizado.pdf`, `..._Final.pdf`, `relatorio-auditoria-modulos-ia-opensketch.pdf`, `relatorio-auditoria-seguranca-opensketch.pdf`.

---

## 2. Dependências Não Utilizadas nos `package.json`

### `backend/package.json`
| Pacote | Seção | Situação | Ação Recomendada |
|---|---|---|---|
| `@google-cloud/vertexai` (`^1.1.0`) | `dependencies` | **0 referências** em todo o repositório (chamadas Gemini usam `fetch` REST direto). | **Remover imediatamente** (reduz tempo de build e tamanho da imagem Docker no Render) |
| `zod` (`^4.6.7`) | `dependencies` | **0 referências** em `backend/src` e `audits/`. | **Remover** (ou adotar de fato na validação de schemas das rotas) |
| `@google-cloud/storage` (`^9.0.0`) | `dependencies` | Referenciado apenas pelo arquivo morto `backend/src/modules/documents/storage-service.ts`. | **Remover junto com `storage-service.ts`** |

### `frontend/package.json`
| Pacote | Seção | Situação | Ação Recomendada |
|---|---|---|---|
| `puppeteer-core` (`^25.18.1`) | `devDependencies` | Usado apenas pelos scripts manuais antigos em `frontend/scripts/*.mjs`; nunca usado no build/app. | **Remover** se os scripts legados de `frontend/scripts/` forem arquivados/removidos |

---

## 3. Rotas Órfãs na API (`backend/src/server.ts`)

| Rota | Linha | Situação |
|---|---:|---|
| `POST /api/auth/google` | 524 | Órfã — frontend autentica exclusivamente via Firebase Auth. |
| `GET /api/auth/session` | 570 | Órfã — nenhuma tela consome sessão cookie/Redis desta rota. |
| `GET/POST/PUT/DELETE /api/clients` | 591–636 | Órfãs — frontend persiste clientes em `AppStorage` + Firestore `users/{uid}/workspaces/{env}`. |
| `GET/POST/DELETE /api/ads` | 647–676 | Órfãs — frontend persiste anúncios em `AppStorage` + Firestore. |
| `POST /api/prospecting/search` | 1126 | Obsoleta — substituída por `POST /api/ai/prospection`. |
| `GET /api/ai/agents` | 780 | Órfã — nunca chamada pelo frontend. |
| `DELETE /api/users/me` | 2011 | Não conectada ainda — falta acionar em `handleTerminateFullAccount` no frontend. |

---

## 4. Código Morto Detectado pelo Compilador (`tsc --noUnusedLocals --noUnusedParameters`)

### Frontend (`frontend/src/`) — 14 ocorrências
1. `frontend/src/App.tsx:42` — import não utilizado: `PerfilView`.
2. `frontend/src/components/HomeOperationsCenter.tsx:44` — prop recebida e não usada: `uploadProgress`.
3. `frontend/src/services/ai-conversational-service.ts:774` — parâmetro não usado: `history`.
4. `frontend/src/services/ai-conversational-service.ts:993, 1063, 1215` — parâmetro de callback não usado: `idx` (3 ocorrências).
5. `frontend/src/services/ai-conversational-service.ts:1423` — variável não usada: `targetName`.
6. `frontend/src/services/app-storage.ts:151` — constante morta `DEFAULT_CLIENTS_PERSONAL` (38 linhas).
7. `frontend/src/services/app-storage.ts:190` — constante morta `DEFAULT_CLIENTS_CORPORATE` (50 linhas).
8. `frontend/src/services/app-storage.ts:241` — constante morta `DEFAULT_ADS` (38 linhas).
9. `frontend/src/views/ConfiguracoesView.tsx:24` — prop não usada: `onSwitchContext`.
10. `frontend/src/views/ConfiguracoesView.tsx:189` — função morta `compressImage` (substituída por `sanitizeAndCompressImage`).
11. `frontend/src/views/MinhaEquipeView.tsx:68` — constante morta `SLICE_PALETTE`.
12. `frontend/src/views/PerfilView.tsx:323` — variável morta `bgColor` (dentro de arquivo já morto).

### Backend (`backend/src/`) — 1 ocorrência
1. `backend/src/server.ts:1802` — variável declarada e não utilizada: `minDesired`.

---

## 5. Código, Regras de Negócio e Chamadas Duplicadas / Triplicadas

1. **Verificação da Conta Mestre (`escorpsystems@gmail.com` / `isMasterOwner`):**
   - **Backend:** lógica `const masterEmail = String(process.env.OWNER_MASTER_EMAIL || 'escorpsystems@gmail.com')...` e `const isMasterOwner = ...` replicada **4 vezes** em `backend/src/server.ts` (linhas 288, 798, 1952, 1984) + 1 vez em `auth-guard.ts:81`. Deve ser unificada em uma função utilitária `isMasterOwnerSession(user)` em `backend/src/security/auth-guard.ts`.
   - **Frontend:** string literal `'escorpsystems@gmail.com'` espalhada em **7 pontos** (`app-storage.ts:929, 997`, `user-plan-service.ts:27`, `ConfiguracoesView.tsx:126, 138, 471`, `PerfilView.tsx:317`), mesmo já existindo `MASTER_OWNER_EMAIL` e `isMasterOwnerEmail()` em `user-plan-service.ts`.
2. **Cliente REST do Firestore e Resolução de `FIREBASE_PROJECT_ID` (Backend):**
   - `process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT` repetido **5 vezes** (`ai-quota-guard.ts:75`, `auth-guard.ts:59`, `billing-reminder-job.ts:15`, `pagbank-service.ts:71`, `server.ts:407`).
   - Construção manual de URL `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/...` + obtenção de `accessToken` repetida **11 vezes** entre `ai-quota-guard.ts`, `billing-reminder-job.ts` e `pagbank-service.ts`. Unificar em um único `backend/src/security/firestore-rest-client.ts` (com `AbortController` timeout centralizado).
3. **Helper `showToast` duplicado 7 vezes no Frontend:**
   - Implementado de forma idêntica em `App.tsx:632`, `AnunciosView.tsx:62`, `BibliotecaView.tsx:84`, `ConfiguracoesView.tsx:111`, `MetasObjetivosView.tsx:27`, `PerfilView.tsx:39` e `ProspeccaoView.tsx:176`. Deve ser unificado em um hook/contexto `useToast`.
4. **Sincronização paralela redundante no Firestore (`syncWorkspaceSummaryToFirestore` vs `CloudSyncService`):**
   - `frontend/src/services/firebase-client.ts:197` (`syncWorkspaceSummaryToFirestore`, chamada em `App.tsx:836` e `OnboardingScreen.tsx:260`) grava em `users/{uid}/workspaces/personal` ou `corporate`, enquanto `CloudSyncService` grava o estado completo em `users/{uid}/workspaces/individual` ou `empresa`, criando documentos duplicados para os mesmos ambientes. Deve ser consolidado apenas em `CloudSyncService`.
5. **Formatação de moeda BRL duplicada 4 vezes:**
   - `toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })` repetido em `App.tsx:62`, `PixPaymentModal.tsx:92`, `FinanceiroView.tsx:163` e `MinhaEquipeView.tsx:13`. Unificar em `frontend/src/utils/formatters.ts`.
6. **Compressão de imagem duplicada:**
   - `compressImage` em `ConfiguracoesView.tsx:189` (morta) e `PerfilView.tsx:60` (morta) duplicam `sanitizeAndCompressImage` de `frontend/src/security/file-security.ts:105`.
7. **Leitura de `VITE_API_BASE_URL` duplicada:**
   - `App.tsx:1274` lê `import.meta.env.VITE_API_BASE_URL` manualmente mesmo já importando `getApiBaseUrl()` na linha 22.
8. **Chamadas de prospecção duplicadas:**
   - `/api/prospecting/generate-phrases` chamada em dois blocos distintos de `ai-conversational-service.ts` (linha 1318 com auth + `getApiBaseUrl()` e linha 1428 relativa sem auth).
   - `/api/ai/prospection` chamada diretamente em `ProspeccaoView.tsx:257` e novamente em `places-prospecting-service.ts:182`.
   - Coordenadas/estados brasileiros duplicados entre `InteractiveFlatWorldMap.tsx:74` (`BRAZIL_STATES`) e `places-prospecting-service.ts:34` (`STATE_CENTERS`).

---

## 6. Checklist de Remoção Segura (Sem Quebrar o Sistema)

1. **Remover arquivos mortos:**
   - `frontend/src/views/PerfilView.tsx` (+ import na linha 42 de `frontend/src/App.tsx`).
   - `backend/src/ai/schemas/invoice-extraction.schema.ts`.
   - `backend/src/modules/documents/document-service.ts`.
   - `backend/src/modules/documents/storage-service.ts`.
   - `public/assets/` na raiz (mantendo `frontend/public/assets/`).
   - `scratch/test-e2e.mjs` e os 6 PDFs antigos da raiz; executar `git rm --cached frontend/test-screenshots/*.png` para parar de versionar screenshots locais.
2. **Remover dependências mortas em `backend/package.json`:**
   - `@google-cloud/vertexai`, `zod` e `@google-cloud/storage` (após remover `storage-service.ts`).
3. **Remover blocos/funções mortas:**
   - `DEFAULT_CLIENTS_PERSONAL`, `DEFAULT_CLIENTS_CORPORATE`, `DEFAULT_ADS` em `frontend/src/services/app-storage.ts` (~126 linhas).
   - `compressImage` em `frontend/src/views/ConfiguracoesView.tsx:189`.
   - `SLICE_PALETTE` em `frontend/src/views/MinhaEquipeView.tsx:68`.
   - `minDesired` em `backend/src/server.ts:1802`.
   - `syncWorkspaceSummaryToFirestore` (substituído integralmente por `CloudSyncService`).
