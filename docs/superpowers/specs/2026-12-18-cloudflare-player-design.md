# FamiliaTV na Cloudflare — player com catálogo centralizado (desenho)

Aprovado por Luiz em 18/12/2026, com a opção "código da casa" para o acesso ao catálogo.

## Intenção
A FamiliaTV deixa de buscar conteúdo sozinha e vira só um reprodutor. O administrador (Luiz) cadastra listas M3U
e guias XMLTV, aprova canal por canal, e todos os aparelhos da casa veem o mesmo catálogo. O vídeo vai direto da
origem para o aparelho. O motivo: controle total do que a família assiste, sem depender de catálogos de terceiros,
com custo zero e manutenção simples.

## Objetivos
- Catálogo só com canais **aprovados** pelo administrador, vindos das listas que ele cadastrou.
- Importação no servidor (Worker), em lotes, com atualização manual e automática (Cron Trigger).
- Falha de importação nunca apaga nem esconde o catálogo publicado.
- Área administrativa protegida pelo Cloudflare Access; nenhum segredo no repositório nem no app.
- App da família com o visual atual, só canais ao vivo, controle remoto como prioridade, player com reconexão.
- Catálogo protegido por **código da casa**: cada aparelho digita uma vez; sem e-mail, sem cadastro.
- Tudo dentro do plano grátis da Cloudflare (Workers, D1, KV, Access).

## Não objetivos
- Filmes e séries de catálogos externos (Archive, Wikidata), legendas, TMDB, OpenSubtitles: saem.
- Sincronizar perfis entre aparelhos (fica preparado, não implementado).
- Testar os links pelo servidor (o limite de 50 requisições por execução impede; o player avisa quando não abre).
- Conversão, proxy ou retransmissão de vídeo.

## Anti-objetivos
- Canal aparecer para a família sem aprovação.
- Uma lista quebrada ou vazia derrubar o catálogo.
- Token, senha ou link privado de lista no repositório público ou no código do app.
- Contornar CORS, geobloqueio ou cabeçalhos exigidos pelas fontes.

## Restrições do plano grátis (pesquisadas em 18/12/2026)
- Workers: 100 mil requisições/dia, **10 ms de CPU por execução**, 50 requisições externas por execução,
  5 Cron Triggers por conta. Arquivos estáticos não contam.
- D1: 5 milhões de linhas lidas e 100 mil gravadas por dia (consultas falham ao passar), 500 MB por banco,
  50 consultas por execução, 100 parâmetros por consulta.
- KV: 100 mil leituras e 1.000 gravações por dia, 25 MiB por valor.
- Access: grátis até 50 usuários.
- Medido: interpretar a lista Free-TV (2.190 entradas, 0,6 MB) leva ~4,5 ms de CPU. Daí os lotes.

## Abordagens consideradas
1. **Tudo no Worker, em lotes (escolhida).** Uma plataforma só, grátis. Custa mais código (fila de importação).
2. Importador no GitHub Actions gravando no D1 pela API. Reaproveita o robô, mas são duas plataformas e dois
   tokens cruzados para manter.
3. Workers pago (US$ 5/mês): 30 s de CPU, sem lotes. Mais simples, mas foge do custo zero.

## Decisões
- **Um Worker com arquivos estáticos** serve o app (`public/`) e a API (`/api/*`) no mesmo endereço
  (recomendação atual da Cloudflare para projetos novos; o pedido original citava Pages). Publicação automática
  ligada ao GitHub (Workers Builds). O GitHub Pages e o robô do GitHub Actions saem.
- **D1 é a fonte da verdade**; **KV guarda o catálogo publicado** (uma chave `catalog`, outra `epg`). Publicar =
  montar o JSON dos canais aprovados e gravar numa operação. Família lê do KV (1 leitura por abertura do app).
- **Importação M3U em etapas** (`import_jobs`): baixar (guarda o texto em partes no KV) → interpretar ~300
  entradas por etapa (grava só o que mudou) → finalizar (marca ausentes, estatísticas, publica). Cada etapa é uma
  execução: o cron de 1 minuto avança a fila; com o painel aberto, o próprio painel avança a cada 2 s. Cada etapa
  conta tentativas antes de rodar; 3 tentativas mortas (ex.: estouro de CPU) = falha com mensagem clara.
- **Identidade do canal** dentro de uma lista: `tvg-id` ou nome normalizado + grupo + ocorrência. Assim, link que
  muda (token renovado) é atualização, e a aprovação continua valendo. Mesmo link repetido na lista = duplicado.
  Canais iguais em listas diferentes ficam marcados como "possível duplicado" para o administrador.
- **Segurança da atualização**: canais nunca são apagados por importação; os que sumiram da lista ficam marcados
  "fora da lista" e saem do catálogo publicado. Se a lista nova tiver menos da metade das entradas da anterior,
  nada é marcado como fora e a fonte mostra um aviso.
- **Curadoria**: canal novo = Pendente. Estados: pendente, aprovado, bloqueado, oculto. Filtros por nome,
  categoria (group-title), país e idioma (tvg-country/tvg-language), lista, situação e etiquetas auxiliares
  (Adulto?, TV paga?, só http). Ações em massa. Correções manuais (nome, logo, categoria, link) sobrevivem às
  importações. Etiquetas são sugestões; nada é bloqueado automaticamente.
- **Categorias**: vêm do group-title; o administrador renomeia, ordena, esconde e marca como Infantil.
  Perfil infantil vê só categorias infantis. Canal marcado Adulto só aparece em perfis "pode ver adulto".
- **Código da casa**: numérico de 6 a 8 dígitos (digitável pelo controle), definido no painel, guardado como
  HMAC com segredo do Worker. O aparelho recebe um token assinado (HMAC) e guarda no `localStorage`. Trocar o
  código invalida todos os aparelhos. 10 erros em 15 min bloqueiam o IP por 15 min.
- **Administrador**: o Access protege `/admin` e `/api/admin`; o Worker também confere o JWT do Access
  (assinatura, audiência, validade) e o e-mail na tabela `admins` (semente: segredo `ADMIN_EMAILS`). Sem a
  configuração, a área admin fica fechada. Requisições que mudam dados exigem cabeçalho próprio (contra CSRF).
- **URLs cadastradas**: só http(s), sem endereços locais/privados, com prazo e limite de tamanho.
  Os registros não guardam tokens: links aparecem mascarados (`?…`) nos logs.
- **EPG opcional**: fontes XMLTV no painel; importação em lotes (por intervalo de bytes quando o servidor
  permite, senão em partes no KV); só guarda programas de canais aprovados (por tvg-id ou nome), numa janela de
  -3 h a +30 h, uma linha por canal. Sem guia cadastrado, o app esconde a aba Guia. `.gz` é tentado; se estourar o
  limite de CPU, a fonte falha com a orientação de usar o link `.xml`.
- **App da família** (`public/app.js`, ES5 como hoje): mantém perfis, PIN, favoritos, histórico, navegação por
  controle, Ao vivo, Guia e player. Início: continuar assistindo (último canal), favoritos, últimos assistidos,
  categorias, atalhos para Ao vivo e Busca. Player: HLS.js ou HLS nativo, reconexão com espera crescente,
  lista de canais (←), anterior/próximo, favoritar, mensagens claras (inclusive link http numa página https).
- **Limites documentados**: lista de até ~5 MB por fonte; guia de até 30 MB; uma importação por vez.

## Fica para quem constrói
Textos das telas, tamanho exato dos lotes, layout do painel, formato interno do JSON publicado.
