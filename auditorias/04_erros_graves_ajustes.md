# Auditoria Técnica — Etapa 4 de 5: Erros Graves, Bugs Ocultos e Estabilidade em Produção

**Projeto:** `opensketch` (ESCORP I.D.S.)  
**Data:** 2026-12-03  
**Escopo:** Varredura estática e simulação ponta a ponta dos fluxos críticos (`frontend/src/`, `backend/src/`, `backend/Dockerfile`) buscando erros silenciosos, vazamentos de memória, dessincronização de estado React, falhas de tipagem e bugs bloqueantes em produção.

---

## 1. Erros Críticos (Showstoppers em Produção)

### Crítico 1 — Sub-agentes Lana, Chloe, Lois, Mike e Lex somem em produção no Docker/Render (`backend/Dockerfile:30` + `agency-router.ts:95-120`)
- **Evidência:**
  - `backend/src/ai/agency-router.ts:107-120` carrega os prompts dos sub-agentes lendo arquivos `.md` de `src/ai/agency-agents/{sales,marketing,paid-media,finance,strategy}`.
  - `tsc` compila apenas `.ts` para `dist/` e **não** copia arquivos `.md`.
  - `backend/Dockerfile:30` copia no estágio `runner` somente `COPY --from=builder /app/dist ./dist`, **sem copiar `src/ai/agency-agents/`**.
- **Impacto:** Em produção no Render, `loadAgencyAgents()` retorna `[]` (0 agentes carregados). Nenhum dos 5 sub-agentes especializados é roteado em `/api/ai/chat`.
- **Ajuste exato:** Adicionar `COPY --from=builder /app/src/ai/agency-agents ./dist/ai/agency-agents` em `backend/Dockerfile` (e no script `build` local se rodar `node dist/index.js`).

### Crítico 2 — Remontagem destrutiva da tela ativa ao alternar de aba (`App.tsx:1399` + `cloud-sync-service.ts:242-255`)
- **Evidência:**
  - `CloudSyncService.startRealtimeSync` dispara `pullAllWorkspaces(uid)` em todo evento `window.focus` e `document.visibilitychange`.
  - `pullWorkspaceFromCloud` dispara `opensketch:cloud-synced` **sempre que o documento existe no Firestore**, sem comparar `updatedAtMs` ou `updatedByDevice`.
  - `App.tsx:1399` usa `<React.Fragment key={cloudSyncVersion}>{renderActiveModuleView()}</React.Fragment>`.
- **Impacto:** Toda vez que o usuário troca de aba do navegador (ex.: copiar um CNPJ, abrir o app do banco ou consultar um e-mail) e volta para o opensketch, o componente da tela inteira é desmontado e remontado — **apagando instantaneamente o histórico efêmero do chat da Home, formulários de clientes/anúncios em preenchimento e campos do modal**.
- **Ajuste exato:**
  1. Em `cloud-sync-service.ts`, armazenar `lastSyncedMs` por `env` e só disparar `opensketch:cloud-synced` se `data.updatedAtMs > lastSyncedMs && data.updatedByDevice !== DEVICE_ID`.
  2. Remover `key={cloudSyncVersion}` de `App.tsx:1399` e deixar cada view reagir ao evento `opensketch:cloud-synced` apenas quando não houver edição ativa (`!isEditing`).

### Crítico 3 — Quebra do Checkout Anônimo após hibernação do Render (double-hash em `activationToken`)
- **Evidência:**
  - Em `backend/src/security/pagbank-service.ts`, `createPaidActivation` salva apenas `activationTokenHash` (`sha256(token)`) no Firestore.
  - Em `PixPaymentModal.tsx:66`, o polling consulta `GET /api/payments/activation-status?ref=<referenceId>`. Se o servidor no Render hibernou e leu do Firestore, `parseFirestoreActivationDoc` preenche `record.activationToken = tokenHash`.
  - O frontend redireciona para `/cadastro?activation=<tokenHash>` e chama `POST /api/payments/complete-activation` com `{ token: tokenHash }`. `completePaidActivation` aplica `hashTokenSha256(tokenHash)` **pela segunda vez**, falhando a busca no Firestore com `400 INVALID_OR_USED_ACTIVATION`.
