# ROLETA BOT — implementação isolada

Data da preparação: 29/12/2026. O responsável confirmou a instalação no Supabase Cloud com `ROLETA_BOT_INSTALLED`, 3 categorias, 15 corretores e histórico vazio. O vínculo Auth também foi confirmado. Não executar novamente o instalador ou a migração. Os scripts abaixo permanecem como documentação e para ambientes novos; a publicação desta branch é exclusivamente de Preview, sem merge ou alteração da versão de Production.

## Instalação definitiva — um único arquivo

Executar somente **`supabase/install/roleta_bot_install.sql`**, inteiro e uma única vez, no SQL Editor do projeto **`dtdepfpkyiqtnsjztjit`**, usando o papel **postgres** autorizado. Não executar também a migração original nem concatenar scripts de diagnóstico/reversão.

O instalador verifica os pré-requisitos antes de criar objetos, inclui o corpo exato da migração aprovada e confere as permissões efetivas antes do COMMIT. A única transação cria as três tabelas e os dois RPCs; falha de vínculo, coluna/tipo, permissão, configuração API explicitamente incompatível ou colisão interrompe a instalação. Não atualiza cadastro/login/Auth, dados de outros módulos, variáveis ou configuração da Data API.

Resultado esperado: `status = ROLETA_BOT_INSTALLED`, `categories = 3`, `brokers = 15`, `history_rows = 0`. Se aparecer erro `ROLETA_INSTALL_*`, parar e informar a mensagem; não remover verificações nem tentar sobrescrever objetos existentes. Reexecutar após instalação é recusado, preservando dados/histórico.

Nenhum impedimento de código foi encontrado. O acesso deste agente ao SQL Cloud continua indisponível, mas não é necessário para que o responsável execute o instalador no próprio SQL Editor: as verificações obrigatórias agora fazem parte desse mesmo arquivo. O vínculo confirmado e o UUID/email conhecidos são conferidos novamente ali. Configuração Data API externa ao catálogo pode gerar somente aviso informativo; ela não é modificada. Os wrappers ficam em `public` e a autorização permanece verificada no banco.

Validação desta entrega: **9 testes específicos do instalador aprovados** em PostgreSQL 18.7 descartável, sem repetir funcionalidades/auditorias já aprovadas. Cobrem sucesso preservando HUB/Auth, vínculo e capitalização incorretos, conta inativa/banida, duplicidade, coluna ausente, privilégio insuficiente, colisões/reinstalação e vazamento de grants por um event trigger simulado. Este último causa rollback de toda a instalação. O teste também garante que o corpo da migração incorporado continua idêntico ao original. A coluna Auth `email` aceita tanto text quanto varchar, sem exigir mudança no catálogo existente.

Reprodução focada: `ROLETA_PG_BIN=/caminho/bin python3 tests/roleta-bot-install-postgres.py`. Não houve novo build, alteração do código do aplicativo ou repetição da suíte funcional. O histórico de migrations da CLI não é alterado automaticamente: esta é uma instalação manual pelo SQL Editor, sem executar outras migrações.

O script de suspensão já testado permanece em `supabase/rollback/roleta_bot_disable.sql`; não faz parte da instalação e não deve ser executado junto. Nenhuma alteração Cloud foi executada por este agente.

## Base e integração

- Repositório: `sergiotezzei-del/hub-sm-limpeza`.
- Base consultada no GitHub: `main` em `4e267f4d671016bc69780a2d4cd6c701212cad05`, incluindo o PR #217.
- Branch local: `feat/roleta-bot-20261229`; worktree `hub-roleta-bot`.
- O HUB continua sendo o mesmo React 19 + TypeScript + Vite 6. O backend atual usa PostgREST/RPCs no Supabase Cloud original, schema `public`, além das APIs Vercel existentes.
- Card `ROLETA BOT` nas grades existentes do menu, sob o rótulo visual `Gestões operacionais`. Usa `ModuleCard`, ícone e dimensões existentes. A tela reaproveita `SantaMariaBrand` sem alterar os arquivos do logotipo.
- Módulo carregado sob demanda; CSS restrito à tela. O botão flutuante global é dispensado somente nesta tela, que já oferece Voltar, para não cobrir Pausar em celulares.
- Uso exclusivo de Tezzei. O card e a tela conferem o perfil ativo `tezzei`; o banco confere a identidade autenticada separadamente. Não existe nova permissão no cadastro de usuários.
- Rascunhos de páginas legais e mudanças locais de outros worktrees não foram copiados.

