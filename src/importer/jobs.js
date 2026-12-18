// Fila de importação: cada chamada de runNextStep faz UMA etapa curta (limite de 10 ms de CPU no plano grátis).
//   m3u: fetch (baixa e guarda em partes no KV) → parse (até 200 entradas por etapa) → finalize
//   epg: veja epg-jobs.js
import { parseM3UChunk, parseM3UHeader, entryKey, entryHash, normName } from './m3u.js';
import { suggestTags } from './classify.js';
import { fnv1a } from '../lib/crypto.js';
import { maskUrl } from '../lib/urls.js';
import { getSetting, setSettingStmt } from '../lib/settings.js';
import { epgStep } from './epg-jobs.js';

export const ENTRIES_PER_STEP = 200;
export const PART_CHARS = 256 * 1024;
export const MAX_LIST_BYTES = 5 * 1024 * 1024;
export const MAX_ATTEMPTS = 3;
export const LEASE_MS = 60 * 1000;
const MAX_ERRORS_PER_JOB = 200;
const RAW_TTL = 2 * 24 * 3600;
export const UA = 'FamiliaTV/2.0 (player da casa)';

const ACTIVE = "('queued','fetch','parse','finalize')";
const sqlNow = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

/** Põe a fonte na fila (se já não houver uma importação dela em andamento). */
export async function enqueueImport(env, sourceId, reason = 'manual', kind = 'm3u') {
  const busy = await env.DB.prepare(`SELECT id FROM import_jobs WHERE kind = ? AND source_id = ? AND state IN ${ACTIVE}`).bind(kind, sourceId).first();
  if (busy) return busy.id;
  const r = await env.DB.prepare('INSERT INTO import_jobs (kind, source_id, reason) VALUES (?, ?, ?) RETURNING id').bind(kind, sourceId, reason).first();
  return r.id;
}

/** Enfileira as fontes ativas cuja última importação passou do intervalo configurado. */
export async function scheduleDue(env) {
  const hours = Math.max(1, +(await getSetting(env, 'update_hours', '24')) || 24);
  const { results } = await env.DB.prepare(
    `SELECT id FROM sources WHERE active = 1 AND (last_import_at IS NULL OR last_import_at < datetime('now', ?))
       AND id NOT IN (SELECT source_id FROM import_jobs WHERE kind = 'm3u' AND state IN ${ACTIVE})`,
  ).bind(`-${hours} hours`).all();
  for (const s of results) await enqueueImport(env, s.id, 'agendada');
  return results.length;
}

/** Faz uma etapa do trabalho mais antigo da fila. */
export async function runNextStep(env, { now = Date.now() } = {}) {
  const job = await env.DB.prepare(`SELECT * FROM import_jobs WHERE state IN ${ACTIVE} ORDER BY id LIMIT 1`).first();
  if (!job) return { did: 'idle' };
  if (job.lease_until && job.lease_until > now) return { did: 'busy', jobId: job.id };
  if (job.attempts >= MAX_ATTEMPTS) {
    await failJob(env, job, 'A etapa não terminou em ' + MAX_ATTEMPTS + ' tentativas (provável limite de processamento do plano grátis da Cloudflare). Se a lista for muito grande, divida em listas menores.');
    return { did: 'failed', jobId: job.id };
  }
  // reserva a etapa (evita que o cron e o painel façam a mesma etapa ao mesmo tempo)
  const lease = await env.DB.prepare('UPDATE import_jobs SET attempts = attempts + 1, lease_until = ? WHERE id = ? AND attempts = ? AND (lease_until IS NULL OR lease_until <= ?)')
    .bind(now + LEASE_MS, job.id, job.attempts, now).run();
  if (!lease.meta.changes) return { did: 'busy', jobId: job.id };

  const state = job.state === 'queued' ? 'fetch' : job.state;
  try {
    if (job.kind === 'epg') return await epgStep(env, { ...job, state }, { now, failJob });
    if (state === 'fetch') return await stepFetch(env, job);
    if (state === 'parse') return await stepParse(env, job);
    return await stepFinalize(env, job);
  } catch (err) {
    if (err && err.userMessage) {
      await failJob(env, job, err.userMessage);
      return { did: 'failed', jobId: job.id };
    }
    // erro inesperado: libera para tentar de novo (conta tentativa)
    await env.DB.prepare('UPDATE import_jobs SET lease_until = NULL, error = ? WHERE id = ?').bind(String(err && err.message || err).slice(0, 300), job.id).run();
    throw err;
  }
}