- **Impacto:** Cliente paga PIX anônimo na Landing Page e fica impedido de ativar a conta após qualquer restart/cold start do Render.
- **Ajuste exato:** Em `getPaidActivation` / `completePaidActivation`, aceitar lookup por `referenceId` (`ref`) diretamente no `POST /api/payments/complete-activation` quando `ref` for fornecido, ou detectar se o `token` recebido já corresponde a um hash SHA-256 de 64 hex chars existente no documento `paid_activations/{id}`.

### Crítico 4 — Digitalização de Notas/Cadernos no Home é 100% simulada (`App.tsx:789-809`)
- **Evidência:** `handleFileReceived(file)` em `frontend/src/App.tsx:789-809` não envia o arquivo para `/api/clients/extract-document` nem para o Gemini; apenas espera 850ms e abre `SplitViewScreen` com `MOCK_INVOICE_DATA` estático, exibindo o toast `"Nota fiscal extraída via Google Gemini 1.5. Abrindo Split-View..."`. Além disso, `handleConfirmSale` (linhas 821–830) salva sempre `fileSizeBytes: 284100` e `mimeType: 'image/png'` fixos sem o conteúdo real.
- **Ajuste exato:** Integrar `handleFileReceived` com `POST ${getApiBaseUrl()}/api/clients/extract-document` (usando `file.size` e `file.type` reais), exibindo erro claro caso a extração falhe em vez de injetar dados fictícios silenciosamente.

### Crítico 5 — Ausência de `ErrorBoundary` global no React (`frontend/src/`)
- **Evidência:** Nenhuma classe com `componentDidCatch` ou `getDerivedStateFromError` existe em `frontend/src/`.
- **Impacto:** Qualquer exceção de renderização (ex.: dado corrompido vindo do Firestore ou `localStorage`) derruba toda a aplicação para uma tela vazia sem opção de recarregar.
- **Ajuste exato:** Criar `frontend/src/components/ErrorBoundary.tsx` envolvendo `<App />` em `main.tsx` (e opcionalmente cada view principal) com fallback amigável e botão "Recarregar Aplicação".

---

## 2. Bugs Ocultos nos Fluxos Críticos do Usuário

### 2.1 Fluxo de Cadastro e Login (`RegisterScreen.tsx`, `AuthScreen.tsx`, `firebase-client.ts`)
1. **Cadastro por e-mail/senha sem envio de verificação (`sendEmailVerification` ausente):**
   - `registerWithEmailFirebase` (`firebase-client.ts:158-179`) cria a conta no Firebase Auth, mas **nunca chama `sendEmailVerification(cred.user)`**.
   - **Impacto:** Contas criadas com e-mail/senha permanecem com `email_verified: false` indefinidamente. Como `firestore.rules` e o backend exigem `email_verified == true` para reivindicar `pending_subscriptions/{email}`, esses usuários nunca conseguem ativar assinaturas pré-pagas automaticamente.
2. **Inconsistência de nome do sub-agente de Marketing (`Clowe` vs `Chloe`):**
   - `backend/src/ai/agency-router.ts:24` define `displayName: 'Clowe'` e `badge: 'Clowe • Marketing'`, enquanto o regex (linha 292) aceita `clowe|chloe`. Padronizar para `Chloe` e `Chloe • Marketing` para evitar divergência na UI/respostas.

### 2.2 Fluxo de Checkout (`UpgradeCheckoutModal.tsx`, `PixPaymentModal.tsx`)
1. **`PixPaymentModal` para usuário logado (`isAnonymous=false`) não faz polling de fallback:**
   - `PixPaymentModal.tsx:61` retorna imediatamente quando `!isAnonymous`. Se a conexão Firestore `onSnapshot` oscilar em rede móvel, o modal fica parado em `"Aguardando pagamento via PIX..."` até o usuário clicar manualmente em atualizar.
