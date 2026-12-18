# Banco de dados (Cloudflare D1)

Esquema em `migrations/0001_init.sql`. Novas mudanças: crie `migrations/0002_….sql` e rode `npm run db:migrate`.
Nenhum vídeo é guardado: só os dados para organizar o catálogo e administrar as fontes.

| Tabela | Uma linha por | Campos principais |
|---|---|---|
| `admins` | administrador extra (além de `ADMIN_EMAILS`) | `email` |
| `settings` | configuração | `code_hash`, `code_version`, `update_hours`, `epg_update_hours`, `catalog_dirty`, `catalog_version`, `last_publish_at`, `published_count` |
| `sources` | lista M3U | `name`, `kind` (url/file), `url`, `active`, `last_import_at`, `last_ok_at`, `last_status`, `last_error`, contadores, `epg_hint` |
| `categories` | categoria (group-title) | `key` (único), `name`, `kids`, `hidden`, `sort` |
| `channels` | entrada de lista | `source_id`, `entry_key` (único por fonte), `hash`, dados importados (`name`, `tvg_id`, `logo`, `url`, `attrs`…), `tags`, `status`, `adult`, correções `*_override`, `missing`, `dup_key` |
| `import_jobs` | importação (M3U ou guia) | `kind`, `source_id`, `state`, `attempts`, `lease_until`, `data` (posição), `stats`, `error` |
| `import_seen` | lote lido de uma importação | `job_id`, `seq`, `keys` |
| `import_errors` | erro de importação | `source_id`, `line`, `name`, `reason` |
| `epg_sources` | guia XMLTV | `name`, `url`, `active`, estado e contadores |
| `epg_programs` | canal com guia | `channel_id`, `epg_source_id`, `data` (JSON dos programas) |
| `epg_staging` | lote lido de um guia | `job_id`, `seq`, `data` |
| `login_attempts` | IP com tentativas erradas do código (resumo HMAC, não o IP) | `count`, `window_start` |
| `audit_log` | ação do administrador | `at`, `actor`, `action`, `detail` (sem senhas, tokens ou links completos) |

Índices: `channels(status, missing)`, `channels(category_id)`, `channels(dup_key)`, único `channels(source_id, entry_key)`,
`import_jobs(state)`, `import_errors(kind, source_id)`.

## KV

| Chave | Conteúdo |
|---|---|
| `catalog` | Catálogo publicado (JSON): categorias, países, idiomas e canais aprovados |
| `epg` | Guia publicado (JSON): programas por id de canal |
| `file:<id>` | Lista enviada por arquivo |
| `raw:<job>:<n>`, `epgraw:<job>:<n>` | Cópias temporárias durante a importação (expiram em 2 dias) |

## Fluxo de uma importação M3U

1. **fetch** — baixa a lista (até 5 MB), confere se é M3U e guarda em partes de 256 KB no KV.
2. **parse** — 200 entradas por etapa: insere novos (pendentes), atualiza os que mudaram (preserva situação e
   correções), anota as chaves vistas.
3. **finalize** — marca os que saíram (se a lista tiver ao menos metade dos canais anteriores), grava estatísticas e
   marca o catálogo para publicar.

Cada etapa é uma execução curta do Worker (cron a cada minuto, ou o painel aberto a cada 2 s). Uma etapa que não
termina 3 vezes seguidas falha com explicação, sem tocar no catálogo publicado.
