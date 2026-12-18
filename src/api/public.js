// Rotas da família: entrar com o código da casa, ler o catálogo publicado e o guia.
import { json, fail, readJson, clientIp } from '../lib/http.js';
import { loginDevice, requireDevice } from '../auth/device.js';
import { rememberOrigin } from '../health/run.js';

export const EMPTY_CATALOG = { version: 0, generatedAt: null, categories: [], countries: [], languages: [], channels: [], epg: false };

export async function postDevice(request, env) {
  const body = await readJson(request, 1024);
  const r = await loginDevice(env, body.code, clientIp(request));
  if (r.error) return fail(r.status, r.error);
  await rememberOrigin(env, new URL(request.url).origin);
  return json({ token: r.token });
}

/** O catálogo já vem pronto em JSON do KV: devolve sem reprocessar. */
export async function getCatalog(request, env) {
  await requireDevice(request, env);
  const text = await env.KV.get('catalog');
  return new Response(text || JSON.stringify(EMPTY_CATALOG), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

export async function getEpg(request, env) {
  await requireDevice(request, env);
  const text = await env.KV.get('epg');
  return new Response(text || '{"programs":{}}', {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}
