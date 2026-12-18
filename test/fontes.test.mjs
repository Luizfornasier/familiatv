import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slugId, loadFontes } from '../robot/fontes.mjs';

test('slugId tira acentos e evita repetidos', () => {
  assert.equal(slugId('Ação Já!', new Set()), 'acao-ja');
  assert.equal(slugId('Clube TV', new Set(['clube-tv'])), 'clube-tv-2');
  assert.equal(slugId('Clube TV', new Set(['clube-tv', 'clube-tv-2'])), 'clube-tv-3');
  assert.equal(slugId('!!!', new Set()), 'fonte');
});

test('loadFontes sem arquivo usa a lista antiga do config', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ftv-'));
  const f = await loadFontes(dir, [{ name: 'Free-TV', url: 'https://x/pl.m3u8' }]);
  assert.equal(f.fromFile, false);
  assert.deepEqual(f.m3u.map((x) => [x.id, x.url]), [['free-tv', 'https://x/pl.m3u8']]);
  assert.deepEqual(f.epg, []);
  assert.deepEqual(f.channels, {});
});

test('loadFontes ignora pausadas e links que não são http(s)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ftv-'));
  await writeFile(join(dir, 'fontes.json'), JSON.stringify({
    m3u: [
      { id: 'a', name: 'A', url: 'https://a/a.m3u', active: true },
      { id: 'b', name: 'B', url: 'https://b/b.m3u', active: false },
      { id: 'c', name: 'C', url: 'javascript:alert(1)' },
    ],
    epg: [{ id: 'g', name: 'G', url: 'http://g/guide.xml.gz' }],
    channels: { 'Globo.br': { show: true }, 'X.br': { url: 'ftp://nao' } },
  }));
  const f = await loadFontes(dir, [{ name: 'Free-TV', url: 'https://x' }]);
  assert.equal(f.fromFile, true);
  assert.deepEqual(f.m3u.map((x) => x.id), ['a']);
  assert.deepEqual(f.epg.map((x) => x.id), ['g']);
  assert.deepEqual(f.channels, { 'Globo.br': { show: true }, 'X.br': {} });
});

test('loadFontes com JSON quebrado cai no padrão e avisa', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ftv-'));
  await writeFile(join(dir, 'fontes.json'), '{ m3u: [');
  const f = await loadFontes(dir, [{ name: 'Free-TV', url: 'https://x' }]);
  assert.equal(f.fromFile, false);
  assert.match(f.error, /fontes\.json/);
});

import { failureReason } from '../robot/fontes.mjs';

test('failureReason traduz o resultado do teste', () => {
  assert.equal(failureReason({ status: -1, ok: false }), 'timeout');
  assert.equal(failureReason({ status: 0, ok: false }), 'timeout');
  assert.equal(failureReason({ status: 403, ok: false }), 'geo');
  assert.equal(failureReason({ status: 451, ok: false }), 'geo');
  assert.equal(failureReason({ status: 404, ok: false }), 'gone');
  assert.equal(failureReason({ status: 410, ok: false }), 'gone');
  assert.equal(failureReason({ status: 200, ok: false }), 'notStream');
  assert.equal(failureReason({ status: 500, ok: false }), 'http');
});

import { matchXmltvChannels } from '../robot/fontes.mjs';