## Funcionalidades

- Locação até R$ 10.000 **inclusive**: Rayssa → Dayse → Barbara → Patricia → Elih Padilha → Maria Clara → Bruna → Deividy → Rayssa.
- Vendas: Fernando → Fabio → Angela → Perez → Cacilda → Andreia → Fernando.
- +10K: exclusivamente Ramzy. A escolha de categoria é manual; não há cálculo de preço nem cadastro de imóvel/cliente. As instruções na tela explicitam a fronteira dos R$ 10.000.
- Confirmação registra o próximo ativo, sem sorteio nem seleção de outro destinatário. Cada categoria tem cursor e versão próprios.
- Pausa não remove o corretor. Retomada mantém sua posição original e não compensa atendimentos passados. Pausar todos bloqueia a categoria; pausar Ramzy bloqueia +10K sem redirecionamento.
- Histórico de transferências, pausas e despausas com corretor, categoria, responsável e instante do servidor. Mais recentes primeiro, páginas de 50 operações, com carregamento de anteriores.
- Exibição em `America/Sao_Paulo`, inclusive segundos. O relógio do dispositivo não define o instante gravado.
- Atualização imediata após gravação; demais acessos consultam a cada 8 segundos enquanto a tela está visível, além de foco/retorno da conexão. Não depende de habilitar Realtime/publicações.
- Falha de rede ou resposta ambígua conserva a operação pendente em sessionStorage. `Verificar operação` reenvia o mesmo UUID, inclusive após recarregar a página. Outras operações ficam bloqueadas até a resolução. Conflito entre acessos atualiza a fila e exige nova confirmação explícita.

## Estrutura proposta no mesmo projeto Supabase

Migração instalada no Cloud pelo responsável: `supabase/migrations/20261229134224_roleta_bot.sql` (por meio do instalador). Não reaplicar.

Todas as tabelas ficam no schema **não exposto** `roleta_bot_private`:

| Tabela | Finalidade |
| --- | --- |
| `categories` | Três categorias, posição do último atendimento e revisão por categoria. |
| `brokers` | Quinze corretores com categoria, posição fixa e indicador de pausa. |
| `events` | Auditoria com UUID único da operação, corretor e ator em snapshot, revisão e horário do servidor. |

São adicionados somente dois RPCs em `public`: `roleta_bot_dashboard(p_before)` e `roleta_bot_apply(p_category, p_expected_revision, p_operation_id, p_action, p_broker_id)`. Nenhum recebe usuário, senha ou token próprio.

A migração cria estruturas e insere somente as três categorias e os quinze corretores. Não altera migrations anteriores, tabelas de outros módulos, permissões de usuários existentes ou dados de clientes. Não expor `roleta_bot_private` na Data API.

## Autenticação e autorização

O login de Tezzei já passa por `signInAdminSupabaseAuth`, utilizando as configurações existentes `VITE_ADMIN_AUTH_EMAIL` / `VITE_ADMIN_USER_ID` e `supabase.auth.signInWithPassword`. Esse fluxo do HUB continua intacto. Roleta Bot não recebe novamente a senha, não chama `login_managed_user`, não emite tokens e não cria/encerra sessões próprias. A tabela `sessions` e as funções de abertura/encerramento foram retiradas **da migração ainda não aplicada**, sem apagar registros de banco algum.

O serviço do módulo usa `authenticatedSupabaseFetch`, que reutiliza/renova a sessão Supabase Auth existente e recusa chamadas sem sessão. Não usa o transporte que permite repetir uma requisição como `anon`. Sair do HUB continua usando seu logout original.

