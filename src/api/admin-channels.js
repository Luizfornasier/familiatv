// Curadoria de canais, categorias, publicação, configurações e registro.
import { json, readJson, HttpError } from '../lib/http.js';
import { audit, auditStmt } from '../lib/audit.js';
import { getSettings, setSettingStmt } from '../lib/settings.js';
import { publishCatalog, markDirtyStmt } from '../catalog/publish.js';
import { setHouseCode } from '../auth/device.js';
import { HEALTH_CODES } from '../health/probe.js';
import { testChannels, rememberOrigin, MAX_TEST_IDS } from '../health/run.js';

const PAGE = 50;
const STATUSES = ['pending', 'approved', 'blocked', 'hidden'];
const ACTIONS = { approve: 'approved', block: 'blocked', hide: 'hidden', pending: 'pending' };
const TAGS = ['adulto', 'tv-paga', 'http'];

/** Monta o WHERE dos filtros da curadoria. Valores sempre como parâmetros. */
function filterSql(f) {
  const w = [], v = [];
  if (f.q) {
    const like = '%' + String(f.q).trim().replace(/[%_]/g, '') + '%';
    w.push('(c.name LIKE ? OR c.tvg_name LIKE ? OR c.name_override LIKE ? OR c.tvg_id LIKE ?)');
    v.push(like, like, like, like);
  }
  if (f.status && STATUSES.includes(f.status)) { w.push('c.status = ?'); v.push(f.status); }
  if (f.category) { w.push('COALESCE(c.category_override, c.category_id) = ?'); v.push(+f.category); }
  if (f.country) { w.push('c.country = ?'); v.push(String(f.country)); }
  if (f.language) { w.push('c.language = ?'); v.push(String(f.language)); }
  if (f.source) { w.push('c.source_id = ?'); v.push(+f.source); }
  if (f.tag && TAGS.includes(f.tag)) { w.push('c.tags LIKE ?'); v.push(`%"${f.tag}"%`); }
  if (f.health === 'untested') w.push('c.health IS NULL');
  else if (f.health === 'problem') w.push("c.health IS NOT NULL AND c.health <> 'ok'");
  else if (f.health && HEALTH_CODES.includes(f.health)) { w.push('c.health = ?'); v.push(f.health); }
  if (f.adult === '1' || f.adult === true) w.push('c.adult = 1');
  if (f.missing === '1' || f.missing === true) w.push('c.missing = 1');
  else if (f.missing !== 'all') w.push('c.missing = 0');
  if (f.dup === '1' || f.dup === true) w.push('c.dup_key IN (SELECT dup_key FROM channels WHERE missing = 0 GROUP BY dup_key HAVING COUNT(*) > 1)');
  return { where: w.length ? 'WHERE ' + w.join(' AND ') : '', vals: v };
}

