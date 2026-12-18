-- Saúde dos canais: resultado do último teste da playlist (o vídeo nunca é baixado).
ALTER TABLE channels ADD COLUMN health TEXT;                         -- null = nunca testado; ok | http | login | forbidden | expired | notfound | down | cors | timeout | format
ALTER TABLE channels ADD COLUMN health_at TEXT;                      -- data do último teste (UTC)
ALTER TABLE channels ADD COLUMN health_detail TEXT;                  -- detalhe curto (ex.: HTTP 403)
ALTER TABLE channels ADD COLUMN health_404 INTEGER NOT NULL DEFAULT 0; -- 404 seguidos; 2 ou mais tira da TV
CREATE INDEX channels_health ON channels (status, health_at);
