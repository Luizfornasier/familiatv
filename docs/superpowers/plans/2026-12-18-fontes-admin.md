# Fontes do administrador — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Luiz cadastra listas M3U e guias XMLTV pela FamiliaTV e a mudança vale para todos; a aba Streamings grátis sai.

**Architecture:** `fontes.json` na raiz do repositório é a fonte da verdade. O app lê e grava esse arquivo pela API de
conteúdo do GitHub com uma chave guardada só no aparelho; o commit "Fontes: …" dispara o workflow, o robô usa as fontes
e grava `catalog/fontes-status.json`, que o app mostra.

**Tech Stack:** Node 22 sem dependências (robô), JS sem `?.`/`??` (app), GitHub REST API, GitHub Actions, Playwright (testes).

**Spec:** `docs/superpowers/specs/2026-12-18-fontes-admin-design.md`

## Global Constraints
- Filtros de sempre valem para toda fonte: `isPayTv`, lista de bloqueio, adultos.
- Chave do GitHub só em `localStorage['ftv.ghToken']`; nunca em arquivo, log ou URL.
- App sem `?.`, `??`, `aspect-ratio`, `gap` em flex (navegadores antigos de TV box).
- Repositório fixo: `Luizfornasier/familiatv`, branch `main`, workflow `catalogo.yml`.
- Textos em português do Brasil.

## Review Focus
1. Chave errada ou vencida (401/403): mensagem "A chave não foi aceita…" e nada é gravado. — teste na Tarefa 4.
2. Arquivo mudou em outro aparelho (409/422 de `sha`): recarrega e tenta 1 vez; se falhar, avisa. — Tarefa 4.
3. Link que devolve página HTML em vez de M3U/XMLTV: status "não parece uma lista M3U"/"não parece um guia XMLTV". — Tarefas 1 e 2.
4. Guia XMLTV gigante: limite de 200 MB descompactado; acima disso, status de erro e o resto segue. — Tarefa 2.
5. Nomes repetidos ou com acento: id vira slug único (`clube-tv`, `clube-tv-2`). — Tarefa 1.

---

### Task 1: Robô lê `fontes.json` (listas M3U) e grava o status

**Files:** Create `robot/fontes.mjs`; Modify `robot/robot.mjs` (laço de `extraPlaylists` em `buildLive`, `main`); Test `test/fontes.test.mjs` (node:test) e simulador.

**Interfaces — Produces:**
- `loadFontes(rootDir: string, fallbackPlaylists: {name,url}[]) -> Promise<{m3u: Fonte[], epg: Fonte[], fromFile: boolean}>` — `Fonte = {id, name, url, active, added}`; só `active !== false` e `url` http(s) voltam.
- `slugId(name: string, taken: Set<string>) -> string`.
- `status` acumulado em `state.fontesStatus = {m3u: {[id]: {at, ok, entries, added, cut, error}}, epg: {...}}`; `writeFontesStatus(outDir, status)` grava `catalog/fontes-status.json`.

- [ ] Teste: `slugId('Clube TV', new Set(['clube-tv'])) === 'clube-tv-2'`; `slugId('Ação Já!')==='acao-ja'`; `loadFontes` com arquivo ausente devolve o fallback com `fromFile:false`; com fonte pausada não a devolve.
- [ ] Rodar `node --test test/` — falha.
- [ ] Implementar; em `buildLive`, trocar `cfg.extraPlaylists` por `fontes.m3u`, id de canal novo `${fonte.id}:${slug}`; corpo sem `#EXTM3U` e sem nenhum `#EXTINF` → erro "não parece uma lista M3U"; contar `cut` (TV paga).
- [ ] Simulador: `fontes.json` com Free-TV (ok), lista pausada e lista HTML → status com 1 ok, 1 erro, pausada ausente.
- [ ] Commit "Robô: listas M3U vêm de fontes.json".

### Task 1b: Ajustes por canal, canais ocultos e registro de falhas

**Files:** Modify `robot/robot.mjs` (`buildLive`), `robot/fontes.mjs`; Test simulador + `test/fontes.test.mjs`.

**Interfaces — Consumes:** `loadFontes` → passa a devolver também `channels: {[id]: {show?, url?}}`.
**Produces:** canal com `hidden: true`/`forceShow: true`; `failureReason(test) -> 'timeout'|'geo'|'gone'|'notStream'|'http'`;
`status.falhas: [{id, name, country, pt, reason, status, url, at}]` (canais que ficaram ocultos ou sumiram por falha).