export async function listChannels(request, env, ctx, params, url) {
  const f = Object.fromEntries(url.searchParams);
  const page = Math.max(1, +f.page || 1);
  const { where, vals } = filterSql(f);
  const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM channels c ${where}`).bind(...vals).first();
  const { results } = await env.DB.prepare(`
    SELECT c.id, c.source_id, s.name AS source_name, c.name, c.name_override, c.tvg_id, c.logo, c.logo_override, c.group_title,
           COALESCE(c.category_override, c.category_id) AS category_id, k.name AS category_name, c.country, c.language,
           c.url, c.url_override, c.status, c.adult, c.tags, c.missing, c.created_at, c.updated_at,
           c.health, c.health_at, c.health_detail, c.health_404,
           (SELECT COUNT(*) FROM channels d WHERE d.dup_key = c.dup_key AND d.missing = 0) AS same_name
      FROM channels c
      JOIN sources s ON s.id = c.source_id
      LEFT JOIN categories k ON k.id = COALESCE(c.category_override, c.category_id)
      ${where}
     ORDER BY k.sort, k.name COLLATE NOCASE, COALESCE(c.name_override, c.name) COLLATE NOCASE, c.id
     LIMIT ? OFFSET ?`).bind(...vals, PAGE, (page - 1) * PAGE).all();
  const { results: cnt } = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM channels WHERE missing = 0 GROUP BY status").all();
  const missing = await env.DB.prepare('SELECT COUNT(*) AS n FROM channels WHERE missing = 1').first();
  const counts = { pending: 0, approved: 0, blocked: 0, hidden: 0, missing: missing.n };
  for (const r of cnt) counts[r.status] = r.n;
  return json({
    total: total.n, page, pageSize: PAGE, counts,
    channels: results.map((c) => ({ ...c, adult: !!c.adult, missing: !!c.missing, tags: c.tags ? JSON.parse(c.tags) : [], duplicates: Math.max(0, c.same_name - 1) })),
  });
}

export async function bulkChannels(request, env, ctx, params, url, admin) {
  const body = await readJson(request, 256 * 1024);
  const sets = [], vals = [];
  if (body.action) {
    if (!ACTIONS[body.action]) throw new HttpError(400, 'Ação desconhecida.');
    sets.push('status = ?'); vals.push(ACTIONS[body.action]);
  }
  if (body.adult !== undefined) { sets.push('adult = ?'); vals.push(body.adult ? 1 : 0); }
  if (!sets.length) throw new HttpError(400, 'Nada para mudar.');
  let r;
  if (Array.isArray(body.ids)) {
    const ids = body.ids.map(Number).filter((n) => n > 0).slice(0, 5000);
    r = await env.DB.prepare(`UPDATE channels SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id IN (SELECT value FROM json_each(?))`)
      .bind(...vals, JSON.stringify(ids)).run();
  } else if (body.filter && typeof body.filter === 'object') {
    const { where, vals: fv } = filterSql(body.filter);
    r = await env.DB.prepare(`UPDATE channels SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id IN (SELECT c.id FROM channels c ${where})`)
      .bind(...vals, ...fv).run();
  } else throw new HttpError(400, 'Escolha os canais (ids) ou um filtro.');
  const changed = r.meta.changes || 0;
  await env.DB.batch([markDirtyStmt(env), auditStmt(env, admin.email, 'curadoria em massa', `${body.action || ''}${body.adult !== undefined ? ' adulto=' + !!body.adult : ''}: ${changed} canais`)]);
  return json({ changed });
}

function optText(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s ? s.slice(0, max) : null;
}

export async function patchChannel(request, env, ctx, [id], url, admin) {
  const ch = await env.DB.prepare('SELECT id, name FROM channels WHERE id = ?').bind(+id).first();
  if (!ch) throw new HttpError(404, 'Canal não encontrado.');
  const b = await readJson(request);
  const sets = [], vals = [];
  if (b.name !== undefined) { sets.push('name_override = ?'); vals.push(optText(b.name, 200)); }
  if (b.logo !== undefined) {
    const logo = optText(b.logo, 1000);
    if (logo && !/^https?:\/\/\S+$/i.test(logo)) throw new HttpError(400, 'O logo precisa ser um link http(s).');
    sets.push('logo_override = ?'); vals.push(logo);
  }
  if (b.url !== undefined) {
    const u = optText(b.url, 2000);
    if (u && !/^https?:\/\/\S+$/i.test(u)) throw new HttpError(400, 'O link do canal precisa começar com http:// ou https://.');
    sets.push('url_override = ?'); vals.push(u);
    sets.push('health = NULL', 'health_at = NULL', 'health_detail = NULL', 'health_404 = 0'); // link novo: testar de novo
  }
  if (b.category !== undefined) {
    if (b.category) {
      const k = await env.DB.prepare('SELECT id FROM categories WHERE id = ?').bind(+b.category).first();
      if (!k) throw new HttpError(400, 'Categoria não encontrada.');
    }
    sets.push('category_override = ?'); vals.push(b.category ? +b.category : null);
  }
  if (b.adult !== undefined) { sets.push('adult = ?'); vals.push(b.adult ? 1 : 0); }
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) throw new HttpError(400, 'Situação inválida.');
    sets.push('status = ?'); vals.push(b.status);
  }
  if (!sets.length) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare(`UPDATE channels SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...vals, ch.id),
    markDirtyStmt(env),
    auditStmt(env, admin.email, 'canal editado', `${ch.name} (#${ch.id}): ${Object.keys(b).join(', ')}`),
  ]);
  return json({ ok: true });
}

export async function listCategories(request, env) {
  const { results } = await env.DB.prepare(`
    SELECT k.id, k.key, k.name, k.kids, k.hidden, k.sort,
      (SELECT COUNT(*) FROM channels c WHERE COALESCE(c.category_override, c.category_id) = k.id AND c.missing = 0) AS channels,
      (SELECT COUNT(*) FROM channels c WHERE COALESCE(c.category_override, c.category_id) = k.id AND c.missing = 0 AND c.status = 'approved') AS approved
    FROM categories k ORDER BY k.sort, k.name COLLATE NOCASE`).all();
  return json({ categories: results.map((k) => ({ ...k, kids: !!k.kids, hidden: !!k.hidden })) });
}

