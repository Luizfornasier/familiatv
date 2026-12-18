// Gerenciamento de fontes (listas M3U) e da fila de importação.
import { json, fail, readJson, HttpError } from '../lib/http.js';
import { checkPublicUrl, maskUrl } from '../lib/urls.js';
import { audit } from '../lib/audit.js';
import { setSetting } from '../lib/settings.js';
import { enqueueImport, runNextStep, looksLikeM3U, MAX_LIST_BYTES } from '../importer/jobs.js';

function cleanName(name) {
  const n = String(name == null ? '' : name).trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!n) throw new HttpError(400, 'Dê um nome para a fonte.');
  return n;
}
function cleanUrl(url) {
  const c = checkPublicUrl(url);
  if (!c.ok) throw new HttpError(400, 'Link recusado: ' + c.reason + '.');
  return c.url;
}
async function sourceOr404(env, id) {
  const s = await env.DB.prepare('SELECT * FROM sources WHERE id = ?').bind(+id).first();
  if (!s) throw new HttpError(404, 'Fonte não encontrada.');
  return s;
}

const SOURCE_COLS = `s.id, s.name, s.kind, s.url, s.active, s.created_at, s.updated_at, s.last_import_at, s.last_ok_at, s.last_status, s.last_error,
  s.entries, s.channels, s.invalid, s.duplicates, s.added, s.changed, s.removed, s.epg_hint`;

export async function listSources(request, env) {
  const { results } = await env.DB.prepare(`SELECT ${SOURCE_COLS},
      (SELECT COUNT(*) FROM channels c WHERE c.source_id = s.id AND c.status = 'approved' AND c.missing = 0) AS approved,
      (SELECT COUNT(*) FROM channels c WHERE c.source_id = s.id AND c.status = 'pending' AND c.missing = 0) AS pending,
      (SELECT COUNT(*) FROM channels c WHERE c.source_id = s.id AND c.health = 'expired' AND c.status <> 'blocked' AND c.missing = 0) AS expired,
      (SELECT state FROM import_jobs j WHERE j.kind = 'm3u' AND j.source_id = s.id ORDER BY j.id DESC LIMIT 1) AS job_state
    FROM sources s ORDER BY s.name COLLATE NOCASE`).all();
  return json({ sources: results.map((s) => ({ ...s, epg_hint: s.epg_hint ? JSON.parse(s.epg_hint) : [] })) });
}

export async function createSource(request, env, ctx, params, url, admin) {
  const body = await readJson(request);
  const name = cleanName(body.name);
  const link = cleanUrl(body.url);
  const row = await env.DB.prepare("INSERT INTO sources (name, kind, url) VALUES (?, 'url', ?) RETURNING id").bind(name, link).first();
  await enqueueImport(env, row.id, 'nova');
  await audit(env, admin.email, 'fonte adicionada', `${name} (${maskUrl(link)})`);
  return json({ id: row.id }, 201);
}

export async function uploadSource(request, env, ctx, params, url, admin) {
  const body = await readJson(request, MAX_LIST_BYTES + 64 * 1024);
  const text = String(body.text || '');
  if (!looksLikeM3U(text)) throw new HttpError(400, 'O arquivo não parece uma lista M3U (sem #EXTM3U/#EXTINF).');
  let id = body.id ? +body.id : null;
  if (id) {
    const s = await sourceOr404(env, id);
    if (s.kind !== 'file') throw new HttpError(400, 'Esta fonte usa link, não arquivo.');
    await env.DB.prepare("UPDATE sources SET updated_at = datetime('now') WHERE id = ?").bind(id).run();
  } else {
    const name = cleanName(body.name);
    id = (await env.DB.prepare("INSERT INTO sources (name, kind) VALUES (?, 'file') RETURNING id").bind(name).first()).id;
  }
  await env.KV.put('file:' + id, text);
  await enqueueImport(env, id, body.id ? 'manual' : 'nova');
  await audit(env, admin.email, 'lista enviada por arquivo', `fonte ${id}, ${Math.round(text.length / 1024)} KB`);
  return json({ id }, body.id ? 200 : 201);
}

