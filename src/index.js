// FamiliaTV — Worker: entrega o app (arquivos estáticos), a API e roda a fila de importação pelo cron.
import { json, fail, HttpError } from './lib/http.js';
import { postDevice, getCatalog, getEpg } from './api/public.js';
import * as guides from './api/admin-epg.js';
import { scheduleEpgDue } from './importer/epg-jobs.js';
import { requireAdmin } from './auth/access.js';
import { runHealthBatch } from './health/run.js';
import * as sources from './api/admin-sources.js';
import * as curation from './api/admin-channels.js';
import { publishIfDirty } from './catalog/publish.js';
import { scheduleDue, runNextStep } from './importer/jobs.js';

/** Rotas da família: [método, padrão, função(request, env, ctx, params, url)] */
const publicRoutes = [
  ['GET', /^\/api\/health$/, () => json({ ok: true })],
  ['POST', /^\/api\/device$/, postDevice],
  ['GET', /^\/api\/catalog$/, getCatalog],
  ['GET', /^\/api\/epg$/, getEpg],
];

/** Rotas do administrador: as funções recebem também {email} de quem está logado. */
const adminRoutes = [
  ['GET', /^\/api\/admin\/me$/, (req, env, ctx, p, url, admin) => json({ email: admin.email })],
  ['GET', /^\/api\/admin\/sources$/, sources.listSources],
  ['POST', /^\/api\/admin\/sources$/, sources.createSource],
  ['POST', /^\/api\/admin\/sources\/upload$/, sources.uploadSource],
  ['PATCH', /^\/api\/admin\/sources\/(\d+)$/, sources.patchSource],
  ['DELETE', /^\/api\/admin\/sources\/(\d+)$/, sources.deleteSource],
  ['POST', /^\/api\/admin\/sources\/(\d+)\/refresh$/, sources.refreshSource],
  ['GET', /^\/api\/admin\/sources\/(\d+)\/errors$/, sources.sourceErrors],
  ['GET', /^\/api\/admin\/jobs$/, sources.listJobs],
  ['POST', /^\/api\/admin\/jobs\/tick$/, sources.tickJobs],
  ['GET', /^\/api\/admin\/channels$/, curation.listChannels],
  ['POST', /^\/api\/admin\/channels\/bulk$/, curation.bulkChannels],
  ['PATCH', /^\/api\/admin\/channels\/(\d+)$/, curation.patchChannel],
  ['POST', /^\/api\/admin\/channels\/test$/, curation.testChannelsApi],
  ['GET', /^\/api\/admin\/categories$/, curation.listCategories],
  ['PATCH', /^\/api\/admin\/categories\/(\d+)$/, curation.patchCategory],
  ['POST', /^\/api\/admin\/publish$/, curation.publishNow],
  ['GET', /^\/api\/admin\/settings$/, curation.getSettingsApi],
  ['PUT', /^\/api\/admin\/settings$/, curation.putSettings],
  ['POST', /^\/api\/admin\/admins$/, curation.addAdmin],
  ['DELETE', /^\/api\/admin\/admins\/([^/]+)$/, curation.removeAdmin],
  ['GET', /^\/api\/admin\/log$/, curation.getLog],
  ['GET', /^\/api\/admin\/epg$/, guides.listGuides],
  ['POST', /^\/api\/admin\/epg$/, guides.createGuide],
  ['PATCH', /^\/api\/admin\/epg\/(\d+)$/, guides.patchGuide],
  ['DELETE', /^\/api\/admin\/epg\/(\d+)$/, guides.deleteGuide],
  ['POST', /^\/api\/admin\/epg\/(\d+)\/refresh$/, guides.refreshGuide],
];

function match(routes, request, url) {
  for (const [method, re, fn] of routes) {
    const m = url.pathname.match(re);
    if (!m) continue;
    if (request.method !== method && !(method === 'GET' && request.method === 'HEAD')) continue;
    return { fn, params: m.slice(1).map((x) => (x == null ? x : decodeURIComponent(x))) };
  }
  return null;
}

async function handleApi(request, env, ctx, url) {
  if (url.pathname.startsWith('/api/admin/')) {
    const admin = await requireAdmin(request, env);
    const r = match(adminRoutes, request, url);
    return r ? r.fn(request, env, ctx, r.params, url, admin) : fail(404, 'Rota não encontrada.');
  }
  const r = match(publicRoutes, request, url);
  return r ? r.fn(request, env, ctx, r.params, url) : fail(404, 'Rota não encontrada.');
}

function adminDenied(err) {
  const msg = err instanceof HttpError ? err.message : 'Acesso negado.';
  const status = err instanceof HttpError ? err.status : 403;
  return new Response(`<!doctype html><meta charset="utf-8"><title>FamiliaTV — administrador</title>
<body style="font-family:sans-serif;background:#0f1b2d;color:#fff;padding:2rem"><h1>Área do administrador</h1><p>${msg.replace(/</g, '&lt;')}</p></body>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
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
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      try { await requireAdmin(request, env); } catch (err) { return adminDenied(err); }
      if (url.pathname === '/admin') return Response.redirect(url.origin + '/admin/', 302);
    }
    return env.ASSETS.fetch(request);
  },

  // a cada minuto: enfileira o que venceu e faz uma etapa da fila
  async scheduled(event, env, ctx) {
    await scheduleDue(env);
    await scheduleEpgDue(env);
    await runNextStep(env);
    await runHealthBatch(env);
    await publishIfDirty(env);
  },
};
