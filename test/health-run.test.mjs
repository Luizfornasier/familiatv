import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminWorker, m3u } from './helpers/admin.mjs';
import { setHouseCode } from '../src/auth/device.js';

const LIST = 'https://listas.exemplo.com/saude.m3u';
const ORIGIN = 'https://familiatv.test';
const PL = '#EXTM3U\n#EXT-X-VERSION:3\n';
let w, streams, probes;

// Respostas simuladas por link: [status, cabeçalhos, corpo]
function respond(req) {
  if (req.url === LIST) return new Response(lists, { status: 200 });
  probes.push(req.url);
  const s = streams[req.url];
  if (!s) return new Response('', { status: 599 });
  return new Response(s[2] ?? PL, { status: s[0], headers: s[1] || {} });
}
let lists = '';
const OKH = { 'access-control-allow-origin': '*', 'content-type': 'application/vnd.apple.mpegurl' };

before(async () => { w = await startAdminWorker({ outbound: respond }); });
after(() => w.close());
beforeEach(async () => {
  for (const t of ['channels', 'categories', 'sources', 'import_jobs', 'import_seen', 'import_errors', 'settings', 'audit_log']) await w.q(`DELETE FROM ${t}`);
  await w.env.KV.delete('catalog');
  probes = [];
  streams = {};
});

