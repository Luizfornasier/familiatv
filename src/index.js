// FamiliaTV — Worker: entrega o app (arquivos estáticos), a API e roda a fila de importação pelo cron.
import { json, fail, HttpError } from './lib/http.js';
import { postDevice, getCatalog } from './api/public.js';

/** Rotas: [método, padrão, função(request, env, ctx, params)] */
const routes = [
  ['GET', /^\/api\/health$/, () => json({ ok: true })],
  ['POST', /^\/api\/device$/, postDevice],
  ['GET', /^\/api\/catalog$/, getCatalog],
];

async function handleApi(request, env, ctx, url) {
  for (const [method, re, fn] of routes) {
    const m = url.pathname.match(re);
    if (!m) continue;
    if (request.method !== method && !(method === 'GET' && request.method === 'HEAD')) continue;
    return fn(request, env, ctx, m.slice(1).map(decodeURIComponent), url);
  }
  return fail(404, 'Rota não encontrada.');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, ctx, url);
      } catch (err) {
        if (err instanceof HttpError) return fail(err.status, err.message);
        console.error('erro na API', url.pathname, err && err.stack ? err.stack : err);
        return fail(500, 'Erro interno. Tente de novo em instantes.');
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    // a fila de importação entra aqui nas próximas tarefas
  },
};
