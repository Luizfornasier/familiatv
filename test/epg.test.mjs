import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { startAdminWorker, m3u } from './helpers/admin.mjs';
import { parseXmltvChunk, xmltvTime } from '../src/importer/xmltv.js';
import { setHouseCode } from '../src/auth/device.js';

const LIST = 'https://listas.exemplo.com/a.m3u';
const GUIDE = 'https://guias.exemplo.com/guia.xml';

const pad = (n) => String(n).padStart(2, '0');
function xt(unix) {
  const d = new Date(unix * 1000);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00 +0000`;
}
const now = () => Math.floor(Date.now() / 1000);
function guideXml() {
  const t = now() - 1800;
  const prog = (ch, s, title) => `<programme start="${xt(s)}" stop="${xt(s + 3600)}" channel="${ch}"><title lang="pt">${title}</title><desc>Sobre ${title} &amp; mais</desc></programme>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n` +
    `<channel id="Um.br"><display-name>Um</display-name></channel>\n` +
    `<channel id="x-dois"><display-name>TV Dois</display-name></channel>\n` +
    `<channel id="Tres.br"><display-name>Três</display-name></channel>\n` +
    prog('Um.br', t, 'Jornal da Manhã') + '\n' + prog('Um.br', t + 3600, 'Novela') + '\n' +
    prog('x-dois', t, 'Desenho') + '\n' + prog('Um.br', t + 5 * 86400, 'Muito no futuro') + '\n' +
    prog('Tres.br', t, 'Não aprovado') + '\n</tv>\n';
}

let w, mode, body;
before(async () => {
  w = await startAdminWorker({
    bindings: { EPG_CHUNK_BYTES: '300' },
    outbound: (req) => {
      if (req.url === LIST) return new Response(m3u([
        { id: 'Um.br', name: 'Um', url: 'https://cdn.x/um.m3u8' },
        { name: 'TV Dois', url: 'https://cdn.x/dois.m3u8' },
        { id: 'Tres.br', name: 'Três', url: 'https://cdn.x/tres.m3u8' },
      ]));
      if (req.url !== GUIDE) return new Response('', { status: 404 });
      const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
      const range = req.headers.get('range');
      if (mode === 'partial-no-total' && range) {
        return new Response(bytes.slice(0, 300), { status: 206 });
      }
      if (mode === 'range' && range) {
        const [, a, b] = range.match(/bytes=(\d+)-(\d*)/);
        const end = Math.min(bytes.length - 1, b ? +b : bytes.length - 1);
        return new Response(bytes.slice(+a, end + 1), { status: 206, headers: { 'content-range': `bytes ${a}-${end}/${bytes.length}` } });
      }
      return new Response(bytes);
    },
  });
});
after(() => w.close());
beforeEach(async () => {
  for (const t of ['channels', 'categories', 'sources', 'import_jobs', 'import_seen', 'import_errors', 'settings', 'epg_sources', 'epg_programs', 'epg_staging']) await w.q(`DELETE FROM ${t}`);
  await w.env.KV.delete('epg'); await w.env.KV.delete('catalog');
});

async function withCatalog() {
  await w.api('POST', '/sources', { name: 'A', url: LIST });
  await w.drain();
  await w.api('POST', '/channels/bulk', { filter: { q: 'Um' }, action: 'approve' });
  await w.api('POST', '/channels/bulk', { filter: { q: 'Dois' }, action: 'approve' });
}
async function device(path) {
  await setHouseCode({ ...w.env, SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!' }, '123456');
  const { token } = await (await w.fetch('/api/device', { method: 'POST', body: JSON.stringify({ code: '123456' }) })).json();
  return (await w.fetch(path, { headers: { authorization: 'Bearer ' + token } })).json();
}
const idOf = async (name) => (await w.q('SELECT id FROM channels WHERE name = ?', name))[0].id;

test('xmltvTime entende o fuso', () => {
  assert.equal(xmltvTime('20261218090000 -0300'), Date.UTC(2026, 11, 18, 12) / 1000);
  assert.equal(xmltvTime('20261218120000 +0000'), Date.UTC(2026, 11, 18, 12) / 1000);
  assert.equal(xmltvTime('lixo'), null);
});

test('programa cortado entre dois pedaços é lido inteiro', () => {
  const xml = guideXml();
  const cut = xml.indexOf('Novela') - 20;
  const win = { from: now() - 3 * 3600, to: now() + 30 * 3600 };
  const a = parseXmltvChunk(xml.slice(0, cut), win);
  assert.deepEqual(a.channels.map((c) => c.id), ['Um.br', 'x-dois', 'Tres.br']);
  assert.deepEqual(a.programmes.map((p) => p.t), ['Jornal da Manhã']);
  const b = parseXmltvChunk(a.rest + xml.slice(cut), win);
  assert.deepEqual(b.programmes.map((p) => p.t), ['Novela', 'Desenho', 'Não aprovado']);
  assert.equal(b.programmes[0].d, 'Sobre Novela & mais');
});

for (const m of ['range', 'kv', 'gzip']) {
  test(`guia importado em lotes (${m}) liga por tvg-id e por nome e ignora o que está fora da janela`, async () => {
    mode = m === 'range' ? 'range' : 'full';
    body = m === 'gzip' ? new Uint8Array(gzipSync(guideXml())) : guideXml();
    await withCatalog();
    const r = await w.api('POST', '/epg', { name: 'Guia', url: GUIDE });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const steps = await w.drain();
    assert.ok(steps.filter((s) => s === 'epg-parse').length >= (m === 'range' ? 3 : 1), steps.join(','));
    const epg = await device('/api/epg');
    const um = await idOf('Um'), dois = await idOf('TV Dois'), tres = await idOf('Três');
    assert.deepEqual(epg.programs[um].map((p) => p.t), ['Jornal da Manhã', 'Novela']);
    assert.deepEqual(epg.programs[dois].map((p) => p.t), ['Desenho']);
    assert.equal(epg.programs[tres], undefined);
    const [src] = (await w.api('GET', '/epg')).data.sources;
    assert.equal(src.last_status, 'ok');
    assert.equal(src.channels, 2);
    await w.api('POST', '/publish');
    assert.equal((await device('/api/catalog')).epg, true);
  });
}

test('sem guia cadastrado: /api/epg vazio e catálogo sem guia', async () => {
  await withCatalog();
  await w.api('POST', '/publish');
  assert.deepEqual(await device('/api/epg'), { programs: {} });
  assert.equal((await device('/api/catalog')).epg, false);
});

test('link que não é XMLTV falha com explicação', async () => {
  mode = 'full'; body = '<html>oi</html>';
  await withCatalog();
  await w.api('POST', '/epg', { name: 'Ruim', url: GUIDE });
  await w.drain();
  const [src] = (await w.api('GET', '/epg')).data.sources;
  assert.equal(src.last_status, 'failed');
  assert.match(src.last_error, /XMLTV/);
});

test('remover o guia tira a programação', async () => {
  mode = 'full'; body = guideXml();
  await withCatalog();
  const { data } = await w.api('POST', '/epg', { name: 'Guia', url: GUIDE });
  await w.drain();
  assert.equal((await w.api('DELETE', `/epg/${data.id}`)).status, 200);
  assert.deepEqual(await device('/api/epg'), { programs: {} });
});

test('servidor que responde 206 sem dizer o tamanho total: baixa o guia inteiro', async () => {
  mode = 'partial-no-total'; body = guideXml();
  await withCatalog();
  await w.api('POST', '/epg', { name: 'Guia', url: GUIDE });
  await w.drain();
  const epg = await device('/api/epg');
  assert.deepEqual(epg.programs[await idOf('Um')].map((p) => p.t), ['Jornal da Manhã', 'Novela']);
});
