// Importação de guias XMLTV em etapas curtas:
//   fetch: descobre se o servidor aceita pedaços (Range); se não aceitar (ou for .gz), baixa e guarda em partes no KV
//   parse: lê um pedaço, liga os canais do guia aos canais aprovados e guarda os programas numa área temporária
//   finalize: junta por canal, grava epg_programs e publica o guia no KV
import { parseXmltvChunk } from './xmltv.js';
import { normName } from './m3u.js';
import { getSetting, setSettingStmt } from '../lib/settings.js';
import { UA } from './jobs.js';

export const DEFAULT_CHUNK = 512 * 1024;
export const MAX_GUIDE_BYTES = 30 * 1024 * 1024;
const RAW_TTL = 2 * 24 * 3600;
const ACTIVE = "('queued','fetch','parse','finalize')";

const chunkSize = (env) => Math.max(200, +(env.EPG_CHUNK_BYTES || DEFAULT_CHUNK));
const userError = (msg) => Object.assign(new Error(msg), { userMessage: msg });
const nameKey = (s) => normName(s).replace(/\s+(hd|sd|fhd|uhd|4k|720p|1080p)$/, '');

async function enqueueEpg(env, sourceId, reason) {
  const busy = await env.DB.prepare(`SELECT id FROM import_jobs WHERE kind = 'epg' AND source_id = ? AND state IN ${ACTIVE}`).bind(sourceId).first();
  if (busy) return busy.id;
  return (await env.DB.prepare("INSERT INTO import_jobs (kind, source_id, reason) VALUES ('epg', ?, ?) RETURNING id").bind(sourceId, reason).first()).id;
}
export { enqueueEpg };

export async function scheduleEpgDue(env) {
  const hours = Math.max(1, +(await getSetting(env, 'epg_update_hours', '12')) || 12);
  const { results } = await env.DB.prepare(
    `SELECT id FROM epg_sources WHERE active = 1 AND (last_import_at IS NULL OR last_import_at < datetime('now', ?))
       AND id NOT IN (SELECT source_id FROM import_jobs WHERE kind = 'epg' AND state IN ${ACTIVE})`,
  ).bind(`-${hours} hours`).all();
  for (const s of results) await enqueueEpg(env, s.id, 'agendada');
}

async function done(env, job, state, data, extra = []) {
  await env.DB.batch([
    ...extra,
    env.DB.prepare("UPDATE import_jobs SET state = ?, data = ?, attempts = 0, lease_until = NULL, updated_at = datetime('now') WHERE id = ?")
      .bind(state, JSON.stringify(data), job.id),
  ]);
}

async function readAllText(res, gz) {
  let stream = res.body;
  if (gz) stream = stream.pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    total += value.length;
    if (total > MAX_GUIDE_BYTES) { reader.cancel().catch(() => {}); throw userError('O guia passa de 30 MB. Use um guia menor (só do seu país).'); }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return new TextDecoder().decode(buf);
}

