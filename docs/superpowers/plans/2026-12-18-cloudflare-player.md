# FamiliaTV na Cloudflare — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trocar o robô + GitHub Pages por um Worker da Cloudflare (app estático + API + D1 + KV) com catálogo
centralizado aprovado pelo administrador, código da casa e importação M3U/XMLTV em lotes.

**Architecture:** Um Worker com arquivos estáticos (`public/`) e rotas `/api/*`. D1 guarda fontes, canais,
categorias, filas de importação e guia; o catálogo publicado é um JSON numa chave do KV. Um Cron Trigger de
1 minuto avança a fila de importação, uma etapa curta por execução (limite de 10 ms de CPU do plano grátis).

**Tech Stack:** Cloudflare Workers (módulos ES, sem framework), D1, KV, Access; wrangler 4; testes com
`node:test` + Miniflare (vem com o wrangler); frontend em JavaScript ES5 (TV boxes) com hls.js já incluso.

**Spec:** `docs/superpowers/specs/2026-12-18-cloudflare-player-design.md`

## Global Constraints
- Nenhum segredo em arquivo versionado; segredos só via `wrangler secret` / `.dev.vars` (no `.gitignore`).
- Worker nunca faz proxy de vídeo; o app toca direto da origem.
- Cada etapa de importação: ≤ 300 entradas M3U ou ≤ 512 KB de XMLTV; 3 tentativas mortas = falha.
- Canal só é publicado com status `approved`, fonte ativa e `missing = 0`.
- Código da casa: 6 a 8 dígitos; 10 erros por IP em 15 min = bloqueio de 15 min.
- `public/app.js` continua ES5 (sem `?.`, `??`, arrow functions, `let/const`).
- Limites: lista ≤ 5 MB, guia ≤ 30 MB, uma importação por vez, publicação no KV no máximo a cada 2 min pelo cron.
- Textos para o usuário em português do Brasil.

## Review Focus
1. Link da lista devolve HTML, vazio ou 404 → importação falha com motivo; catálogo publicado e canais intactos.
2. Lista vem cortada (menos da metade das entradas anteriores) → nenhum canal vira "fora da lista"; aviso na fonte.
3. Link do canal muda a cada atualização (token) → mesmo canal atualizado; continua aprovado.
4. Link `http://` aberto num app em `https` → mensagem imediata explicando, sem tela preta girando.
5. Código da casa trocado → aparelho recebe 401, o app volta para a tela do código (não um app vazio).

---

### Task 1: Esqueleto do Worker, migração D1 e harness de testes
**Files:** Create `package.json`, `wrangler.jsonc`, `migrations/0001_init.sql`, `src/index.js`, `src/lib/http.js`,
`test/helpers/worker.mjs`, `test/http.test.mjs`, `.dev.vars.example`; Modify `.gitignore`.

**Interfaces — Produces:**
- `json(data, status=200, headers={}) -> Response`, `fail(status, message) -> Response`, `readJson(request, maxBytes) -> Promise<object>` (http.js)
- `test/helpers/worker.mjs`: `startWorker({bindings}) -> {mf, fetch(path, init), env: {DB, KV}, scheduled(), close()}` — Miniflare com `src/index.js`, D1 `DB` + KV `KV` em memória e migração aplicada.
- Tabelas: `admins, settings, sources, categories, channels, import_jobs, import_seen, import_errors, epg_sources, epg_programs, epg_staging, login_attempts, audit_log` (colunas no SQL; `channels` UNIQUE(source_id, entry_key) e índices por status, source, category).

- [ ] Teste: `GET /api/health` → 200 `{ok:true}`; `GET /api/nada` → 404 `{error}`; `GET /` serve `index.html` dos assets.
- [ ] Rodar `node --test test/http.test.mjs` → falha.
- [ ] Implementar roteador em `src/index.js` (`fetch` + `scheduled`), cabeçalhos de segurança nas respostas da API.
- [ ] Rodar → passa. Commit.

### Task 2: Código da casa e token do aparelho
**Files:** Create `src/lib/crypto.js`, `src/auth/device.js`, `test/device.test.mjs`.

**Interfaces — Produces:** `hmacHex(secret, text)`, `signToken(secret, payload) -> string`, `verifyToken(secret, token) -> payload|null`;
`setHouseCode(env, code) -> void` (valida `/^\d{6,8}$/`, incrementa `settings.code_version`),
`loginDevice(env, code, ip) -> {token}|{error, status}`, `requireDevice(request, env) -> bool`.
Rotas: `POST /api/device` `{code}`; `GET /api/catalog` e `/api/epg` exigem `Authorization: Bearer`.

- [ ] Testes: código certo → token; errado → 401; 11º erro do mesmo IP → 429; token após `setHouseCode` novo → 401 em `/api/catalog`; sem código configurado → 503 "código ainda não definido".
- [ ] Falha → implementar → passa. Commit.