async function seed(entries) {
  lists = m3u(entries);
  await w.api('POST', '/sources', { name: 'saude', url: LIST });
  await w.drain();
  const all = (await w.q('SELECT id, name, url FROM channels ORDER BY id'));
  await w.api('POST', '/channels/bulk', { ids: all.map((r) => r.id), action: 'approve' });
  return all;
}
async function catalog() {
  await setHouseCode({ ...w.env, SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!' }, '123456');
  const { token } = await (await w.fetch('/api/device', { method: 'POST', body: JSON.stringify({ code: '123456' }) })).json();
  return (await w.fetch('/api/catalog', { headers: { authorization: 'Bearer ' + token } })).json();
}
const url = (n) => `https://cdn.exemplo.com/live/${n}.m3u8`;

test('rota de teste grava a etiqueta e devolve o resultado, sem mudar a aprovação', async () => {
  const ch = await seed([{ name: 'Bom', url: url('bom') }, { name: 'Proibido', url: url('proibido') }, { name: 'Antigo', url: 'http://cdn.exemplo.com/x.m3u8' }]);
  streams[url('bom')] = [200, OKH];
  streams[url('proibido')] = [403, {}];
  const r = await w.api('POST', '/channels/test', { ids: ch.map((c) => c.id) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.results.map((x) => x.health), ['ok', 'forbidden', 'http']);
  const rows = await w.q('SELECT health, health_at, health_detail, status FROM channels ORDER BY id');
  assert.deepEqual(rows.map((x) => x.health), ['ok', 'forbidden', 'http']);
  assert.ok(rows.every((x) => x.health_at && x.status === 'approved'));
  assert.ok(!probes.includes('http://cdn.exemplo.com/x.m3u8'), 'link http não é baixado');
});

test('mais de 20 canais por chamada → 400', async () => {
  const r = await w.api('POST', '/channels/test', { ids: Array.from({ length: 21 }, (_, i) => i + 1) });
  assert.equal(r.status, 400);
});

test('404 duas vezes tira da TV; um teste bom devolve', async () => {
  const [a, b] = await seed([{ name: 'Some', url: url('some') }, { name: 'Fica', url: url('fica') }]);
  streams[url('fica')] = [200, OKH];
  streams[url('some')] = [404, {}];
  await w.api('POST', '/channels/test', { ids: [a.id, b.id] });
  await w.api('POST', '/publish');
  assert.deepEqual((await catalog()).channels.map((c) => c.name).sort(), ['Fica', 'Some']);
  await w.api('POST', '/channels/test', { ids: [a.id] });
  await w.api('POST', '/publish');
  assert.deepEqual((await catalog()).channels.map((c) => c.name), ['Fica']);
  assert.equal((await w.q('SELECT status FROM channels WHERE id = ?', a.id))[0].status, 'approved');
  streams[url('some')] = [200, OKH];
  await w.api('POST', '/channels/test', { ids: [a.id] });
  await w.api('POST', '/publish');
  assert.deepEqual((await catalog()).channels.map((c) => c.name).sort(), ['Fica', 'Some']);
});

test('o catálogo leva a etiqueta quando há problema, e nada quando está ok', async () => {
  const [a, b] = await seed([{ name: 'Proibido', url: url('p') }, { name: 'Bom', url: url('b') }]);
  streams[url('p')] = [403, {}];
  streams[url('b')] = [200, OKH];
  await w.api('POST', '/channels/test', { ids: [a.id, b.id] });
  await w.api('POST', '/publish');
  const c = await catalog();
  const by = Object.fromEntries(c.channels.map((x) => [x.name, x]));
  assert.equal(by.Proibido.health, 'forbidden');
  assert.equal(by.Bom.health, undefined);
});

test('CORS: 200 sem liberar a origem do app → cors; filtro health=cors', async () => {
  const [a, b] = await seed([{ name: 'Fechado', url: url('f') }, { name: 'Aberto', url: url('a') }]);
  streams[url('f')] = [200, { 'access-control-allow-origin': 'https://outro.site', 'content-type': 'application/vnd.apple.mpegurl' }];
  streams[url('a')] = [200, { 'access-control-allow-origin': ORIGIN, 'content-type': 'application/vnd.apple.mpegurl' }];
  await w.api('POST', '/channels/test', { ids: [a.id, b.id] });
  const r = await w.api('GET', '/channels?health=cors');
  assert.deepEqual(r.data.channels.map((c) => c.name), ['Fechado']);
  assert.equal(r.data.channels[0].health, 'cors');
});

test('cron testa no máximo 15 por vez, os nunca testados primeiro', async () => {
  const entries = Array.from({ length: 18 }, (_, i) => ({ name: `C${i + 1}`, url: url('c' + (i + 1)) }));
  const ch = await seed(entries);
  for (const e of entries) streams[e.url] = [200, OKH];
  await w.q("UPDATE channels SET health = 'ok', health_at = datetime('now', '-2 days') WHERE id = ?", ch[0].id);
  await w.q("UPDATE channels SET health = 'ok', health_at = datetime('now') WHERE id = ?", ch[1].id);
  probes = [];
  await w.scheduled();
  const tested = probes.filter((u) => u.startsWith('https://cdn.exemplo.com/'));
  assert.equal(tested.length, 15);
  assert.ok(!tested.includes(url('c1')), 'o testado há 2 dias fica para depois dos nunca testados');
  assert.ok(!tested.includes(url('c2')), 'o testado agora não repete');
  probes = [];
  await w.scheduled();
  const again = probes.filter((u) => u.startsWith('https://cdn.exemplo.com/'));
  assert.deepEqual(again.sort(), [url('c1'), url('c18')].sort());
});

test('Fontes conta os canais com link expirado', async () => {
  const [a] = await seed([{ name: 'Vencido', url: url('v') + '?token=abc&expires=1' }]);
  streams[url('v') + '?token=abc&expires=1'] = [403, {}];
  await w.api('POST', '/channels/test', { ids: [a.id] });
  const r = await w.api('GET', '/sources');
  assert.equal(r.data.sources[0].expired, 1);
});

test('trocar o link do canal zera a saúde para testar de novo', async () => {
  const [a] = await seed([{ name: 'Troca', url: url('t') }]);
  streams[url('t')] = [403, {}];
  await w.api('POST', '/channels/test', { ids: [a.id] });
  await w.api('PATCH', `/channels/${a.id}`, { url: url('t2') });
  const [r] = await w.q('SELECT health, health_at, health_404 FROM channels WHERE id = ?', a.id);
  assert.deepEqual(r, { health: null, health_at: null, health_404: 0 });
});

test('lista atualizada com link novo zera a saúde do canal (o aviso de expirado some)', async () => {
  const velho = url('e') + '?token=velho';
  const [a] = await seed([{ name: 'Assinado', url: velho }]);
  streams[velho] = [403, {}];
  await w.api('POST', '/channels/test', { ids: [a.id] });
  assert.equal((await w.q('SELECT health FROM channels WHERE id = ?', a.id))[0].health, 'expired');
  lists = m3u([{ name: 'Assinado', url: url('e') + '?token=novo' }]);
  const src = (await w.q('SELECT id FROM sources'))[0].id;
  await w.api('POST', `/sources/${src}/refresh`);
  await w.drain();
  const [r] = await w.q('SELECT id, url, health, health_at FROM channels WHERE name = ?', 'Assinado');
  assert.equal(r.id, a.id, 'o mesmo canal (aprovação mantida)');
  assert.ok(r.url.endsWith('token=novo'));
  assert.equal(r.health, null);
  assert.equal(r.health_at, null);
});