### Identificação exclusiva e limitação conhecida

Um papel genérico `admin` / `painel-admin` não prova que a pessoa é Tezzei. As configurações `VITE_ADMIN_*` verificam o vínculo no navegador, mas não constituem autorização no banco. A documentação antiga do HUB comprova somente o papel genérico. O responsável agora confirmou no Cloud o vínculo exclusivo `managed_user_id = "tezzei"` da conta `admin@hubsm.local`, UUID `60e24e89-0a8c-42a6-8987-a7c15cb2b938`, e o perfil gerenciado `tezzei` ativo. Na etapa anterior, as duas variáveis administrativas de Production foram lidas pela CLI e comparadas também ao JavaScript publicado: UUID e email coincidem. Nesta etapa, tanto a consulta de projeto quanto o SQL somente leitura foram recusados pelo conector Supabase por falta de permissão. A confirmação do vínculo tem, portanto, a origem expressa no relato do responsável; o catálogo Cloud ainda não foi inspecionado por esta auditoria.

Cada chamada exige:

1. `auth.uid()` do JWT verificado pelo Supabase/PostgREST, com uma conta real, não anônima, não excluída e não banida.
2. Na própria linha dessa conta em `auth.users`, o metadado administrado pelo servidor `raw_app_meta_data.managed_user_id = "tezzei"`. Metadados editáveis do usuário, IDs no corpo e permissões locais não são usados. O vínculo é consultado no banco, não apenas em claims antigos do JWT.
3. Exatamente uma conta Auth não excluída com esse vínculo. Duplicidade ou ausência bloqueia o módulo; ninguém é vinculado automaticamente.
4. O perfil `public.managed_users.id = 'tezzei'` continua ativo.
5. O `session_id` do JWT pertence à mesma conta em `auth.sessions`, e o eventual `not_after` não passou. Uma sessão removida pelo logout não pode continuar lendo, gravando ou repetindo operações. A validação criptográfica e a expiração do JWT continuam a cargo do Supabase/PostgREST; não há outro validador de credenciais.

**Situação do vínculo:** UUID/email oficiais e o ID exato `tezzei` coincidem com os dados Cloud confirmados pelo responsável; não é necessário novo ajuste de autenticação. Os testes agora também usam esse UUID em fixtures locais e rejeitam `Tezzei`, `TEZZEI` e espaços no vínculo, além de um cadastro gerenciado com capitalização diferente. A conferência técnica final no Cloud deve comprovar exatamente um vínculo ativo e os campos/catálogos utilizados. Nunca substituir essa autorização por `role=admin`, nome de exibição ou ID enviado pelo navegador.

### Permissões e dados

- `PUBLIC` e `anon` não têm `EXECUTE` nas operações. `authenticated` pode chamar somente os dois wrappers públicos e suas respectivas entradas privadas, que sempre verificam a identidade.
- RLS habilitado nas **três** tabelas privadas, sem acesso direto de `anon` ou `authenticated`. Helpers, sequências e tabelas continuam fechados. Não expor `roleta_bot_private` na Data API.
- Wrappers públicos `SECURITY INVOKER`; as entradas privilegiadas estão no schema privado, com `search_path` vazio e referências qualificadas. Seus privilégios permitem apenas o contrato do módulo.
- Histórico não pode ser alterado/excluído pelas APIs; trigger também impede UPDATE/DELETE acidental. Nomes são snapshots e não somem quando o usuário é renomeado/excluído.
- `sessionStorage` mantém apenas a intenção de uma operação pendente/UUID para reenvio seguro. Não contém senha nem sessão Roleta e não é fonte oficial de filas, pausas ou histórico. Recarregar consulta novamente o banco. O armazenamento da sessão geral do HUB/Supabase permanece inalterado.
- Não há API Vercel de login, HMAC, rate limiter, contador ou credencial adicional de servidor.

