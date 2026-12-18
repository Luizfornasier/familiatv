-- FamiliaTV — esquema inicial do D1 (veja docs/banco.md)

-- administradores autorizados (além dos e-mails do segredo ADMIN_EMAILS)
CREATE TABLE admins (
  email TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- configurações globais: code_hash, code_version, update_hours, epg_update_hours, catalog_dirty, ...
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- listas M3U cadastradas
CREATE TABLE sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'url',          -- url | file
  url TEXT,                                  -- link da lista (kind = url)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_import_at TEXT,                       -- última tentativa terminada
  last_ok_at TEXT,                           -- última importação que deu certo
  last_status TEXT,                          -- ok | failed | warning
  last_error TEXT,
  entries INTEGER NOT NULL DEFAULT 0,        -- entradas lidas na última importação boa
  channels INTEGER NOT NULL DEFAULT 0,       -- canais da fonte presentes na lista
  invalid INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  epg_hint TEXT                              -- guias sugeridos no cabeçalho da lista (x-tvg-url)
);

-- categorias (vêm do group-title; o administrador renomeia, ordena, esconde e marca infantil)
CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,                  -- group-title normalizado
  name TEXT NOT NULL,
  kids INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);

-- canais importados (um por entrada de lista)
CREATE TABLE channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  entry_key TEXT NOT NULL,                   -- identidade estável dentro da lista
  hash TEXT NOT NULL,                        -- resumo dos dados importados (detecta mudança)
  name TEXT NOT NULL,
  tvg_id TEXT,
  tvg_name TEXT,
  logo TEXT,
  group_title TEXT,
  category_id INTEGER REFERENCES categories(id),
  country TEXT,
  language TEXT,
  url TEXT NOT NULL,
  user_agent TEXT,
  referrer TEXT,
  attrs TEXT,                                -- JSON com os atributos originais do #EXTINF
  tags TEXT,                                 -- JSON: sugestões (adulto, tv-paga, http)
  status TEXT NOT NULL DEFAULT 'pending',    -- pending | approved | blocked | hidden
  adult INTEGER NOT NULL DEFAULT 0,          -- decidido pelo administrador (começa com a sugestão)
  name_override TEXT,
  logo_override TEXT,
  category_override INTEGER REFERENCES categories(id),
  url_override TEXT,
  missing INTEGER NOT NULL DEFAULT 0,        -- 1 = sumiu da lista na última importação
  dup_key TEXT,                              -- tvg-id ou nome normalizado (possíveis duplicados entre listas)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_id, entry_key)
);
CREATE INDEX channels_status ON channels (status, missing);
CREATE INDEX channels_category ON channels (category_id);
CREATE INDEX channels_dup ON channels (dup_key);

-- fila de importação (M3U e XMLTV), uma etapa por execução do Worker
CREATE TABLE import_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                        -- m3u | epg
  source_id INTEGER NOT NULL,
  reason TEXT,                               -- manual | agendada | nova
  state TEXT NOT NULL DEFAULT 'queued',      -- queued | fetch | parse | finalize | done | failed
  cursor INTEGER NOT NULL DEFAULT 0,
  parts INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,       -- tentativas da etapa atual (3 mortas = falha)
  lease_until INTEGER,                       -- etapa em andamento até este instante (ms)
  data TEXT,                                 -- JSON com o estado da etapa
  stats TEXT,                                -- JSON com contadores
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
CREATE INDEX import_jobs_state ON import_jobs (state);

-- chaves vistas em cada lote (para descobrir os canais que saíram da lista)
CREATE TABLE import_seen (
  job_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  keys TEXT NOT NULL,                        -- JSON array de entry_key
  PRIMARY KEY (job_id, seq)
);

-- erros de importação (entradas sem link válido, listas que falharam)
CREATE TABLE import_errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER,
  source_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'm3u',
  line INTEGER,
  name TEXT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX import_errors_source ON import_errors (kind, source_id);

-- guias XMLTV cadastrados
CREATE TABLE epg_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_import_at TEXT,
  last_ok_at TEXT,
  last_status TEXT,
  last_error TEXT,
  channels INTEGER NOT NULL DEFAULT 0,       -- canais do catálogo com guia
  programmes INTEGER NOT NULL DEFAULT 0
);

-- programação: uma linha por canal do catálogo (JSON com a janela de -3 h a +30 h)
CREATE TABLE epg_programs (
  channel_id INTEGER PRIMARY KEY,
  epg_source_id INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- programas lidos durante a importação, antes de juntar por canal
CREATE TABLE epg_staging (
  job_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,                        -- JSON { canalDoGuia: [programas] }
  PRIMARY KEY (job_id, seq)
);

-- tentativas erradas do código da casa, por IP (resumo)
CREATE TABLE login_attempts (
  ip TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

-- registro das ações do administrador (sem senhas, tokens ou links completos)
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT,
  action TEXT NOT NULL,
  detail TEXT
);