export function userError(message) {
  const e = new Error(message);
  e.userMessage = message;
  return e;
}

export async function failJob(env, job, message) {
  const stmts = [
    env.DB.prepare("UPDATE import_jobs SET state = 'failed', error = ?, lease_until = NULL, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").bind(message, job.id),
    env.DB.prepare('DELETE FROM import_seen WHERE job_id = ?').bind(job.id),
    env.DB.prepare('DELETE FROM epg_staging WHERE job_id = ?').bind(job.id),
  ];
  const table = job.kind === 'epg' ? 'epg_sources' : 'sources';
  stmts.push(env.DB.prepare(`UPDATE ${table} SET last_import_at = datetime('now'), last_status = 'failed', last_error = ? WHERE id = ?`).bind(message, job.source_id));
  stmts.push(env.DB.prepare('INSERT INTO import_errors (job_id, source_id, kind, reason) VALUES (?, ?, ?, ?)').bind(job.id, job.source_id, job.kind, message));
  await env.DB.batch(stmts);
}

/** Baixa o corpo com limite de tamanho; devolve texto. */
export async function fetchText(url, maxBytes, timeoutMs = 60000) {
  let res;
  try {
    res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw userError('Não deu para abrir o link (' + (err && err.name === 'TimeoutError' ? 'demorou demais' : 'falha de rede') + ').');
  }
  if (!res.ok) throw userError('O link respondeu HTTP ' + res.status + '.');
  const len = +(res.headers.get('content-length') || 0);
  if (len > maxBytes) throw userError('O arquivo passa de ' + Math.round(maxBytes / 1048576) + ' MB.');
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { reader.cancel().catch(() => {}); throw userError('O arquivo passa de ' + Math.round(maxBytes / 1048576) + ' MB.'); }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return new TextDecoder('utf-8').decode(buf);
}

export function looksLikeM3U(text) {
  const head = text.slice(0, 4096).replace(/^\uFEFF/, '').trimStart();
  return /^#EXTM3U/i.test(head) || /#EXTINF/i.test(head);
}

/** Corta o texto em partes de ~PART_CHARS terminando em fim de linha. */
export function splitParts(text, size = PART_CHARS) {
  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end);
      end = nl > start ? nl + 1 : end;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

async function stepFetch(env, job) {
  const src = await env.DB.prepare('SELECT * FROM sources WHERE id = ?').bind(job.source_id).first();
  if (!src) throw userError('A fonte foi removida.');
  let text;
  if (src.kind === 'file') {
    text = await env.KV.get('file:' + src.id);
    if (text == null) throw userError('O arquivo da lista não está mais guardado. Envie de novo.');
  } else {
    text = await fetchText(src.url, MAX_LIST_BYTES);
  }
  if (!looksLikeM3U(text)) throw userError('O link não parece uma lista M3U (sem #EXTM3U/#EXTINF).');
  const hint = parseM3UHeader(text).tvgUrls.slice(0, 5);
  const parts = splitParts(text);
  for (let i = 0; i < parts.length; i++) await env.KV.put(`raw:${job.id}:${i}`, parts[i], { expirationTtl: RAW_TTL });
  const data = { part: 0, pos: 0, line: 1, seen: {}, urls: [], seq: 0 };
  const stats = { entries: 0, valid: 0, invalid: 0, duplicates: 0, added: 0, changed: 0, errorsLogged: 0 };
  await env.DB.batch([
    env.DB.prepare("UPDATE import_jobs SET state = 'parse', parts = ?, data = ?, stats = ?, attempts = 0, lease_until = NULL, updated_at = datetime('now') WHERE id = ?")
      .bind(parts.length, JSON.stringify(data), JSON.stringify(stats), job.id),
    env.DB.prepare('UPDATE sources SET epg_hint = ? WHERE id = ?').bind(hint.length ? JSON.stringify(hint) : null, src.id),
  ]);
  return { did: 'fetch', jobId: job.id, parts: parts.length };
}

