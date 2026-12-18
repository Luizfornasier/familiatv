// Configurações globais (tabela settings).

export async function getSetting(env, key, fallback = null) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return row && row.value != null ? row.value : fallback;
}

export async function getSettings(env, keys) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings WHERE key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(keys)).all();
  const out = {};
  for (const r of results) out[r.key] = r.value;
  return out;
}

export function setSettingStmt(env, key, value) {
  return env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, value == null ? null : String(value));
}

export async function setSetting(env, key, value) {
  await setSettingStmt(env, key, value).run();
}
