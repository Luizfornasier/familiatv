// Atalhos para testar a API do administrador (modo de desenvolvimento, sem Access).
import { startWorker } from './worker.mjs';

export const ADMIN_BINDINGS = { ENVIRONMENT: 'development', DEV_ADMIN_EMAIL: 'luiz@exemplo.com' };

export function m3u(entries) {
  return '#EXTM3U\n' + entries.map((e) =>
    `#EXTINF:-1 tvg-id="${e.id || ''}" tvg-logo="${e.logo || ''}" group-title="${e.group || 'Geral'}",${e.name}\n${e.url}`).join('\n') + '\n';
}

export function channelsList(n, { prefix = 'Canal', urlPrefix = 'https://cdn.exemplo.com/live/' } = {}) {
  return Array.from({ length: n }, (_, i) => ({ name: `${prefix} ${i + 1}`, url: `${urlPrefix}${i + 1}.m3u8`, group: i % 2 ? 'Notícias' : 'Esportes' }));
}

export async function startAdminWorker(opts = {}) {
  const w = await startWorker({ ...opts, bindings: { ...ADMIN_BINDINGS, ...(opts.bindings || {}) } });
  w.api = async (method, path, body) => {
    const r = await w.fetch('/api/admin' + path, {
      method,
      headers: { 'x-ftv-admin': '1', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  /** Avança a fila até não haver mais nada (ou o limite de passos). */
  w.drain = async (max = 200) => {
    const steps = [];
    for (let i = 0; i < max; i++) {
      const r = await w.api('POST', '/jobs/tick');
      if (r.status !== 200) throw new Error('tick falhou: ' + JSON.stringify(r.data));
      if (r.data.did === 'idle') return steps;
      steps.push(r.data.did);
    }
    throw new Error('a fila não terminou');
  };
  w.q = async (sql, ...args) => (await w.env.DB.prepare(sql).bind(...args).all()).results;
  return w;
}
