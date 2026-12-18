# Saúde dos canais Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Teste automático da playlist de cada canal no Worker, etiqueta de saúde no painel, e mensagens claras no player.

**Architecture:** Um módulo puro (`classifyProbe`) traduz a resposta HTTP em um código. `probeUrl` faz o fetch limitado.
`testChannels` / `runHealthBatch` gravam no D1 e marcam o catálogo. O catálogo leva `health` por canal. O admin
mostra e filtra; o app avisa e explica.

**Tech Stack:** Cloudflare Workers, D1, KV, node:test + miniflare@4, ES5 no app.

**Spec:** `docs/superpowers/specs/2026-12-18-saude-dos-canais-design.md`

## Global Constraints

- O teste lê no máximo 2.048 bytes do corpo e cancela o resto; tempo-limite de 8.000 ms.
- Até 20 ids por chamada de `POST /api/admin/channels/test`; até 15 canais por execução do cron.
- Reteste a cada 24 h; os nunca testados vêm primeiro.
- `health_404 >= 2` tira o canal do catálogo. Nenhuma outra mudança automática de visibilidade.
- O status de aprovação nunca muda pelo teste.
- `checkPublicUrl` antes de cada fetch; log com `maskUrl`, nunca a URL inteira.
- App em ES5: sem arrow functions, `let`/`const` nem template strings em `public/app.js` e `public/admin/admin.js`.

## Review Focus

- URL com chave de acesso e resposta 403 → `expired`, não `forbidden`.
- Resposta 200 com `Access-Control-Allow-Origin` diferente da origem e diferente de `*` → `cors`.
- Página HTML devolvida com 200 → `format`.
- Canal `http://` → `http`, sem fetch nenhum.
- Teste que falha por exceção → `down`; por estouro de tempo → `timeout`.

---

### Task 1: Migração e classificação

**Files:**
- Create: `migrations/0002_health.sql`, `src/health/probe.js`, `test/health.test.mjs`

**Interfaces:**
- Produces: `classifyProbe(p: {url, status?, acao?, contentType?, head?, error?: 'timeout'|'network', origin?}) → {code, detail}`;
  `probeUrl(url, origin, {timeoutMs=8000}) → Promise<{code, detail}>`; `HEALTH_CODES`.

- [ ] Testes de `classifyProbe` (um por código da spec, e mais os cinco do Review Focus) → rodar, FALHA.
- [ ] Implementar a migração (4 colunas + índice) e `probe.js` → testes PASSAM; `npm test` verde.
- [ ] Commit.

### Task 2: Teste no servidor, rotas e catálogo

**Files:**
- Create: `src/health/run.js`
- Modify: `src/index.js`, `src/api/admin-channels.js`, `src/api/admin-sources.js`, `src/catalog/publish.js`,
  `src/api/public.js`
- Test: `test/health.test.mjs`

**Interfaces:**
- Consumes: `probeUrl`.
- Produces: `testChannels(env, ids, origin) → {tested, results:[{id, health}]}`; `runHealthBatch(env, limit=15)`;
  rota `POST /api/admin/channels/test`; campos `health`, `health_at`, `health_detail` em `listChannels`;
  filtro `health`; `expired` em `listSources`; `ch.health` no catálogo.

- [ ] Testes (com `outbound` simulado):
  - a rota grava a etiqueta e devolve os resultados;
  - mais de 20 ids → 400;
  - 404 duas vezes tira o canal do catálogo publicado, e um 200 depois devolve;
  - `ch.health` aparece no catálogo para `forbidden`;
  - o cron testa no máximo 15, os nunca testados primeiro;
  - o filtro `health=cors` funciona;
  - o status de aprovação continua `approved` → FALHA.
- [ ] Implementar → PASSA; `npm test` verde.
- [ ] Commit.

### Task 3: Painel

**Files:**
- Modify: `public/admin/admin.js`, `public/admin/admin.css`

- [ ] Coluna Saúde (etiqueta em português + data), seletor de filtro, botão "Testar" por linha e "Testar os desta página" (em lotes de 20).
- [ ] Em Fontes, aviso de expirados com o botão "Atualizar agora".
- [ ] `node --check` nos arquivos; commit.

### Task 4: App

**Files:**
- Modify: `public/app.js`, `public/app.css`

- [ ] `failText` cobrindo `http401`, `http403`, `http404`, `http410`, `http5xx`, `timeout`, `cors`, `expired`, `mixed`, `nohls`, `media` e `network`.
- [ ] Erros de timeout do hls.js → `timeout`; código 0 com `ch.health === 'cors'` → `cors`.
- [ ] OK numa falha → tenta de novo.
- [ ] Aviso de `ch.health` no player e marca no cartão do canal.
- [ ] Recarga do catálogo a cada 5 min e em `visibilitychange`, redesenhando só se `version` mudou.
- [ ] `node --check`; e2e opcional; commit.

### Verificação final

- `npm test` verde; push; build da Cloudflare ok.
- Botão Testar no painel de produção com os 22 canais. Comparar com a checagem manual: 10 ok, 3 proibidos, 5 só http, 4 bloqueados.