Mudança isolada no código `managed_users.access_code_hash` não cria uma nova regra de expiração do Roleta. O ciclo de vida é o da sessão Auth do HUB, incluindo renovação e logout. A sincronização/invalidação entre o código gerenciado e a senha Supabase é responsabilidade existente do HUB e não foi modificada. A exposição do login público geral do HUB a tentativas excessivas permanece um risco separado, fora deste escopo.

## Concorrência

Cada confirmação/pausa/despausa bloqueia a mesma linha de categoria (`FOR UPDATE`). O servidor compara a revisão exibida ao operador com a revisão atual **depois** de obter o lock. Apenas um de dois acessos tentando confirmar a mesma revisão pode gravar; o segundo recebe `ROLETA_STALE_REVISION`.

O UUID único da operação torna reenvios idempotentes: o evento já gravado é reconhecido antes de conferir a revisão antiga. O reenvio deve corresponder ao mesmo ator, categoria, ação e corretor. Histórico, cursor e revisão são escritos na mesma transação; erro desfaz todos. Categorias independentes não compartilham cursor.

## Validação e reprodução

As dependências do aplicativo/lockfile não foram alteradas. Ferramentas auxiliares de teste ficam somente em `.tmp/` ignorado.

- Suíte Node completa: **113 testes aprovados**, sem falhas ou testes ignorados. Inclui oito testes do serviço simplificado e regressão que garante a ausência de um novo passo de autenticação no login do HUB/Marketing. Casos exclusivos da antiga sessão Roleta foram substituídos pelos testes da sessão Auth reutilizada.
- TypeScript: `node node_modules/typescript/bin/tsc --noEmit`.
- Build: `node node_modules/vite/bin/vite.js build --configLoader native`, usando as três variáveis cloud e publishable key existente obtida em memória, sem criar `.env`. Para o teste de navegador, `VITE_ADMIN_USER_ID=11111111-1111-4111-8111-111111111111` e `VITE_ADMIN_AUTH_EMAIL=fixture-admin@invalid.test` são fixtures públicas somente no build local; não são configurações reais nem foram cadastradas na Vercel.
- PostgreSQL: `ROLETA_PG_BIN=/caminho/bin python3 tests/roleta-bot-postgres.py`. **39 testes** no PostgreSQL 18.7 temporário, somente socket Unix privado, sem TCP e sem Docker. Carrega as migrations originais de usuários/login, sem modificá-las; as tabelas Auth mínimas são fixtures para testar autorização, não um login alternativo. Inclui concorrência real com duas conexões do mesmo Tezzei, idempotência, sequências, pausas, horário do servidor, paginação, persistência, grants herdados/PUBLIC, logout, metadados falsificados, outro administrador, vínculo ausente/duplicado, conta inativa/excluída/banida e sessão incompatível. Cinco casos adicionais cobrem capitalização exata, preservação dos dados/definições/grants/RLS/triggers de HUB/Auth, suspensão repetível sem perda de dados e erro antes do COMMIT desfazendo a instalação inteira. O ensaio também simula grants padrão herdados por `anon`/`authenticated` e prova que o script de pré-requisitos não grava. Não substitui homologação no Supabase Cloud/PostgREST real.
- Navegador: `PLAYWRIGHT_BROWSERS_PATH=/caminho/browsers ROLETA_PLAYWRIGHT_PATH=/caminho/playwright/index.mjs node tests/roleta-bot-browser.mjs`, após o build com as fixtures acima. O runner serve somente `dist` em 127.0.0.1, bloqueia service workers e intercepta **todo** tráfego remoto. Auth existente e RPCs são simulados; nenhum login real ou requisição encaminhada ao Cloud. **17 verificações aprovadas**, incluindo recarga normal e operação ambígua após recarga, duas sessões de Tezzei, restrição a outros administradores, vínculo ausente, acessibilidade de teclado e responsividade em 360/390/768/1280 px.
- Capturas da interface em `.tmp/roleta-*.png`, fora de qualquer commit.
- Avisos de chunks grandes e diretivas `use client` de dependências são preexistentes. Nenhuma dependência do aplicativo/lockfile foi alterada.

## Pendências e caminho para Preview

