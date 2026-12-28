# Regra Permanente de Versionamento — OpenSketch

A versão exibida no canto inferior esquerdo da plataforma é definida em `frontend/src/config/version.ts` (`APP_VERSION`, exibida via `frontend/src/components/Sidebar.tsx`).

## Quando ATUALIZAR a versão (`APP_VERSION`)
Atualize obrigatoriamente o número de versão (ex.: `v1.1` → `v1.2`, ou `v2.0` para marcos maiores) sempre que a entrega incluir:
1. **Adição de nova ferramenta ou módulo** (ex.: novo item de navegação, novo gerador ou fluxo funcional completo);
2. **Correção de bugs críticos ou melhorias de segurança** (ex.: blindagem de rotas, proteção de dados/sessão, autenticação, regras de acesso);
3. **Melhorias de contexto, roteamento ou memória da IA** da plataforma (Alya e demais especialistas: Vendas, Marketing, Anúncios, Finanças, Estratégia e Prospecção).

## Quando MANTER a versão atual (NÃO atualizar)
Mantenha `APP_VERSION` inalterada quando a alteração for apenas:
- Auditorias somente-leitura ou relatórios;
- Pequenos ajustes cosméticos, textos ou micro-correções de layout;
- Alterações restritas à landing page / launch page.