### Task 3: Administrador via Cloudflare Access
**Files:** Create `src/auth/access.js`, `test/access.test.mjs`.

**Interfaces — Produces:** `verifyAccessJwt(token, {teamDomain, aud, fetchJwks}) -> {email}|null` (RS256, `aud`, `iss`, `exp`, cache de JWKS);
`requireAdmin(request, env) -> {email}|Response` (JWT do cabeçalho `Cf-Access-Jwt-Assertion`, e-mail em `admins` ou `ADMIN_EMAILS`;
métodos ≠ GET exigem `X-FTV-Admin: 1`; modo dev só com `ENVIRONMENT=development` e `DEV_ADMIN_EMAIL`).

- [ ] Testes (chave RSA gerada no teste): token válido → email; `aud` errado, expirado, assinatura de outra chave → null; e-mail fora da lista → 403; POST sem `X-FTV-Admin` → 403; sem `ACCESS_AUD` configurado → 503.
- [ ] Falha → implementar → passa. Commit.

### Task 4: Interpretador M3U e etiquetas
**Files:** Create `src/importer/m3u.js`, `src/importer/classify.js`, `src/lib/urls.js`, `test/m3u.test.mjs`.

**Interfaces — Produces:**
- `parseM3UChunk(text, startPos, maxEntries) -> {entries, nextPos, done, invalid:[{line,name,reason}]}`; entrada: `{name, tvgId, tvgName, logo, group, country, language, url, userAgent, referrer, attrs}` (atributos `#EXTINF`, `#EXTVLCOPT`, `#EXTGRP`).
- `entryKey(entry, seenCounts) -> string` (`tvgId || nome normalizado` + `|grupo` + `#n` a partir da 2ª ocorrência), `entryHash(entry) -> string` (FNV-1a).
- `suggestTags(entry) -> string[]` dentre `adulto`, `tv-paga`, `http` (marcas pagas = lista de `robot/config.mjs`).
- `checkPublicUrl(url) -> {ok}|{ok:false, reason}` (http/https; recusa localhost, IP privado/loopback/link-local, `.local`, `.internal`); `maskUrl(url) -> string`.

- [ ] Testes: lista Free-TV real (fixture reduzida) → nome, tvg-id, logo, grupo, link; `#EXTVLCOPT` vira userAgent/referrer; entrada sem link e link `ftp:` vão para `invalid`; retomar a partir de `nextPos` dá o mesmo total que de uma vez; mesmo nome no mesmo grupo gera chaves `#2`; `maskUrl('https://x/a.m3u?u=1&p=2')` = `https://x/a.m3u?…`; `checkPublicUrl('http://192.168.0.1/x')` recusa.
- [ ] Falha → implementar → passa. Commit.

### Task 5: Fontes e fila de importação M3U
**Files:** Create `src/importer/jobs.js`, `src/api/admin-sources.js`, `test/import.test.mjs`.

**Interfaces — Consumes:** Task 4; `requireAdmin`. **Produces:**
- `enqueueImport(env, sourceId, reason) -> jobId` (ignora se já há job ativo da mesma fonte);
- `runNextStep(env, {now}) -> {did: 'fetch'|'parse'|'finalize'|'idle', jobId}` (um passo, com contagem de tentativas);
- `scheduleDue(env, now)` (enfileira fontes ativas cuja última importação passou de `settings.update_hours`, padrão 24).
- Rotas admin: `GET/POST /api/admin/sources`, `PATCH/DELETE /api/admin/sources/:id`, `POST /api/admin/sources/:id/refresh`,
  `POST /api/admin/sources/upload` (texto do arquivo, ≤ 5 MB, guardado no KV `file:<id>`), `GET /api/admin/jobs`,
  `POST /api/admin/jobs/tick`, `GET /api/admin/sources/:id/errors`.

- [ ] Testes (fetch da lista simulado): importação completa cria canais `pending` com estatísticas; segunda importação idêntica não grava nenhum canal (`rows_written` do canal = 0); link trocado mantém `approved`; lista 404/HTML → job `failed`, canais intactos; lista com 40% das entradas → nada marcado `missing`, aviso `shrunk`; entrada removida (lista ≥ 50%) → `missing = 1`; etapa que "morre" 3 vezes → `failed` com mensagem de limite de CPU.
- [ ] Falha → implementar → passa. Commit.

### Task 6: Curadoria, categorias e publicação
**Files:** Create `src/catalog/publish.js`, `src/api/admin-channels.js`, `src/api/public.js`, `test/curation.test.mjs`.

**Interfaces — Produces:**
- `buildCatalog(env) -> {version, generatedAt, categories:[{id,name,kids}], countries, languages, channels:[{id,name,logo,cat,country,lang,adult,tvg,streams:[{url,ua?,ref?}]}], epg:boolean}`;
  `publishCatalog(env) -> {count}`; `markDirty(env)`; `publishIfDirty(env, now)` (≥ 2 min desde a última).