function splitText(text, size) {
  const parts = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

async function stepFetch(env, job) {
  const src = await env.DB.prepare('SELECT * FROM epg_sources WHERE id = ?').bind(job.source_id).first();
  if (!src) throw userError('O guia foi removido.');
  const size = chunkSize(env);
  const nowS = Math.floor(Date.now() / 1000);
  const base = { from: nowS - 3 * 3600, to: nowS + 30 * 3600, rest: '', carry: '', seq: 0, map: {}, programmes: 0 };
  const get = (headers = {}) => fetch(src.url, { headers: { 'user-agent': UA, ...headers }, redirect: 'follow', signal: AbortSignal.timeout(90000) })
    .catch((err) => { throw userError('Não deu para abrir o link do guia (' + (err && err.name === 'TimeoutError' ? 'demorou demais' : 'falha de rede') + ').'); });

  const res = await get({ range: `bytes=0-${size - 1}` });
  if (!res.ok) throw userError('O link do guia respondeu HTTP ' + res.status + '.');
  const total = res.status === 206 ? +((res.headers.get('content-range') || '').split('/')[1] || 0) : 0;
  if (res.status === 206 && total > 0) {
    const head = new Uint8Array(await res.arrayBuffer());
    const gz = head[0] === 0x1f && head[1] === 0x8b;
    if (!gz) {
      if (!/<tv[\s>]/i.test(new TextDecoder().decode(head.slice(0, 8192)))) throw userError('O link não parece um guia XMLTV (sem <tv>).');
      if (total > MAX_GUIDE_BYTES) throw userError('O guia passa de 30 MB. Use um guia menor (só do seu país).');
      await done(env, job, 'parse', { ...base, mode: 'range', total, cursor: 0 });
      return { did: 'epg-fetch', jobId: job.id, mode: 'range' };
    }
  } else if (res.status === 200 && res.body) {
    // servidor sem Range: usa esta mesma resposta
    const first = await readAllTextFrom(res);
    return storeParts(env, job, base, first, size);
  }
  // .gz (ou 206 sem o tamanho total): baixa inteiro e descompacta se precisar
  if (res.body && !res.bodyUsed) res.body.cancel().catch(() => {});
  const full = await get();
  if (!full.ok) throw userError('O link do guia respondeu HTTP ' + full.status + '.');
  return storeParts(env, job, base, await readAllTextFrom(full), size);
}

async function readAllTextFrom(res) {
  // espia o começo para saber se é gzip
  const reader = res.body.getReader();
  const firstRead = await reader.read();
  const first = firstRead.value || new Uint8Array(0);
  const gz = first[0] === 0x1f && first[1] === 0x8b;
  const stream = new ReadableStream({
    start(c) { if (first.length) c.enqueue(first); if (firstRead.done) c.close(); },
    async pull(c) { const r = await reader.read(); if (r.done) c.close(); else c.enqueue(r.value); },
    cancel() { reader.cancel().catch(() => {}); },
  });
  return readAllText({ body: stream }, gz);
}

async function storeParts(env, job, base, text, size) {
  if (!/<tv[\s>]/i.test(text.slice(0, 8192))) throw userError('O link não parece um guia XMLTV (sem <tv>).');
  const parts = splitText(text, size);
  for (let i = 0; i < parts.length; i++) await env.KV.put(`epgraw:${job.id}:${i}`, parts[i], { expirationTtl: RAW_TTL });
  await done(env, job, 'parse', { ...base, mode: 'kv', parts: parts.length, part: 0 });
  return { did: 'epg-fetch', jobId: job.id, mode: 'kv' };
}

/** Canais aprovados e as chaves para ligar com o guia. */
async function wanted(env) {
  const { results } = await env.DB.prepare(`SELECT id, tvg_id, COALESCE(NULLIF(name_override, ''), name) AS name, tvg_name
    FROM channels WHERE status = 'approved' AND missing = 0`).all();
  const byId = new Map(), byName = new Map();
  const add = (m, k, id) => { if (!k) return; if (!m.has(k)) m.set(k, []); m.get(k).push(id); };
  for (const c of results) {
    add(byId, (c.tvg_id || '').toLowerCase(), c.id);
    add(byName, nameKey(c.name), c.id);
    if (c.tvg_name) add(byName, nameKey(c.tvg_name), c.id);
  }
  return { byId, byName };
}

async function stepParse(env, job) {
  const data = JSON.parse(job.data || '{}');
  let text;
  if (data.mode === 'range') {
    const size = chunkSize(env);
    const end = Math.min(data.total, data.cursor + size) - 1;
    const src = await env.DB.prepare('SELECT url FROM epg_sources WHERE id = ?').bind(job.source_id).first();
    if (!src) throw userError('O guia foi removido.');
    const res = await fetch(src.url, { headers: { 'user-agent': UA, range: `bytes=${data.cursor}-${end}` }, signal: AbortSignal.timeout(90000) })
      .catch(() => { throw userError('O link do guia parou de responder no meio da leitura.'); });
    if (res.status !== 206) throw userError('O servidor do guia parou de entregar em pedaços (HTTP ' + res.status + '). Tente de novo.');
    let bytes = new Uint8Array(await res.arrayBuffer());
    if (data.carry) bytes = concat(fromB64(data.carry), bytes);
    // corta no último '>' para não partir caracteres acentuados ao meio
    let cut = bytes.length;
    if (end + 1 < data.total) { const gt = bytes.lastIndexOf(0x3e); cut = gt === -1 ? 0 : gt + 1; }
    text = new TextDecoder().decode(bytes.subarray(0, cut));
    data.carry = cut < bytes.length ? toB64(bytes.subarray(cut)) : '';
    data.cursor = end + 1;
    data.finished = data.cursor >= data.total;
  } else {
    text = await env.KV.get(`epgraw:${job.id}:${data.part}`);
    if (text == null) throw userError('A cópia temporária do guia expirou. Atualize o guia de novo.');
    data.part++;
    data.finished = data.part >= data.parts;
  }

  const r = parseXmltvChunk(data.rest + text, data);
  data.rest = r.rest;
  if (r.channels.length) {
    const want = await wanted(env);
    for (const c of r.channels) {
      let ids = want.byId.get(c.id.toLowerCase()) || want.byId.get(c.id.split('@')[0].toLowerCase());
      if (!ids) for (const n of c.names) { ids = want.byName.get(nameKey(n)); if (ids) break; }
      if (ids) data.map[c.id] = ids;
    }
  }
  const keep = {};
  let n = 0;
  for (const p of r.programmes) {
    if (!data.map[p.ch]) continue;
    const { ch, ...rest } = p;
    (keep[ch] = keep[ch] || []).push(rest);
    n++;
  }
  const extra = [];
  if (n) {
    extra.push(env.DB.prepare('INSERT INTO epg_staging (job_id, seq, data) VALUES (?, ?, ?)').bind(job.id, data.seq, JSON.stringify(keep)));
    data.seq++;
    data.programmes += n;
  }
  await done(env, job, data.finished ? 'finalize' : 'parse', data, extra);
  return { did: 'epg-parse', jobId: job.id, programmes: n };
}

async function stepFinalize(env, job) {
  const data = JSON.parse(job.data || '{}');
  const { results } = await env.DB.prepare('SELECT data FROM epg_staging WHERE job_id = ? ORDER BY seq').bind(job.id).all();
  const perChannel = new Map();
  for (const row of results) {
    for (const [xmlId, progs] of Object.entries(JSON.parse(row.data))) {
      for (const id of data.map[xmlId] || []) {
        if (!perChannel.has(id)) perChannel.set(id, new Map());
        const m = perChannel.get(id);
        for (const p of progs) if (!m.has(p.s)) m.set(p.s, p);
      }
    }
  }
  const stmts = [env.DB.prepare('DELETE FROM epg_staging WHERE job_id = ?').bind(job.id)];
  let status = 'ok', warning = null;
  if (!perChannel.size) {
    status = 'warning';
    warning = 'Nenhum canal aprovado bateu com este guia (confira o tvg-id dos canais ou o nome). A programação anterior foi mantida.';
  } else {
    stmts.push(env.DB.prepare('DELETE FROM epg_programs WHERE epg_source_id = ?').bind(job.source_id));
    for (const [id, m] of perChannel) {
      const list = [...m.values()].sort((a, b) => a.s - b.s);
      stmts.push(env.DB.prepare("INSERT INTO epg_programs (channel_id, epg_source_id, data, updated_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(channel_id) DO UPDATE SET epg_source_id = excluded.epg_source_id, data = excluded.data, updated_at = excluded.updated_at")
        .bind(id, job.source_id, JSON.stringify(list)));
    }
  }
  stmts.push(
    env.DB.prepare(`UPDATE epg_sources SET last_import_at = datetime('now'), last_status = ?, last_error = ?,
      last_ok_at = CASE WHEN ? = 'ok' THEN datetime('now') ELSE last_ok_at END,
      channels = CASE WHEN ? = 'ok' THEN ? ELSE channels END, programmes = CASE WHEN ? = 'ok' THEN ? ELSE programmes END WHERE id = ?`)
      .bind(status, warning, status, status, perChannel.size, status, data.programmes || 0, job.source_id),
    env.DB.prepare("UPDATE import_jobs SET state = 'done', attempts = 0, lease_until = NULL, stats = ?, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")
      .bind(JSON.stringify({ channels: perChannel.size, programmes: data.programmes || 0, warning }), job.id),
    setSettingStmt(env, 'catalog_dirty', 1),
  );
  await env.DB.batch(stmts);
  await publishEpg(env);
  return { did: 'epg-finalize', jobId: job.id, status };
}

/** Grava no KV o guia de todos os canais (janela de -3 h a +30 h a partir de agora). */
export async function publishEpg(env) {
  const nowS = Math.floor(Date.now() / 1000);
  const from = nowS - 3 * 3600, to = nowS + 30 * 3600;
  const { results } = await env.DB.prepare(`SELECT p.channel_id, p.data FROM epg_programs p
    JOIN epg_sources e ON e.id = p.epg_source_id AND e.active = 1`).all();
  const programs = {};
  for (const r of results) {
    const list = JSON.parse(r.data).filter((p) => p.e > from && p.s < to);
    if (list.length) programs[r.channel_id] = list;
  }
  if (!Object.keys(programs).length) await env.KV.delete('epg');
  else await env.KV.put('epg', JSON.stringify({ generatedAt: new Date().toISOString(), programs }));
}

export async function epgStep(env, job) {
  if (job.state === 'fetch') return stepFetch(env, job);
  if (job.state === 'parse') return stepParse(env, job);
  return stepFinalize(env, job);
}

function concat(a, b) { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; }
function toB64(bytes) { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); }
function fromB64(s) { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); }
