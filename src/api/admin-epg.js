// Guias de programação (XMLTV) cadastrados pelo administrador.
import { json, readJson, HttpError } from '../lib/http.js';
import { checkPublicUrl, maskUrl } from '../lib/urls.js';
import { audit } from '../lib/audit.js';
import { setSetting } from '../lib/settings.js';
import { enqueueEpg, publishEpg } from '../importer/epg-jobs.js';

async function guideOr404(env, id) {
  const g = await env.DB.prepare('SELECT * FROM epg_sources WHERE id = ?').bind(+id).first();
  if (!g) throw new HttpError(404, 'Guia não encontrado.');
  return g;
}
function clean(body) {
  const out = {};
  if (body.name !== undefined) {
    out.name = String(body.name || '').trim().slice(0, 80);
    if (!out.name) throw new HttpError(400, 'Dê um nome para o guia.');
  }
  if (body.url !== undefined) {
    const c = checkPublicUrl(body.url);
    if (!c.ok) throw new HttpError(400, 'Link recusado: ' + c.reason + '.');
    out.url = c.url;
  }
  return out;
}

export async function listGuides(request, env) {
  const { results } = await env.DB.prepare(`SELECT g.*, (SELECT state FROM import_jobs j WHERE j.kind = 'epg' AND j.source_id = g.id ORDER BY j.id DESC LIMIT 1) AS job_state
    FROM epg_sources g ORDER BY g.name COLLATE NOCASE`).all();
  return json({ sources: results });
}

export async function createGuide(request, env, ctx, p, url, admin) {
  const b = clean(await readJson(request));
  if (!b.name || !b.url) throw new HttpError(400, 'Informe o nome e o link do guia.');
  const row = await env.DB.prepare('INSERT INTO epg_sources (name, url) VALUES (?, ?) RETURNING id').bind(b.name, b.url).first();
  await enqueueEpg(env, row.id, 'nova');
  await audit(env, admin.email, 'guia adicionado', `${b.name} (${maskUrl(b.url)})`);
  return json({ id: row.id }, 201);
}

export async function patchGuide(request, env, ctx, [id], url, admin) {
  const g = await guideOr404(env, id);
  const raw = await readJson(request);
  const b = clean(raw);
  const sets = [], vals = [];
  let reimport = false, republish = false;
  if (b.name) { sets.push('name = ?'); vals.push(b.name); }
  if (b.url && b.url !== g.url) { sets.push('url = ?'); vals.push(b.url); reimport = true; }
  if (raw.active !== undefined && (raw.active ? 1 : 0) !== g.active) { sets.push('active = ?'); vals.push(raw.active ? 1 : 0); republish = true; reimport = !!raw.active; }
  if (sets.length) await env.DB.prepare(`UPDATE epg_sources SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...vals, g.id).run();
  if (reimport) await enqueueEpg(env, g.id, 'manual');
  if (republish) { await publishEpg(env); await setSetting(env, 'catalog_dirty', 1); }
  await audit(env, admin.email, 'guia editado', `${g.name}: ${Object.keys(raw).join(', ')}`);
  return json({ ok: true });
}

export async function deleteGuide(request, env, ctx, [id], url, admin) {
  const g = await guideOr404(env, id);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM epg_programs WHERE epg_source_id = ?').bind(g.id),
    env.DB.prepare("DELETE FROM import_jobs WHERE kind = 'epg' AND source_id = ?").bind(g.id),
    env.DB.prepare('DELETE FROM epg_sources WHERE id = ?').bind(g.id),
  ]);
  await publishEpg(env);
  await setSetting(env, 'catalog_dirty', 1);
  await audit(env, admin.email, 'guia removido', g.name);
  return json({ ok: true });
}

export async function refreshGuide(request, env, ctx, [id], url, admin) {
  const g = await guideOr404(env, id);
  const jobId = await enqueueEpg(env, g.id, 'manual');
  await audit(env, admin.email, 'atualizar guia agora', g.name);
  return json({ jobId }, 202);
}
