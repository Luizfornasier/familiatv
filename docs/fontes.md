# Cadastrar fontes e fazer a curadoria

Tudo pelo painel: `https://SEU-ENDEREÇO/admin/`.

## Listas M3U (aba Fontes)

- **+ Lista por link**: nome + link `http(s)` da lista (`.m3u` ou `.m3u8`). Endereços locais/privados (192.168…, localhost)
  são recusados por segurança.
- **+ Lista por arquivo**: envia um `.m3u` do computador (até 5 MB). Para atualizar, use *Enviar arquivo novo*.
- Cada fonte mostra: última atualização, última importação boa, canais, aprovados, pendentes, novos, que mudaram,
  que saíram, inválidos e duplicados.
- **Atualizar agora**, **Editar** (nome e link), **Desativar/Ativar** (os canais dela saem/voltam do catálogo),
  **Erros de importação** (linha e motivo), **Remover** (apaga os canais da fonte, inclusive aprovações).

O que a importação lê de cada entrada: `#EXTINF` (nome), `tvg-id`, `tvg-name`, `tvg-logo`, `group-title` (ou
`#EXTGRP`), `tvg-country`, `tvg-language`, o link e `#EXTVLCOPT` (guardado, mas o navegador não envia esses cabeçalhos).
Os atributos originais ficam guardados.

### Segurança da atualização

- A importação acontece no servidor, em etapas. Enquanto ela roda, a família continua vendo o catálogo publicado.
- Lista que não abre (erro, página de login, arquivo vazio, sem `#EXTINF`) **não mexe em nada**; a fonte fica como *falhou*.
- Canal que sumiu da lista fica **fora da lista** (sai do catálogo, mas não é apagado; volta se reaparecer).
- Se a lista vier com **menos da metade** dos canais anteriores (download cortado, lista temporariamente quebrada),
  ninguém é tirado e aparece um aviso. Se ela encolheu de verdade, use *A lista encolheu mesmo: aceitar*.
- O link de um canal pode mudar (token renovado): o canal continua o mesmo, com a aprovação e as correções.
- O mesmo link repetido na lista conta como duplicado (fica o primeiro). Canais com o mesmo `tvg-id`/nome em listas
  diferentes aparecem como "possíveis duplicados" na Curadoria; no catálogo, o mesmo link aparece uma vez só.

## Curadoria

- Situações: **Pendente** (novo), **Aprovado** (vai para a família), **Bloqueado**, **Oculto**. Dá para mudar a qualquer momento.
- Filtros: nome/tvg-id, categoria, lista de origem, país, idioma, situação, etiqueta e possíveis duplicados.
- Etiquetas automáticas, **só sugestões**: *Adulto?* (palavras no nome/grupo), *TV paga?* (marcas de canais por
  assinatura), *só http* (não toca em página https).
- Ações em massa: marque canais e escolha Aprovar/Bloquear/Ocultar/Voltar a pendente/Marcar adulto — ou aplique a
  todos os canais do filtro atual.
- **Editar**: nome, logo, categoria e link próprios (deixe em branco para voltar ao da lista). As correções valem nas
  próximas atualizações.
- A família vê as mudanças em até 2 minutos (ou na hora com *Configurações → Publicar agora*).

## Categorias

Vêm do `group-title`. Renomeie, ordene, esconda da família ou marque como **infantil** (o perfil infantil só vê
categorias infantis). Canal marcado **adulto** só aparece nos perfis "pode ver conteúdo adulto" (que pedem PIN).

## Guia de programação (aba Guia)

Opcional. Cadastre um link XMLTV (`.xml` ou `.xml.gz`, até 30 MB; prefira guias só do seu país). A importação liga
os programas aos canais **aprovados** pelo `tvg-id` (ou pelo nome) e guarda de 3 horas atrás até 30 horas à frente.
Muitas listas sugerem guias no cabeçalho (`x-tvg-url`); o painel mostra essas sugestões no cartão da fonte.
Sem guia cadastrado, o app esconde a aba Guia.