1. Revisar o diff e a migração simplificada. Está pronta para auditoria local; não constitui aprovação para produção.
2. Usar o instalador único descrito acima: as verificações necessárias são executadas dentro da mesma transação da instalação. O diagnóstico separado abaixo permanece disponível como referência opcional; não é uma etapa adicional obrigatória.
3. Aprovar separadamente qualquer aplicação da migração no projeto atual. A migração é a criação inicial, não uma atualização destrutiva de uma instalação antiga. Se a versão anterior já tiver sido aplicada fora deste trabalho, parar e preparar uma migração de transição com backup, preservando eventos/filas; não apagar sessões/tabelas automaticamente nem tentar reaplicar o arquivo.
4. Conferir grants/RLS e schema privado não exposto; homologar Tezzei e uma conta sem autorização. Validar JWT expirado/logout através do Supabase real e dispositivos, além dos testes locais. Uma alteração de política de expiração do Auth pode levar o tempo de renovação previsto pelo serviço; não foi alterada aqui.
5. Preparar commit/PR e Preview somente com autorização futura. Excluir `.tmp`, `dist`, `node_modules`, `.env*` e rascunhos legais. Preservar Production/Development e Preview global.
6. Combinar antes se as transferências de homologação podem gerar registros reais. Preview usando o mesmo Supabase compartilha filas/histórico com a futura utilização; os testes deste trabalho usam somente fixtures descartáveis.

## Conferência final antes da instalação

Arquivo preparado e testado localmente: `supabase/diagnostics/roleta_bot_preflight.sql`. Contém somente SELECTs entre `BEGIN READ ONLY` e `ROLLBACK`, sem senha, tokens, IDs de sessão ou metadados completos na saída. Não foi executado com sucesso no Cloud; o conector respondeu `You do not have permission to perform this action`. A CLI Supabase não está disponível neste ambiente. É necessário acesso ao projeto `dtdepfpkyiqtnsjztjit` com consultas SQL de leitura autorizadas, sem enviar credenciais pelo chat.

Sondagens adicionais somente leitura, diretamente em `dtdepfpkyiqtnsjztjit.supabase.co`, sem login nem RPC: Auth health HTTP 200; raiz REST HTTP 401 (`Secret API key required`); `managed_users?select=id&limit=0` HTTP 401 / código `42501` (`permission denied for table managed_users`). Foram usados somente a publishable key existente e nenhum Authorization de usuário. Essas recusas são limitações da leitura anônima, não prova de indisponibilidade do REST nem falha do Roleta autenticado. Nenhuma chave privilegiada foi solicitada como alternativa. Não houve retorno de registros de usuários nem escrita Cloud.

A leitura deve confirmar:

1. O projeto selecionado é o existente `dtdepfpkyiqtnsjztjit`; anotar a versão PostgreSQL e o papel que realizará a instalação. O papel precisa criar schema/funções e ler as três relações existentes consultadas pelas funções privilegiadas.
2. `public.managed_users`: `id` e `name` text, `active` boolean. O ID tem collation determinística e os bytes exatos são `tezzei`; o perfil está ativo.
3. `auth.users`: `id` uuid, `raw_app_meta_data` jsonb, `deleted_at`/`banned_until` timestamptz e `is_anonymous` boolean. `auth.sessions`: `id`/`user_id` uuid e `not_after` timestamptz. Os 11 campos aparecem no relatório; todos os tipos devem coincidir.
4. Existem os papéis `anon`/`authenticated`, a linguagem `plpgsql`, `auth.uid()` e `auth.jwt()`. O Roleta simplificado não depende de pgcrypto nem altera `login_managed_user`.
5. O UUID administrativo confirmado corresponde a `admin@hubsm.local`, com vínculo exato `tezzei`, sem exclusão/banimento/anonimato e exatamente uma conta não excluída com esse vínculo. A contagem de sessões não expõe tokens: zero sessões só exige que Tezzei use seu login normal na homologação, não autoriza criar uma sessão própria.
6. Não existe schema `roleta_bot_private` nem função pública com prefixo `roleta_bot_`. Qualquer colisão exige parar e investigar; a migração é de instalação inicial e não sobrescreve objetos.
7. `public` está disponível na Data API e `roleta_bot_private` não está nos schemas expostos. O SQL consulta apenas o setting `pgrst.db_schemas`; se ele não aparecer, verificar os Exposed Schemas nas configurações da Data API. Não inferir a configuração do endpoint a partir de uma conexão SQL sem esse setting.
8. Revisar event triggers DDL do projeto que possam adicionar comportamento à instalação. Os testes locais comprovam o SQL e os defaults simulados, sem representar os hooks não inspecionados do Cloud. Após uma instalação autorizada, conferir novamente os grants efetivos.

