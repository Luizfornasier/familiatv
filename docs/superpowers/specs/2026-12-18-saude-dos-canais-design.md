# Saúde dos canais e mensagens do player — design

Aprovado por Luiz em 2026-12-18 ("Vamos seguir como propôs").

## Intenção

Quando um canal não toca, a família deve entender o motivo em uma frase, e o administrador deve saber
antes de alguém tentar assistir quais canais têm problema e de que tipo (http, login, proibido, expirado,
não existe, fora do ar, CORS, sem resposta, formato). Hoje 12 dos 22 canais aprovados falham, e o painel
não mostra isso.

## Objetivos

- Teste automático por canal no Worker, que baixa só a playlist (≤ 2 KB lidos), nunca o vídeo.
- Etiqueta de saúde por canal, na Curadoria (coluna, filtro, botão Testar), com data do teste.
- Cron testa canais aprovados: até 15 por minuto, os sem teste primeiro, depois os testados há mais de 24 h.
- Player com mensagens claras por motivo (401 ≠ 403, expirado, 5xx, timeout, CORS), "OK tenta de novo",
  "↓ próximo canal".
- Na TV, canal com problema conhecido mostra aviso antes de tocar (o player ainda tenta).
- App busca catálogo novo a cada 5 minutos e quando volta para a tela.

## Não objetivos / anti-objetivos

- Não bloquear canal sozinho: o status de aprovação nunca muda pelo teste.
- Única ação automática: 404 em dois testes seguidos tira o canal do catálogo da TV; volta ao passar.
- Nada de proxy, troca de cabeçalhos ou contorno de restrição do provedor. Vídeo não passa pelo servidor.
- Nenhum segredo novo; nenhum dado sensível em log (URL mascarada com `maskUrl`).

## Restrições

- Plano grátis: 50 subrequests e 10 ms de CPU por invocação; KV 1.000 gravações/dia. A saúde só marca o
  catálogo como "mudou" quando a etiqueta de um canal aprovado muda; a publicação segue limitada a 1 a cada 2 min.
- Validação SSRF (`checkPublicUrl`) antes de cada teste.
- App ES5 (TV boxes).

## Abordagens consideradas

1. Só no player — simples, mas CORS fica indistinguível de "fora do ar". Descartada pelo Luiz.
2. **Player + teste no servidor (escolhida)** — o Worker lê status, cabeçalho CORS e começo do conteúdo.
   Custo: o teste sai de um datacenter da Cloudflare, não da casa; o player continua sendo a palavra final.

## Desenho

- Migração `0002_health.sql`: em `channels`, `health TEXT` (null = nunca testado), `health_at TEXT`,
  `health_detail TEXT`, `health_404 INTEGER NOT NULL DEFAULT 0`; índice `(status, health_at)`.
- `src/health/probe.js`:
  - `classifyProbe({url, status, acao, contentType, head, error, origin})` → código, função pura.
  - `probeUrl(url, origin)` faz o fetch com 8 s de limite.
  - Códigos: `ok`, `http`, `login` (401), `forbidden` (403), `expired` (410, ou 401/403 com chave de acesso
    na URL), `notfound` (404), `down` (5xx, outros 4xx, erro de conexão), `cors` (2xx sem permitir a
    origem), `timeout`, `format` (2xx que não é playlist nem vídeo).
- `src/health/run.js`:
  - `testChannels(env, ids, origin)` grava resultado e contador de 404; marca o catálogo como "mudou"
    quando a etiqueta de um aprovado muda.
  - `runHealthBatch(env)` para o cron.
- A origem do app (para o teste de CORS) fica em settings `app_origin`, gravada pelo login do aparelho e
  pela rota de teste do admin.
- API admin: `POST /api/admin/channels/test {ids}` (até 20); `listChannels` devolve a saúde e aceita o
  filtro `health`; `listSources` conta os `expired` por lista.
- Catálogo: canais com `health_404 >= 2` ficam fora; `health` vai no canal quando não é `ok` nem nulo.
- Admin UI:
  - coluna "Saúde" com etiqueta e data, filtro de saúde, botões "Testar" e "Testar os desta página";
  - em Fontes, aviso "N canais com link expirado — Atualizar agora".
- App:
  - `failText` por motivo, incluindo `timeout`, `cors`, `expired` e `http5xx`;
  - aviso no player e no cartão do canal quando há `ch.health`;
  - OK tenta de novo após a falha;
  - recarga do catálogo a cada 5 min e em `visibilitychange`, só redesenhando se `version` mudou.

## Decidido pelo construtor (Claude)

- Até 15 testes por minuto no cron (sobra folga de subrequests para a importação no mesmo minuto).
- "Tentar de novo" é a tecla OK na tela de erro (controle remoto); "próximo canal" é ↓, que já existe.
- `format` aceita como válido: `#EXTM3U` no início, ou `content-type` de vídeo/áudio/mpegurl.