test('matchXmltvChannels liga canais do guia aos do catálogo', () => {
  const catalog = [
    { id: 'Globo.br', name: 'Globo', country: 'BR' },
    { id: 'TVCultura.br', name: 'TV Cultura', country: 'BR' },
    { id: 'TVCulturaPT.pt', name: 'TV Cultura', country: 'PT' },
    { id: 'News.us', name: 'News 24', country: 'US' },
    { id: 'News.uk', name: 'News 24', country: 'GB' },
    { id: 'free-tv:rede-minas', name: 'Rede Minas', country: 'BR' },
  ];
  const xml = [
    { id: 'Globo.br@SD', names: ['Globo SD'] },
    { id: 'cultura-123', names: ['TV Cultura HD'] },
    { id: 'news', names: ['News 24'] },
    { id: 'rm', names: ['REDE MINAS'] },
    { id: 'zzz', names: ['Canal Desconhecido'] },
  ];
  const m = matchXmltvChannels(xml, catalog);
  assert.equal(m.get('Globo.br@SD'), 'Globo.br');
  assert.equal(m.get('cultura-123'), 'TVCultura.br');
  assert.equal(m.has('news'), false);
  assert.equal(m.get('rm'), 'free-tv:rede-minas');
  assert.equal(m.has('zzz'), false);
});

import http from 'node:http';
import { isAdultEntry, readBodyCapped } from '../robot/fontes.mjs';

test('isAdultEntry pega canal adulto pelo nome ou pelo grupo', () => {
  assert.equal(isAdultEntry('Canal Hot', 'XXX'), true);
  assert.equal(isAdultEntry('Brazzers TV', 'Filmes'), true);
  assert.equal(isAdultEntry('Sexy Hot', ''), true);
  assert.equal(isAdultEntry('Canal +18', 'Variados'), true);
  assert.equal(isAdultEntry('Adult Swim', 'Desenhos'), false);
  assert.equal(isAdultEntry('Rede Minas', 'Brasil'), false);
  assert.equal(isAdultEntry('Essex News', 'UK'), false);
});

function server(handler) {
  return new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => resolve(s)); });
}

test('readBodyCapped desiste de servidor que para no meio', async () => {
  const s = await server((req, res) => { res.writeHead(200); res.write('#EXTM3U\n'); /* nunca termina */ });
  const res = await fetch(`http://127.0.0.1:${s.address().port}/`);
  const t0 = Date.now();
  await assert.rejects(readBodyCapped(res, 1e6, 300), /demorou demais/);
  assert.ok(Date.now() - t0 < 2000);
  s.closeAllConnections(); s.close();
});

test('readBodyCapped corta acima do limite mesmo sem Content-Length', async () => {
  const s = await server((req, res) => { res.writeHead(200); const chunk = Buffer.alloc(64 * 1024, 65); let n = 0; const go = () => { while (n++ < 40) if (!res.write(chunk)) return res.once('drain', go); res.end(); }; go(); });
  const res = await fetch(`http://127.0.0.1:${s.address().port}/`);
  await assert.rejects(readBodyCapped(res, 1024 * 1024, 5000), /passa de 1 MB/);
  s.closeAllConnections(); s.close();
});

test('readBodyCapped devolve o corpo inteiro quando cabe', async () => {
  const s = await server((req, res) => { res.writeHead(200); res.end('#EXTM3U\nok'); });
  const res = await fetch(`http://127.0.0.1:${s.address().port}/`);
  const buf = await readBodyCapped(res, 1024, 2000);
  assert.equal(buf.toString(), '#EXTM3U\nok');
  s.close();
});

import { execFileSync } from 'node:child_process';
test('conferir.mjs barra catálogo quebrado e aceita catálogo bom', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ftv-'));
  const run = () => { try { execFileSync('node', [new URL('../robot/conferir.mjs', import.meta.url).pathname, dir], { stdio: 'pipe' }); return 0; } catch (e) { return e.status; } };
  await writeFile(join(dir, 'catalog.json'), '{"live":{"channels":[]}}');
  await writeFile(join(dir, 'epg.json'), '{"programs":{}}');
  assert.equal(run(), 0);
  await writeFile(join(dir, 'catalog.json'), '<<<<<<< HEAD\n{"live":{}}');
  assert.equal(run(), 1);
  await writeFile(join(dir, 'catalog.json'), '{"live":{"channels":[]}}');
  await writeFile(join(dir, 'fontes-status.json'), '{"m3u": ');
  assert.equal(run(), 1);
});