A migração foi revisada sem alteração; SHA-256 `f9afde5184174b4a05a74c38c99a09803d8b890c74d82e52756531a55bab5de9`. Cria somente o schema privado, três tabelas, índices/trigger/helpers e os dois wrappers públicos. Não contém ALTER/UPDATE de tabelas HUB/Auth, mudança de usuários/roles, `CREATE OR REPLACE` de funções existentes, DROP ou instruções de outros módulos. As únicas inserções iniciais são três categorias e quinze corretores do próprio módulo. Os testes comparam dados e catálogos compartilhados antes/depois da aplicação local.

**Resultado atualizado:** validação local aprovada. O instalador único realiza automaticamente as verificações necessárias antes do DDL e dos grants finais. Não é necessário aguardar acesso do conector nem executar vários arquivos. Os itens do diagnóstico permanecem como referência técnica; qualquer incompatibilidade detectada pelo instalador interrompe a transação. Nenhum ajuste Cloud será tentado automaticamente como alternativa.

## Reversão operacional testada

Arquivo: `supabase/rollback/roleta_bot_disable.sql`. É uma suspensão de acesso após uma instalação aprovada, com preservação de dados; não é um desinstalador destrutivo.

1. Se houver erro antes do COMMIT da instalação, o PostgreSQL desfaz a transação inteira. O teste executa todas as instruções reais de DDL/seeds/grants e injeta uma falha imediatamente antes do COMMIT: nenhuma tabela/schema/RPC Roleta permanece, os objetos HUB/Auth continuam idênticos e uma nova instalação local funciona.
2. Se houver problema depois do COMMIT, executar o script de suspensão **somente mediante autorização** e com o proprietário dos objetos/papel autorizado. Ele revoga EXECUTE dos dois wrappers e das duas entradas privadas para `PUBLIC`, `anon`, `authenticated`, e revoga USAGE no schema privado. Atualiza o cache de schema do PostgREST via NOTIFY; nenhum dado é excluído ou alterado.
3. O script é transacional e repetível após instalação. Objetos ausentes fazem a transação abortar, em vez de tentar adaptar outra versão. Não executá-lo antes de existir a instalação.
4. Requisições admitidas antes da suspensão podem terminar. Aguardar as operações em andamento antes de exportar um backup final/avaliar o estado; a suspensão não cancela transações de outros módulos nem promete cancelar requisições já em execução.
5. Os testes usam duas execuções do script e comprovam que o Tezzei autenticado fica impedido de ler/gravar, tabelas/filas/pausas/histórico permanecem idênticos, o cadastro e metadados Auth não mudam e o login geral continua funcionando. A restauração dos grants é testada somente na fixture e requer decisão própria em um ambiente real; não há reativação automática.
6. Não remover o vínculo `managed_user_id`, não alterar senhas/sessões Auth e não restaurar RPCs antigas de login. Manter `categories`, `brokers`, `events` e seus backups. Desinstalação definitiva é outra ação que exige aprovação e revisão de dependências; não usar `DROP SCHEMA ... CASCADE` como correção.

Nenhuma migração foi aplicada no Supabase Cloud por esta auditoria. Não houve commit, push, merge, deploy, mudança de segredos/configuração remota ou alteração da autenticação dos outros módulos. Os scripts preparados foram executados somente em PostgreSQL descartável local.