2. **Duplicidade de chamada `POST /api/users/me/init` no login:**
   - Tanto `subscribeFirebaseAuthState` (`App.tsx:395`) quanto o `useEffect` de plano (`App.tsx:410` -> `initDefaultFreeUserPlan`) disparam `POST /api/users/me/init` quase simultaneamente a cada login, duplicando requisições ao backend/Firestore.

---

## 3. Erros Silenciosos, Vazamentos de Memória e Fragilidade de Tipagem

### 3.1 Blocos `try/catch` Vazios (Erros Engolidos Silenciosamente)
- **Total encontrado:** **68 blocos `catch` vazios** (`55` em `frontend/src/` e `13` em `backend/src/`).
- **Pontos críticos no Backend (`13`):**
  - `backend/src/security/ai-quota-guard.ts:140, 181, 249` — falhas ao ler/gravar cota mensal no Firestore são engolidas sem log.
  - `backend/src/security/pagbank-service.ts:166, 572, 669, 711, 734` — falhas ao persistir/deletar `users/{uid}` ou `paid_activations` no Firestore passam totalmente despercebidas nos logs do Render!
  - `backend/src/server.ts:244, 436, 1176, 2052, 2088`.
- **Pontos críticos no Frontend (`55`):**
  - Concentrados em `app-storage.ts`, `ai-conversational-service.ts`, `App.tsx`, `PixPaymentModal.tsx:74` e `RegisterScreen.tsx:148`. Recomenda-se logar em `console.warn` (com `SecretsVault`/redação no backend) ao menos falhas de persistência e pagamento.

### 3.2 Vazamentos de Memória e Recursos Não Liberados
1. **`URL.createObjectURL(file)` sem `URL.revokeObjectURL` (`frontend/src/App.tsx:800`):**
   - Cada imagem enviada ao Split-View aloca um Blob URL na memória do navegador que nunca é revogado ao fechar/confirmar o `SplitViewScreen`.
2. **`setInterval` sem `unref()` / cleanup no Backend (`backend/src/security/billing-reminder-job.ts:148`):**
   - Mantém o handle do timer aberto sem `timer.unref()` e sem função de encerramento no `SIGTERM` do container Docker.
3. **12 chamadas bloqueantes `window.alert()` no Frontend:**
   - Presentes em `App.tsx:251, 255`, `AnunciosView.tsx:102, 115, 156`, `BibliotecaView.tsx:245`, `ClientesView.tsx:214`, `ConfiguracoesView.tsx:261, 276`, `PerfilView.tsx:115, 132` e `ProspeccaoView.tsx:453`. Travam a thread JS do navegador e quebram a experiência em PWA/mobile — substituir por toast/modal não-bloqueante.

### 3.3 Uso Excessivo de `any` no TypeScript
- **Total:** **138 ocorrências** (`90` no backend + `48` no frontend).
- **Maiores ofensores:**
  - `backend/src/server.ts`: **70 ocorrências** (principalmente `(req.body as any)` e `(req as any).userSession`).
  - `frontend/src/services/app-storage.ts`: **10 ocorrências**.
  - `frontend/src/services/cloud-sync-service.ts`: **9 ocorrências**.
  - `backend/src/security/ai-quota-guard.ts`: **9 ocorrências**.
- **Ajuste recomendado:** Declarar module augmentation do Fastify (`declare module 'fastify' { interface FastifyRequest { userSession?: AuthenticatedUserSession; rawBody?: Buffer; } }`) e tipar payloads das rotas com interfaces explícitas ou schemas de validação.

---

## 4. Plano Prioritário de Correções (Ordem de Execução)

