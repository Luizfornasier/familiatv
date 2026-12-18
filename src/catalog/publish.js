// Publicação: monta o JSON dos canais aprovados e grava numa única chave do KV.
// A família só vê o que foi publicado; importações com problema nunca chegam aqui.
import { getSettings, setSettingStmt } from '../lib/settings.js';

export const PUBLISH_MIN_INTERVAL_MS = 2 * 60 * 1000;

export async function buildCatalog(env) {
  const { results } = await env.DB.prepare(`
    SELECT c.id, COALESCE(NULLIF(c.name_override, ''), c.name) AS name, COALESCE(NULLIF(c.logo_override, ''), c.logo) AS logo,
           COALESCE(c.category_override, c.category_id) AS cat, c.country, c.language, c.adult, c.tvg_id,
           COALESCE(NULLIF(c.url_override, ''), c.url) AS url, c.user_agent, c.referrer, c.health
      FROM channels c
      JOIN sources s ON s.id = c.source_id AND s.active = 1
      LEFT JOIN categories k ON k.id = COALESCE(c.category_override, c.category_id)
     WHERE c.status = 'approved' AND c.missing = 0 AND c.health_404 < 2 AND COALESCE(k.hidden, 0) = 0
     ORDER BY COALESCE(k.sort, 0), k.name COLLATE NOCASE, name COLLATE NOCASE, c.id`).all();

  const seenUrl = new Set();
  const channels = [];
  for (const r of results) {
    if (seenUrl.has(r.url)) continue; // mesmo link em duas listas: fica o primeiro
    seenUrl.add(r.url);
    const stream = { url: r.url };
    if (r.user_agent) stream.ua = r.user_agent;
    if (r.referrer) stream.ref = r.referrer;
    const ch = { id: r.id, name: r.name, logo: r.logo || null, cat: r.cat || null, adult: !!r.adult, streams: [stream] };
    if (r.country) ch.country = r.country;
    if (r.language) ch.lang = r.language;
    if (r.tvg_id) ch.tvg = r.tvg_id;
    if (r.health && r.health !== 'ok') ch.health = r.health; // aviso na TV; o player ainda tenta
    channels.push(ch);
  }

  const usedCats = new Set(channels.map((c) => c.cat).filter(Boolean));
  const { results: cats } = await env.DB.prepare('SELECT id, name, kids, sort FROM categories WHERE hidden = 0 ORDER BY sort, name COLLATE NOCASE').all();
  const categories = cats.filter((c) => usedCats.has(c.id)).map((c) => ({ id: c.id, name: c.name, kids: !!c.kids }));

  const count = (key) => {
    const m = new Map();
    for (const c of channels) if (c[key]) m.set(c[key], (m.get(c[key]) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([code, n]) => ({ code, n }));
  };
  const epg = await env.DB.prepare('SELECT COUNT(*) AS n FROM epg_programs p JOIN epg_sources e ON e.id = p.epg_source_id AND e.active = 1').first();

  const s = await getSettings(env, ['catalog_version']);
  return {
    version: (+s.catalog_version || 0) + 1,
    generatedAt: new Date().toISOString(),
    categories,
    countries: count('country'),
    languages: count('lang'),
    channels,
    epg: !!(epg && epg.n),
  };
}

export async function publishCatalog(env) {
  const cat = await buildCatalog(env);
  await env.KV.put('catalog', JSON.stringify(cat));
  await env.DB.batch([
    setSettingStmt(env, 'catalog_version', cat.version),
    setSettingStmt(env, 'catalog_dirty', 0),
    setSettingStmt(env, 'last_publish_at', Date.now()),
    setSettingStmt(env, 'published_count', cat.channels.length),
  ]);
  return { count: cat.channels.length, version: cat.version };
}

export function markDirtyStmt(env) {
  return setSettingStmt(env, 'catalog_dirty', 1);
}

/** Usado pelo cron: publica se houve mudança e já passou o intervalo mínimo (poupa gravações no KV). */
export async function publishIfDirty(env, now = Date.now()) {
  const s = await getSettings(env, ['catalog_dirty', 'last_publish_at']);
  if (s.catalog_dirty !== '1') return null;
  if (s.last_publish_at && now - +s.last_publish_at < PUBLISH_MIN_INTERVAL_MS) return null;
  return publishCatalog(env);
}