const catKey = (group) => normName(group) || 'sem-categoria';

async function stepParse(env, job) {
  const data = JSON.parse(job.data || '{}');
  const stats = JSON.parse(job.stats || '{}');
  const text = await env.KV.get(`raw:${job.id}:${data.part}`);
  if (text == null) throw userError('A cópia temporária da lista expirou. Atualize a fonte de novo.');
  const r = parseM3UChunk(text, data.pos, ENTRIES_PER_STEP, data.line);

  const seen = new Map(Object.entries(data.seen || {}));
  const urls = new Set(data.urls || []);
  const fresh = [];
  const stmts = [];
  const errStmt = (line, name, reason) => {
    if (stats.errorsLogged >= MAX_ERRORS_PER_JOB) return;
    stats.errorsLogged++;
    stmts.push(env.DB.prepare('INSERT INTO import_errors (job_id, source_id, kind, line, name, reason) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(job.id, job.source_id, 'm3u', line, String(name || '').slice(0, 120), reason));
  };
  stats.entries += r.entries.length + r.invalid.length;
  stats.invalid += r.invalid.length;
  for (const bad of r.invalid) errStmt(bad.line, bad.name, bad.reason);
  for (const e of r.entries) {
    const uh = fnv1a(e.url);
    if (urls.has(uh)) { stats.duplicates++; errStmt(e.line, e.name, 'link repetido na lista (ficou o primeiro)'); continue; }
    urls.add(uh);
    e.key = entryKey(e, seen);
    e.hash = entryHash(e);
    fresh.push(e);
  }
  stats.valid += fresh.length;

  // categorias novas e ids
  const keys = [...new Set(fresh.map((e) => catKey(e.group)))];
  const catIds = new Map();
  if (keys.length) {
    const names = new Map(fresh.map((e) => [catKey(e.group), (e.group || 'Sem categoria').slice(0, 80)]));
    await env.DB.batch(keys.map((k) => env.DB.prepare('INSERT OR IGNORE INTO categories (key, name) VALUES (?, ?)').bind(k, names.get(k))));
    const { results } = await env.DB.prepare('SELECT id, key FROM categories WHERE key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).all();
    for (const c of results) catIds.set(c.key, c.id);
  }

  // o que já existe desta fonte
  const existing = new Map();
  if (fresh.length) {
    const { results } = await env.DB.prepare('SELECT id, entry_key, hash, missing FROM channels WHERE source_id = ? AND entry_key IN (SELECT value FROM json_each(?))')
      .bind(job.source_id, JSON.stringify(fresh.map((e) => e.key))).all();
    for (const row of results) existing.set(row.entry_key, row);
  }
  for (const e of fresh) {
    const old = existing.get(e.key);
    const tags = suggestTags(e);
    const vals = [e.name.slice(0, 200), e.tvgId || null, e.tvgName || null, e.logo || null, e.group || null, catIds.get(catKey(e.group)) || null,
      e.country || null, e.language || null, e.url, e.userAgent || null, e.referrer || null, JSON.stringify(e.attrs), JSON.stringify(tags), e.hash];
    if (!old) {
      stats.added++;
      const dup = (e.tvgId ? 'i:' + e.tvgId.toLowerCase() : 'n:' + normName(e.name)).slice(0, 200);
      stmts.push(env.DB.prepare(`INSERT INTO channels (source_id, entry_key, name, tvg_id, tvg_name, logo, group_title, category_id, country, language, url, user_agent, referrer, attrs, tags, hash, adult, dup_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(job.source_id, e.key, ...vals, tags.includes('adulto') ? 1 : 0, dup));
    } else if (old.hash !== e.hash) {
      stats.changed++;
      stmts.push(env.DB.prepare(`UPDATE channels SET name = ?, tvg_id = ?, tvg_name = ?, logo = ?, group_title = ?, category_id = ?, country = ?, language = ?, url = ?,
        user_agent = ?, referrer = ?, attrs = ?, tags = ?, hash = ?, missing = 0, updated_at = datetime('now'),
        health = CASE WHEN url IS ? THEN health END, health_at = CASE WHEN url IS ? THEN health_at END,
        health_detail = CASE WHEN url IS ? THEN health_detail END, health_404 = CASE WHEN url IS ? THEN health_404 ELSE 0 END
        WHERE id = ?`).bind(...vals, e.url, e.url, e.url, e.url, old.id)); // link novo: a saúde antiga não vale mais
    } else if (old.missing) {
      stmts.push(env.DB.prepare("UPDATE channels SET missing = 0, updated_at = datetime('now') WHERE id = ?").bind(old.id));
    }
  }
  if (fresh.length) {
    stmts.push(env.DB.prepare('INSERT INTO import_seen (job_id, seq, keys) VALUES (?, ?, ?)').bind(job.id, data.seq, JSON.stringify(fresh.map((e) => e.key))));
    data.seq++;
  }

  // próxima posição
  if (r.done) { data.part++; data.pos = 0; } else data.pos = r.nextPos;
  data.line = r.nextLine;
  data.seen = Object.fromEntries(seen);
  data.urls = [...urls];
  const next = data.part >= job.parts ? 'finalize' : 'parse';
  stmts.push(env.DB.prepare("UPDATE import_jobs SET state = ?, data = ?, stats = ?, attempts = 0, lease_until = NULL, updated_at = datetime('now') WHERE id = ?")
    .bind(next, JSON.stringify(data), JSON.stringify(stats), job.id));
  await env.DB.batch(stmts);
  return { did: 'parse', jobId: job.id, entries: fresh.length };
}

async function stepFinalize(env, job) {
  const stats = JSON.parse(job.stats || '{}');
  const src = await env.DB.prepare('SELECT * FROM sources WHERE id = ?').bind(job.source_id).first();
  if (!src) throw userError('A fonte foi removida.');
  const { results: seenRows } = await env.DB.prepare('SELECT keys FROM import_seen WHERE job_id = ?').bind(job.id).all();
  const seen = new Set();
  for (const r of seenRows) for (const k of JSON.parse(r.keys)) seen.add(k);
  if (!seen.size) throw userError('A lista não tem nenhum canal com link válido.');

  let status = 'ok', warning = null, removedIds = [];
  const prev = src.channels || 0;
  if (prev > 0 && seen.size < prev * 0.5) {
    status = 'warning';
    warning = `A lista veio com ${seen.size} canais, menos da metade dos ${prev} anteriores. Nenhum canal foi tirado; confira o link.`;
  } else {
    const { results } = await env.DB.prepare('SELECT id, entry_key FROM channels WHERE source_id = ? AND missing = 0').bind(job.source_id).all();
    removedIds = results.filter((r) => !seen.has(r.entry_key)).map((r) => r.id);
  }
  const stmts = [];
  if (removedIds.length) {
    stmts.push(env.DB.prepare("UPDATE channels SET missing = 1, updated_at = datetime('now') WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(removedIds)));
  }
  stmts.push(
    env.DB.prepare(`UPDATE sources SET last_import_at = datetime('now'), last_ok_at = datetime('now'), last_status = ?, last_error = ?,
      entries = ?, channels = ?, invalid = ?, duplicates = ?, added = ?, changed = ?, removed = ? WHERE id = ?`)
      .bind(status, warning, stats.entries || 0, status === 'warning' ? prev : seen.size, stats.invalid || 0, stats.duplicates || 0,
        stats.added || 0, stats.changed || 0, removedIds.length, job.source_id),
    env.DB.prepare('DELETE FROM import_seen WHERE job_id = ?').bind(job.id),
    env.DB.prepare("DELETE FROM import_errors WHERE kind = 'm3u' AND source_id = ? AND (job_id IS NULL OR job_id <> ?)").bind(job.source_id, job.id),
    env.DB.prepare("UPDATE import_jobs SET state = 'done', attempts = 0, lease_until = NULL, stats = ?, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")
      .bind(JSON.stringify({ ...stats, removed: removedIds.length, channels: seen.size, warning }), job.id),
    setSettingStmt(env, 'catalog_dirty', 1),
  );
  await env.DB.batch(stmts);
  return { did: 'finalize', jobId: job.id, status };
}

export { sqlNow, maskUrl };