export async function patchSource(request, env, ctx, [id], url, admin) {
  const s = await sourceOr404(env, id);
  const body = await readJson(request);
  const sets = [], vals = [], notes = [];
  let reimport = false, dirty = false;
  if (body.name !== undefined) { sets.push('name = ?'); vals.push(cleanName(body.name)); notes.push('nome'); }
  if (body.url !== undefined) {
    if (s.kind !== 'url') throw new HttpError(400, 'Fonte de arquivo: envie o arquivo de novo.');
    const link = cleanUrl(body.url);
    if (link !== s.url) { sets.push('url = ?'); vals.push(link); reimport = true; notes.push('link → ' + maskUrl(link)); }
  }
  if (body.active !== undefined) {
    const on = body.active ? 1 : 0;
    if (on !== s.active) { sets.push('active = ?'); vals.push(on); dirty = true; notes.push(on ? 'ativada' : 'desativada'); if (on) reimport = true; }
  }
  if (body.accept_shrink) { sets.push('channels = 0'); reimport = true; notes.push('aceitou lista menor'); }
  if (sets.length) {
    await env.DB.prepare(`UPDATE sources SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...vals, s.id).run();
  }
  if (reimport) await enqueueImport(env, s.id, 'manual');
  if (dirty) await setSetting(env, 'catalog_dirty', 1);
  if (notes.length) await audit(env, admin.email, 'fonte editada', `${s.name}: ${notes.join(', ')}`);
  return json({ ok: true, reimport });
}

export async function deleteSource(request, env, ctx, [id], url, admin) {
  const s = await sourceOr404(env, id);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM channels WHERE source_id = ?').bind(s.id),
    env.DB.prepare("DELETE FROM import_jobs WHERE kind = 'm3u' AND source_id = ?").bind(s.id),
    env.DB.prepare("DELETE FROM import_errors WHERE kind = 'm3u' AND source_id = ?").bind(s.id),
    env.DB.prepare('DELETE FROM sources WHERE id = ?').bind(s.id),
  ]);
  if (s.kind === 'file') await env.KV.delete('file:' + s.id);
  await setSetting(env, 'catalog_dirty', 1);
  await audit(env, admin.email, 'fonte removida', s.name);
  return json({ ok: true });
}

export async function refreshSource(request, env, ctx, [id], url, admin) {
  const s = await sourceOr404(env, id);
  const jobId = await enqueueImport(env, s.id, 'manual');
  await audit(env, admin.email, 'atualizar agora', s.name);
  return json({ jobId }, 202);
}

export async function sourceErrors(request, env, ctx, [id]) {
  await sourceOr404(env, id);
  const { results } = await env.DB.prepare("SELECT line, name, reason, created_at FROM import_errors WHERE kind = 'm3u' AND source_id = ? ORDER BY id LIMIT 500").bind(+id).all();
  return json({ errors: results });
}

export async function listJobs(request, env) {
  const { results } = await env.DB.prepare(`SELECT j.id, j.kind, j.source_id, j.reason, j.state, j.parts, j.data, j.stats, j.error, j.created_at, j.finished_at,
      CASE j.kind WHEN 'epg' THEN (SELECT name FROM epg_sources e WHERE e.id = j.source_id) ELSE (SELECT name FROM sources s WHERE s.id = j.source_id) END AS source_name
    FROM import_jobs j ORDER BY j.id DESC LIMIT 40`).all();
  return json({
    jobs: results.map(({ data, stats, ...j }) => {
      const d = data ? JSON.parse(data) : {};
      return { ...j, stats: stats ? JSON.parse(stats) : null, progress: j.parts ? Math.min(1, (d.part || 0) / j.parts) : 0 };
    }),
  });
}

export async function tickJobs(request, env) {
  const r = await runNextStep(env);
  return json(r);
}

export { fail };