- [ ] Teste: `failureReason({status:-1})==='timeout'`, `{status:403}`→`geo`, `{status:404}`→`gone`, `{status:200, ok:false}`→`notStream`.
- [ ] Simulador: canal com link 404 vira item em `falhas` e some; canal 403 fica `hidden`; com `channels[id].show` fica visível;
  com `channels[id].url` apontando para link bom ganha stream `source:'admin'` em primeiro lugar e deixa de estar oculto.
- [ ] Commit "Robô: canais com defeito ficam ocultos, registro de falhas e ajustes por canal".

### Task 2: Guias XMLTV cadastrados

**Files:** Modify `robot/robot.mjs` (`buildEpg`); Create helper `matchXmltvChannels` em `robot/fontes.mjs`; Test `test/fontes.test.mjs`.

**Interfaces — Consumes:** `loadFontes` (Task 1). **Produces:** `matchXmltvChannels(xmlChannels: {id, names[]}[], catalog: {id,name,country,pt}[]) -> Map<xmltvId, catalogId>`.

- [ ] Teste: id igual ao do catálogo casa direto; `Globo.br@SD` casa com `Globo.br`; nome "TV Cultura" casa com o canal BR quando há também um de PT sem `pt`; nome ambíguo sem BR/pt não casa.
- [ ] Implementar: `buildEpg` lê `catalog/catalog.json`, baixa cada guia ativo (gzip por cabeçalho 1f8b, limite 200 MB), extrai `<channel>`/`<display-name>`, casa e soma programas só a canais que o coletor iptv-org não cobriu. Corpo sem `<tv` → "não parece um guia XMLTV". Status em `fontes-status.json` (`channels`, `programs`).
- [ ] Simulador: guia `.xml.gz` servido pelo mock com 3 canais (id, nome, desconhecido) → 2 canais a mais no `epg.json`.
- [ ] Commit "Robô: guias XMLTV de fontes.json".

### Task 3: Workflow

**Files:** Modify `.github/workflows/catalogo.yml`; Create `fontes.json` (Free-TV migrada); Modify `robot/config.mjs` (comentário: fallback).

- [ ] `concurrency: { group: catalogo, cancel-in-progress: false }`.
- [ ] Robô roda também quando `startsWith(github.event.head_commit.message, 'Fontes:')`; passo do guia idem.
- [ ] Validar YAML (`python3 -c "import yaml…"`); commit.

### Task 4: Tela Fontes no app

**Files:** Modify `app.js` (`viewFontes`, rota `fontes`, item em Configurações), `app.css`; Test `test/ftv_fontes.py` (Playwright) + mock GitHub em `test/mock-server.mjs` (`/gh/repos/...`).

**Interfaces — Produces:** `gh(method, path, body) -> Promise<{status, data}>` com base `GH_API` (padrão `https://api.github.com`, trocável por `localStorage['ftv.ghApi']` só para teste); `readFontes() -> {data, sha}`; `saveFontes(data, sha, msg)`; `runCatalog()` (POST `actions/workflows/catalogo.yml/dispatches` `{ref:'main'}`).

- [ ] Teste Playwright (D-pad): canal `hidden` não aparece no Ao vivo nem na busca; seção "Canais com problema" lista `falhas` (Brasil e português por padrão), "Trocar link" grava `channels[id].url`, "Mostrar mesmo assim" grava `show:true` e "Voltar a ocultar" remove; editar lista troca nome/link; sem chave mostra campo "Chave do GitHub"; com chave lista Free-TV e status; adicionar "Teste" + link → PUT com mensagem "Fontes: adiciona Teste"; pausar → `active:false`; apagar pede confirmação; mock 401 → mensagem de chave; mock 409 na 1ª → recarrega e grava; "Atualizar agora" chama dispatch; perfil infantil não chega em `#/fontes`.
- [ ] Rodar — falha.
- [ ] Implementar (base64 UTF-8 via `btoa(unescape(encodeURIComponent(s)))`; rota atrás do mesmo PIN de `config`; botão "Esquecer chave").
- [ ] Rodar teste novo + `ftv_test.py` antigo — passa.
- [ ] Commit.

### Task 5: Tirar Streamings grátis

**Files:** Modify `app.js` (MENU, `SITES`, `siteCard`, `viewSites`, fileira da Início, rota, ROOTS, ícone, handler `data-site`), `app.css` (`.card.site`, `.grid.sites`), `README.md`.

- [ ] `grep -n "SITES\|sites\|siteCard" app.js app.css` vazio; `ftv_test.py` passa; `#/sites` cai em `#/inicio`.
- [ ] Commit.

### Task 6: Publicar e conferir
- [ ] Push; rodar workflow; conferir `fontes-status.json` com Free-TV ok; site abre a tela Fontes.
- [ ] Atualizar o documento de arquitetura e o README (como criar a chave: granular, só este repositório, Contents e Actions leitura e escrita).
