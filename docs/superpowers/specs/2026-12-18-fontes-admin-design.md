# Fontes (área do administrador) — desenho curto

## Intenção
Luiz, como administrador, cadastra listas M3U e guias (EPG) novos pela própria FamiliaTV (TV box, celular ou PC),
sem mexer em código, e a mudança vale para todos os aparelhos. A aba "Streamings grátis" sai do app.

## Objetivos
- Tela "Fontes" dentro de Configurações (já protegida pelo PIN; perfis infantis não veem).
- Cadastrar, pausar, reativar e apagar listas M3U e guias XMLTV (.xml ou .xml.gz).
- Ver o resultado da última execução de cada fonte (canais aproveitados, cortados, erro).
- Salvar dispara a atualização do catálogo para todos; botão "Atualizar agora" para rodar de novo sem mudar nada.

## Acréscimos pedidos em 18/12 (11:58)
- Registro de falhas para o administrador: listas/guias que falharam e canais sem link funcionando, com motivo e data.
- Editar nome e link de listas e guias; trocar o link de um canal com defeito (o link novo passa pelos mesmos filtros).
- Canal sem link funcionando fica oculto para todos; o administrador pode "Mostrar mesmo assim" (vale para todos),
  porque o teste roda nos EUA e canal só-Brasil pode falhar lá e funcionar em casa.

## Não objetivos
- Servidor, login por e-mail ou várias contas de administrador.
- Tocar canais direto de uma lista sem passar pelo robô.

## Anti-objetivos
- Lista cadastrada furar os filtros: TV por assinatura, lista de bloqueio e adultos continuam cortados.
- A chave do GitHub ir para o repositório ou para o site público.

## Abordagens
1. **Tela no app gravando `fontes.json` no GitHub com uma chave pessoal (escolhida).** Funciona de qualquer aparelho;
   a chave fica só no aparelho onde foi colada.
2. Editar `fontes.json` no site do GitHub: sem chave, mas ruim no celular e fácil de quebrar.
3. Guardar fontes só no navegador: não valeria para todos nem passaria pelo robô. Descartada.

## Decisões
- `fontes.json` na raiz: `{ m3u: [{id,name,url,active,added}], epg: [{id,name,url,active,added}] }`. Free-TV migra para lá.
  Sem o arquivo, o robô usa `config.live.extraPlaylists` como antes.
- O robô grava `catalog/fontes-status.json` com o resultado de cada fonte e a lista `falhas` (um item por canal oculto:
  id, nome, país, motivo, link, data).
- Ajustes por canal em `fontes.json` → `channels: {<id>: {show?: true, url?: "https://…"}}`.
- Canal oculto = nenhum link com teste ok ou ainda não testado (`verified !== false`) e sem `show`; o robô marca
  `hidden: true` e o app tira esses canais de todas as telas. Canais que só tocam fora do navegador continuam
  regidos pela preferência que já existe.
- Guias XMLTV: baixados no passo do guia; programas casam com o canal pelo `tvg-id`/id do iptv-org e, se não houver,
  pelo nome normalizado (preferindo Brasil/português quando o nome se repete). O coletor iptv-org/epg tem prioridade.
- App: chave fica em `localStorage` (`ftv.ghToken`) do aparelho; lê e grava pela API de conteúdo do GitHub
  (com `sha`) e dispara o workflow pela API (`workflow_dispatch`). Chave granular só deste repositório:
  Contents e Actions com leitura e escrita.
- Workflow: commit cuja mensagem começa com "Fontes:" roda o robô completo; `concurrency` evita execuções sobrepostas.
- Sai: menu "Streamings grátis", tela, rota, fileira da Início e lista SITES.

## Fica para quem constrói
Textos da tela, validação de link (http/https), ids das fontes (slug do nome + sufixo se repetir).
