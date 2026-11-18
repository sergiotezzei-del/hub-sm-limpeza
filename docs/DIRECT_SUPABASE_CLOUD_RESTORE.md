# Restauração local do transporte cloud

Base: `origin/main` em `f44a6b6dfc3cd6409ef1a71e256245839c341ae1`.
Referência histórica dos contratos: pai de `d1f8a33c`, `5aff37a`.

Este worktree usa diretamente o projeto cloud original, schema `public`.
`cloud-supabase-config.mjs` valida a configuração pública compartilhada pelo
cliente e pelo bootstrap HTML inserido pelo Vite. O build exige
`VITE_DB_PUBLIC_KEY` (publishable ou anon do projeto original); `VITE_DB_URL`
tem fallback para o projeto original e `VITE_DB_SCHEMA`, se definida, deve ser
`public`. Nenhuma credencial administrativa deve entrar em variáveis `VITE_*`.

O login mantém a validação remota do usuário HUB. Admin e guardas usam os
vínculos Auth cloud preexistentes (`VITE_ADMIN_*` / `VITE_GUARD_*`). Outros
perfis mantêm os contratos de sessão de negócio, inclusive as RPCs Marketing.
Falhas de Auth de admin/guardas impedem completar o login online.

## Código local preservado

- `RECOVERY_MODE` é falso neste perfil. Os branches condicionais e os bridges
  de recuperação foram mantidos, com rejeição explícita de chamadas no cloud.
- `tools/recovery/gateway-proxy.mjs` conserva os proxies para uma configuração
  local explícita. O Vite cloud não importa esse módulo.
- Ferramentas, testes e documentação de recovery não fazem parte do fluxo cloud.
- A cópia de frontend recovery e os containers existentes não foram alterados.

Os testes de recovery simulam explicitamente `RECOVERY_MODE=true`; os testes
cloud simulam Auth e HTTP. Nenhum teste precisa alcançar Supabase, Vercel,
Tailscale ou um banco real. O build de preparação do preview utiliza a
publishable key real recuperada das fontes existentes, somente pelo ambiente
do processo; nenhum arquivo de ambiente é gerado ou incluído no commit.

O empacotamento cloud aplica dois adaptadores às versões fixadas das bibliotecas:
remove destinos locais padrão da propagação de tracing do SDK e usa a decisão
nativa de contexto seguro do navegador no fallback da câmera QR. O caminho
HTTPS da câmera e os destinos Supabase continuam preservados. Os arquivos em
`node_modules` não são editados; uma alteração incompatível nas bibliotecas faz
o build falhar para revisão, em vez de aplicar uma substituição genérica.

## Antes de qualquer preview autorizado

Confirmar chave pública, vínculos Auth, RPCs, políticas/buckets Storage,
Edge Functions e variáveis privadas dos handlers `api/`. Nenhum desses
recursos foi provisionado ou alterado por esta implementação.

Revisar sessões e filas offline persistidas na antiga origem recovery antes de
usar o cloud. Não copiar tokens locais nem reproduzir pendências locais de
forma automática. As correções SQL recentes permanecem no Git; sua aplicação
no cloud não foi presumida e nenhuma migration foi executada.

O cache do service worker foi versionado, mantendo as correções recentes do
badge. A reativação de `api/` também permite voltar a empacotar Calendar/e-mail;
suas credenciais e callbacks continuam sujeitos a verificação antes de publicar.