1. **P0 (Produção):** Corrigir `backend/Dockerfile` para copiar `src/ai/agency-agents` -> `dist/ai/agency-agents` (restaura Lana, Chloe, Lois, Mike e Lex no Render) e corrigir `Clowe` -> `Chloe` em `agency-router.ts`.
2. **P0 (Produção):** Corrigir `cloud-sync-service.ts` + `App.tsx:1399` para eliminar remontagem destrutiva ao trocar de aba (`updatedAtMs` guard + remover `key={cloudSyncVersion}`).
3. **P0 (Pagamentos):** Corrigir double-hash de `activationToken` em `pagbank-service.ts` + `server.ts` para garantir ativação anônima mesmo após restart do Render.
4. **P1 (Estabilidade):** Adicionar `ErrorBoundary` global no frontend, chamar `sendEmailVerification` em `registerWithEmailFirebase`, revogar `URL.revokeObjectURL` em `App.tsx` e integrar `handleFileReceived` com `/api/clients/extract-document`.
5. **P2 (Observabilidade e Tipagem):** Adicionar logs estruturados (sem segredos) nos `catch` críticos de `pagbank-service.ts` e `ai-quota-guard.ts`, substituir `window.alert()` por toasts e tipar `FastifyRequest` em `backend/src/server.ts`.


---

## 5. Status das Correções Aplicadas (2026-12-03)

| Item | Severidade | Status | Evidência / Arquivos Atualizados |
|---|---|---|---|
| 1. Sub-agentes no Docker/Build e Padronização `Chloe` | Crítico | **CORRIGIDO** | [`backend/Dockerfile`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/backend/Dockerfile#L30-L31) e [`backend/package.json`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/backend/package.json#L8) agora copiam `src/ai/agency-agents` para `dist/ai/agency-agents` (74 arquivos `.md` confirmados no `dist/`); [`agency-router.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/backend/src/ai/agency-router.ts#L24) atualizado para `Chloe` (`Chloe • Marketing`). |
| 2. Eliminação da Remontagem Destrutiva ao Trocar de Aba | Crítico | **CORRIGIDO** | [`cloud-sync-service.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/services/cloud-sync-service.ts#L84-L340) controla `lastSyncedAtMs` por workspace e ignora pulls/snapshots sem alteração real (`remoteMs <= lastMs`); [`App.tsx`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/App.tsx#L1506-L1511) removeu `<React.Fragment key={cloudSyncVersion}>`. |
| 3. Correção do Double-Hash no Checkout Anônimo | Crítico | **CORRIGIDO** | [`pagbank-service.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/backend/src/security/pagbank-service.ts#L10-L715) rastreia `tokenDocId` e detecta hashes SHA-256 de 64 caracteres em `getPaidActivation` / `completePaidActivation`, evitando re-hash duplo após hibernação do Render. |
| 4. Digitalização Real na Home e Limpeza de Memória (`URL.revokeObjectURL`) | Crítico | **CORRIGIDO** | [`App.tsx`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/App.tsx#L789-L950) substituiu `MOCK_INVOICE_DATA` em `handleFileReceived` pela chamada real a `POST /api/clients/extract-document`, usa tamanho/mime reais em `handleConfirmSale` e revoga `activeObjectUrlRef` via `URL.revokeObjectURL` ao fechar/cancelar/desmontar. |
| 5. `ErrorBoundary` Global e `sendEmailVerification()` | Crítico / Alto | **CORRIGIDO** | Criado [`ErrorBoundary.tsx`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/components/ErrorBoundary.tsx) envolvendo `<App />` em [`main.tsx`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/main.tsx); [`firebase-client.ts`](file:///C:/Users/Hector%20Julian/.gemini/antigravity/scratch/opensketch/frontend/src/services/firebase-client.ts#L170-L176) dispara `sendEmailVerification(cred.user)` no cadastro por e-mail/senha. |

### Validação de Build Pós-Correções
- **Backend (`npm.cmd run build` em `backend/`):** concluído com código de saída `0` (`74` arquivos `.md` copiados em `dist/ai/agency-agents`).
- **Frontend (`npm.cmd run build` em `frontend/`):** concluído com código de saída `0`.
