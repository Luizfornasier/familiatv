// Roda o teste de saúde nos canais e grava o resultado. Nunca muda a aprovação de um canal.
import { probeUrl } from './probe.js';
import { getSettings, setSettingStmt } from '../lib/settings.js';
import { markDirtyStmt } from '../catalog/publish.js';

export const MAX_TEST_IDS = 20;
export const CRON_BATCH = 15;
export const RETEST_HOURS = 24;
export const GONE_AFTER_404 = 2;

/** O que o catálogo mostra: nada quando está ok ou nunca foi testado. */
const shown = (h) => (h && h !== 'ok' ? h : null);

/** Guarda a origem do app (para o teste de CORS) quando ela muda. */
export async function rememberOrigin(env, origin) {
  if (!origin) return;
  const s = await getSettings(env, ['app_origin']);
  if (s.app_origin !== origin) await setSettingStmt(env, 'app_origin', origin).run();
}

/** Testa os canais pedidos (ordem preservada) e grava a saúde. */
export async function testChannels(env, ids, origin) {
  const list = [...new Set(ids.map(Number).filter((n) => n > 0))];
  if (!list.length) return { tested: 0, results: [] };
  const { results: rows } = await env.DB.prepare(`
    SELECT id, status, COALESCE(NULLIF(url_override, ''), url) AS url, health, health_404
      FROM channels WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(list)).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const todo = list.filter((id) => byId.has(id)).map((id) => byId.get(id));
  const probed = await Promise.all(todo.map((r) => probeUrl(r.url, origin)));

  let dirty = false;
  const stmts = todo.map((r, i) => {
    const { code, detail } = probed[i];
    const n404 = code === 'notfound' ? (r.health_404 | 0) + 1 : 0;
    if (r.status === 'approved' && (shown(r.health) !== shown(code) || ((r.health_404 | 0) >= GONE_AFTER_404) !== (n404 >= GONE_AFTER_404))) dirty = true;
    return env.DB.prepare("UPDATE channels SET health = ?, health_detail = ?, health_404 = ?, health_at = datetime('now') WHERE id = ?")
      .bind(code, detail.slice(0, 200), n404, r.id);
  });
  if (dirty) stmts.push(markDirtyStmt(env));
  if (stmts.length) await env.DB.batch(stmts);
  return { tested: todo.length, results: todo.map((r, i) => ({ id: r.id, health: probed[i].code, detail: probed[i].detail })) };
}

/** Cron: testa os aprovados nunca testados e os vencidos (mais de 24 h), poucos por vez. */
export async function runHealthBatch(env, limit = CRON_BATCH) {
  const { results } = await env.DB.prepare(`
    SELECT id FROM channels
     WHERE status = 'approved' AND missing = 0
       AND (health_at IS NULL OR health_at < datetime('now', ?))
     ORDER BY health_at IS NOT NULL, health_at, id
     LIMIT ?`).bind(`-${RETEST_HOURS} hours`, limit).all();
  if (!results.length) return { tested: 0, results: [] };
  const s = await getSettings(env, ['app_origin']);
  return testChannels(env, results.map((r) => r.id), s.app_origin || null);
}