export async function patchCategory(request, env, ctx, [id], url, admin) {
  const k = await env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(+id).first();
  if (!k) throw new HttpError(404, 'Categoria não encontrada.');
  const b = await readJson(request);
  const sets = [], vals = [];
  if (b.name !== undefined) {
    const n = optText(b.name, 80);
    if (!n) throw new HttpError(400, 'O nome da categoria não pode ficar vazio.');
    sets.push('name = ?'); vals.push(n);
  }
  if (b.kids !== undefined) { sets.push('kids = ?'); vals.push(b.kids ? 1 : 0); }
  if (b.hidden !== undefined) { sets.push('hidden = ?'); vals.push(b.hidden ? 1 : 0); }
  if (b.sort !== undefined) { sets.push('sort = ?'); vals.push(Math.trunc(+b.sort || 0)); }
  if (!sets.length) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare(`UPDATE categories SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, k.id),
    markDirtyStmt(env),
    auditStmt(env, admin.email, 'categoria editada', `${k.name}: ${Object.keys(b).join(', ')}`),
  ]);
  return json({ ok: true });
}

export async function publishNow(request, env, ctx, params, url, admin) {
  const r = await publishCatalog(env);
  await audit(env, admin.email, 'catálogo publicado', `${r.count} canais (versão ${r.version})`);
  return json(r);
}

export async function getSettingsApi(request, env) {
  const s = await getSettings(env, ['code_hash', 'code_version', 'update_hours', 'epg_update_hours', 'last_publish_at', 'catalog_dirty', 'published_count', 'catalog_version']);
  const { results: admins } = await env.DB.prepare('SELECT email, created_at FROM admins ORDER BY email').all();
  return json({
    code_set: !!s.code_hash,
    code_version: +s.code_version || 0,
    update_hours: +s.update_hours || 24,
    epg_update_hours: +s.epg_update_hours || 12,
    last_publish_at: s.last_publish_at ? +s.last_publish_at : null,
    catalog_dirty: s.catalog_dirty === '1',
    published_count: +s.published_count || 0,
    catalog_version: +s.catalog_version || 0,
    admins,
    admin_seed: String(env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
  });
}

export async function putSettings(request, env, ctx, params, url, admin) {
  const b = await readJson(request);
  const stmts = [], notes = [];
  for (const [key, min, max] of [['update_hours', 1, 168], ['epg_update_hours', 1, 72]]) {
    if (b[key] === undefined) continue;
    const n = Math.trunc(+b[key]);
    if (!(n >= min && n <= max)) throw new HttpError(400, `Intervalo inválido (de ${min} a ${max} horas).`);
    stmts.push(setSettingStmt(env, key, n));
    notes.push(`${key}=${n}`);
  }
  if (b.house_code !== undefined) {
    await setHouseCode(env, b.house_code); // valida e já grava
    notes.push('código da casa trocado (aparelhos desconectados)');
  }
  if (stmts.length) await env.DB.batch(stmts);
  if (notes.length) await audit(env, admin.email, notes.some((n) => n.startsWith('código')) ? 'código da casa trocado' : 'configurações', notes.join('; '));
  return json({ ok: true });
}

export async function addAdmin(request, env, ctx, params, url, admin) {
  const b = await readJson(request);
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'E-mail inválido.');
  await env.DB.prepare('INSERT OR IGNORE INTO admins (email) VALUES (?)').bind(email).run();
  await audit(env, admin.email, 'administrador adicionado', email);
  return json({ ok: true }, 201);
}

export async function removeAdmin(request, env, ctx, [email], url, admin) {
  email = String(email || '').toLowerCase();
  if (email === admin.email) throw new HttpError(400, 'Você não pode remover a si mesmo.');
  await env.DB.prepare('DELETE FROM admins WHERE email = ?').bind(email).run();
  await audit(env, admin.email, 'administrador removido', email);
  return json({ ok: true });
}

export async function getLog(request, env) {
  const { results } = await env.DB.prepare('SELECT at, actor, action, detail FROM audit_log ORDER BY id DESC LIMIT 150').all();
  return json({ log: results });
}

/** Testa a playlist dos canais escolhidos (até 20 por vez). Não muda a aprovação. */
export async function testChannelsApi(request, env, ctx, params, url) {
  const body = await readJson(request, 16 * 1024);
  const ids = Array.isArray(body.ids) ? body.ids : [];
  if (!ids.length) throw new HttpError(400, 'Escolha os canais para testar.');
  if (ids.length > MAX_TEST_IDS) throw new HttpError(400, `Teste no máximo ${MAX_TEST_IDS} canais por vez.`);
  await rememberOrigin(env, url.origin);
  return json(await testChannels(env, ids, url.origin));
}