- Rotas admin: `GET /api/admin/channels?q&status&category&country&language&source&tag&page` (50 por página, total),
  `POST /api/admin/channels/bulk {ids|filter, action: approve|block|hide|pending, adult?}`,
  `PATCH /api/admin/channels/:id {name,logo,category,url,adult,status}` (correções manuais em colunas `*_override`),
  `GET/PATCH /api/admin/categories[/:id] {name,kids,hidden,sort}`, `POST /api/admin/publish`,
  `GET/PUT /api/admin/settings {update_hours, house_code}`, `GET /api/admin/log`.
- Rotas públicas: `GET /api/catalog` (KV `catalog`; sem publicação → catálogo vazio válido).

- [ ] Testes: catálogo só tem aprovados de fontes ativas e não ausentes; correção manual de nome sobrevive à reimportação; aprovação em massa por filtro; categoria escondida some; canais com o mesmo link aparecem uma vez; `markDirty` + cron publica; filtro `tag=adulto`.
- [ ] Falha → implementar → passa. Commit.

### Task 7: Guia XMLTV opcional
**Files:** Create `src/importer/xmltv.js`, `src/importer/epg-jobs.js`, `src/api/admin-epg.js`, `test/epg.test.mjs`.

**Interfaces — Produces:** `parseXmltvChunk(text, state) -> {channels:[{id,names}], programmes:[{ch,s,e,t,d}], rest}`;
`xmltvTime(v) -> unix|null`; jobs `kind='epg'` no mesmo `runNextStep` (fetch por Range ou partes no KV; staging; finalize por canal);
`publishEpg(env)` → KV `epg` = `{generatedAt, programs:{channelId:[{s,e,t,d}]}}`. Rotas: `GET/POST/PATCH/DELETE /api/admin/epg[/:id]`,
`POST /api/admin/epg/:id/refresh`; pública `GET /api/epg`.

- [ ] Testes: programa cortado entre dois pedaços é lido inteiro; liga por tvg-id e por nome; fora da janela -3 h/+30 h é ignorado; servidor sem Range usa partes no KV; sem fonte de guia → `/api/epg` = `{programs:{}}` e catálogo `epg:false`.
- [ ] Falha → implementar → passa. Commit.

### Task 8: App da família
**Files:** Move para `public/`: `index.html, app.css, sw.js, manifest.webmanifest, icons/, fonts/, vendor/`; Rewrite `public/app.js`; Create `public/_headers`.

**Interfaces — Consumes:** `POST /api/device`, `GET /api/catalog`, `GET /api/epg` (Tasks 2, 6, 7).

- [ ] Remover filmes, séries, Archive, legendas, TMDB, tela Fontes/GitHub, "grátis oficial", "só no app".
- [ ] Tela do código da casa (teclado numérico, 6–8 dígitos); 401 em qualquer carga volta para ela.
- [ ] Início: continuar assistindo (último canal), favoritos, últimos assistidos, categorias, atalhos Ao vivo/Busca.
- [ ] Ao vivo: busca, filtros categoria/país/idioma/favoritos, indicador do canal em reprodução. Guia some sem EPG.
- [ ] Player: hls.js/nativo, reconexão (3 tentativas, 2 s/4 s/8 s, e travamento > 15 s), lista de canais (←), anterior/próximo, favoritar, mensagem para link `http` em página `https`.
- [ ] Conferir no navegador com `wrangler dev` (teclado: setas, Enter, Esc). Commit.

### Task 9: Painel do administrador
**Files:** Create `public/admin/index.html`, `public/admin/admin.js`, `public/admin/admin.css`.

- [ ] Abas: Fontes (adicionar link/arquivo, editar, ativar, atualizar agora, remover, última atualização, contagem, erros), Curadoria (filtros, seleção, ações em massa, edição), Categorias, Guia, Configurações (código da casa, intervalo, administradores), Registro.
- [ ] Enquanto há importação ativa, o painel chama `POST /api/admin/jobs/tick` a cada 2 s e mostra o progresso.
- [ ] Conferir no navegador com dados de teste. Commit.

### Task 10: Limpeza, documentação e verificação final
**Files:** Delete `robot/`, `catalog/`, `fontes.json`, `test/fontes.test.mjs`, `test/guardar.test.sh`, `.github/workflows/catalogo.yml`; Create `.github/workflows/testes.yml`, `docs/implantacao.md`, `docs/fontes.md`; Rewrite `README.md`.

- [ ] README: o que é, limites do plano grátis, passo a passo de implantação (D1, KV, segredos, Access, Workers Builds, cron), variáveis e segredos, como cadastrar fontes, como desligar o GitHub Pages.
- [ ] `npm test` inteiro passa; `wrangler deploy --dry-run` passa; teste ponta a ponta local (código → catálogo → canal toca um HLS de teste). Commit.
