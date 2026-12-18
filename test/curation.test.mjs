import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminWorker, m3u, channelsList } from './helpers/admin.mjs';
import { setHouseCode } from '../src/auth/device.js';

const LIST = 'https://listas.exemplo.com/a.m3u';
const LIST2 = 'https://listas.exemplo.com/b.m3u';
let w, lists;
before(async () => {
  w = await startAdminWorker({ outbound: (req) => new Response(lists[req.url] || '', { status: lists[req.url] ? 200 : 404 }) });
});
after(() => w.close());
beforeEach(async () => {
  for (const t of ['channels', 'categories', 'sources', 'import_jobs', 'import_seen', 'import_errors', 'settings', 'audit_log']) await w.q(`DELETE FROM ${t}`);
  await w.env.KV.delete('catalog');
});

async function seed(list = m3u(channelsList(6)), url = LIST) {
  lists = { ...(lists || {}), [url]: list };
  const r = await w.api('POST', '/sources', { name: url.slice(-5), url });
  await w.drain();
  return r.data.id;
}
async function catalog() {
  await setHouseCode({ ...w.env, SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!' }, '123456');
  const { token } = await (await w.fetch('/api/device', { method: 'POST', body: JSON.stringify({ code: '123456' }) })).json();
  return (await w.fetch('/api/catalog', { headers: { authorization: 'Bearer ' + token } })).json();
}
const ids = async (where = '1=1') => (await w.q(`SELECT id FROM channels WHERE ${where} ORDER BY id`)).map((r) => r.id);

test('só canais aprovados, de fontes ativas e presentes na lista vão para o catálogo', async () => {
  const src = await seed();
  const all = await ids();
  await w.api('POST', '/channels/bulk', { ids: all.slice(0, 4), action: 'approve' });
  await w.api('POST', '/channels/bulk', { ids: [all[4]], action: 'block' });
  await w.q('UPDATE channels SET missing = 1 WHERE id = ?', all[3]);
  await w.api('POST', '/publish');
  let c = await catalog();
  assert.deepEqual(c.channels.map((x) => x.name).sort(), ['Canal 1', 'Canal 2', 'Canal 3']);
  assert.ok(c.version >= 1 && c.generatedAt);
  assert.equal(c.channels[0].streams[0].url.startsWith('https://cdn.exemplo.com/'), true);
  await w.api('PATCH', `/sources/${src}`, { active: false });
  await w.api('POST', '/publish');
  c = await catalog();
  assert.equal(c.channels.length, 0);
});

test('correção manual de nome, logo e categoria sobrevive à reimportação', async () => {
  const src = await seed();
  const [first] = await ids();
  const cats = (await w.api('GET', '/categories')).data.categories;
  const news = cats.find((c) => c.name === 'Notícias');
  const r = await w.api('PATCH', `/channels/${first}`, { name: 'Esporte Total', logo: 'https://img.exemplo.com/x.png', category: news.id, status: 'approved' });
  assert.equal(r.status, 200);
  await w.api('POST', `/sources/${src}/refresh`);
  await w.drain();
  await w.api('POST', '/publish');
  const ch = (await catalog()).channels.find((x) => x.id === first);
  assert.equal(ch.name, 'Esporte Total');
  assert.equal(ch.logo, 'https://img.exemplo.com/x.png');
  assert.equal(ch.cat, news.id);
  // texto vazio volta ao original
  await w.api('PATCH', `/channels/${first}`, { name: '' });
  await w.api('POST', '/publish');
  assert.equal((await catalog()).channels.find((x) => x.id === first).name, 'Canal 1');
});

test('aprovação em massa por filtro (busca e categoria) e contagens por situação', async () => {
  await seed(m3u(channelsList(8)));
  const cats = (await w.api('GET', '/categories')).data.categories;
  const sports = cats.find((c) => c.name === 'Esportes');
  const r = await w.api('POST', '/channels/bulk', { filter: { category: sports.id }, action: 'approve' });
  assert.equal(r.data.changed, 4);
  const list = (await w.api('GET', '/channels?status=approved')).data;
  assert.equal(list.total, 4);
  assert.equal(list.counts.approved, 4);
  assert.equal(list.counts.pending, 4);
  const q = (await w.api('GET', '/channels?q=canal%207')).data;
  assert.deepEqual(q.channels.map((c) => c.name), ['Canal 7']);
});

test('categoria escondida some do catálogo; categoria infantil aparece marcada', async () => {
  await seed();
  await w.api('POST', '/channels/bulk', { filter: {}, action: 'approve' });
  const cats = (await w.api('GET', '/categories')).data.categories;
  const sports = cats.find((c) => c.name === 'Esportes'), news = cats.find((c) => c.name === 'Notícias');
  await w.api('PATCH', `/categories/${sports.id}`, { hidden: true });
  await w.api('PATCH', `/categories/${news.id}`, { kids: true, name: 'Jornal' });
  await w.api('POST', '/publish');
  const c = await catalog();
  assert.deepEqual(c.categories.map((x) => [x.name, x.kids]), [['Jornal', true]]);
  assert.ok(c.channels.every((x) => x.cat === news.id));
});

test('canais com o mesmo link em listas diferentes aparecem uma vez só', async () => {
  await seed(m3u([{ name: 'TV Um', url: 'https://cdn.x.com/um.m3u8' }]), LIST);
  await seed(m3u([{ name: 'TV Um HD', url: 'https://cdn.x.com/um.m3u8' }, { name: 'TV Dois', url: 'https://cdn.x.com/dois.m3u8' }]), LIST2);
  await w.api('POST', '/channels/bulk', { filter: {}, action: 'approve' });
  await w.api('POST', '/publish');
  assert.equal((await catalog()).channels.length, 2);
});

test('mudanças marcam o catálogo para publicar e o cron publica', async () => {
  await seed();
  await w.api('POST', '/channels/bulk', { filter: {}, action: 'approve' });
  await w.q("DELETE FROM settings WHERE key = 'last_publish_at'");
  await w.scheduled();
  assert.equal((await catalog()).channels.length, 6);
  assert.equal((await w.q("SELECT value FROM settings WHERE key = 'catalog_dirty'"))[0].value, '0');
});

test('filtro pela etiqueta adulto e marcação adulto no catálogo', async () => {
  await seed(m3u([{ name: 'Canal XXX', group: 'Adultos', url: 'https://a.x/1.m3u8' }, { name: 'TV Família', url: 'https://a.x/2.m3u8' }]));
  const tagged = (await w.api('GET', '/channels?tag=adulto')).data.channels;
  assert.deepEqual(tagged.map((c) => c.name), ['Canal XXX']);
  assert.deepEqual(tagged[0].tags, ['adulto']);
  await w.api('POST', '/channels/bulk', { filter: {}, action: 'approve' });
  await w.api('POST', '/publish');
  const c = await catalog();
  assert.equal(c.channels.find((x) => x.name === 'Canal XXX').adult, true);
  assert.equal(c.channels.find((x) => x.name === 'TV Família').adult, false);
});

test('configurações: código da casa, intervalo e administradores; registro sem o código', async () => {
  let r = await w.api('PUT', '/settings', { house_code: '12', update_hours: 6 });
  assert.equal(r.status, 400);
  r = await w.api('PUT', '/settings', { house_code: '987654', update_hours: 6 });
  assert.equal(r.status, 200);
  const s = (await w.api('GET', '/settings')).data;
  assert.equal(s.code_set, true);
  assert.equal(s.update_hours, 6);
  assert.equal((await w.api('POST', '/admins', { email: 'Vo@Exemplo.com' })).status, 201);
  assert.deepEqual((await w.api('GET', '/settings')).data.admins.map((a) => a.email), ['vo@exemplo.com']);
  const log = (await w.api('GET', '/log')).data.log;
  assert.ok(log.some((l) => /código da casa/.test(l.action)));
  assert.ok(!JSON.stringify(log).includes('987654'));
});

test('editar canal recusa link que não é http(s)', async () => {
  await seed();
  const [first] = await ids();
  assert.equal((await w.api('PATCH', `/channels/${first}`, { url: 'javascript:alert(1)' })).status, 400);
});
