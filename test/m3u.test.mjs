import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseM3UChunk, parseM3UHeader, entryKey, entryHash, normName } from '../src/importer/m3u.js';
import { suggestTags } from '../src/importer/classify.js';
import { checkPublicUrl, maskUrl } from '../src/lib/urls.js';

const FREE = readFileSync(new URL('./fixtures/freetv-sample.m3u', import.meta.url), 'utf8');

test('lê nome, tvg-id, logo, país, grupo e link de uma lista real', () => {
  const r = parseM3UChunk(FREE, 0, 1000);
  assert.equal(r.done, true);
  assert.equal(r.entries.length + r.invalid.length, 30);
  const first = r.entries[0];
  assert.equal(first.name, 'Kanali 7 Ⓢ');
  assert.equal(first.tvgId, 'Kanali7.al');
  assert.equal(first.tvgName, 'Kanali 7');
  assert.equal(first.logo, 'https://i.imgur.com/rL2v9pM.png');
  assert.equal(first.country, 'AL');
  assert.equal(first.group, 'Albania');
  assert.equal(first.url, 'https://fe.tring.al/delta/105/out/u/1200_1.m3u8');
  assert.equal(first.attrs['tvg-country'], 'AL');
});

test('o cabeçalho #EXTM3U traz os guias sugeridos (x-tvg-url)', () => {
  const h = parseM3UHeader(FREE);
  assert.ok(h.tvgUrls.length > 10);
  assert.match(h.tvgUrls[0], /^https:\/\/epgshare01\.online\//);
});

test('#EXTVLCOPT vira user-agent e referrer; #EXTGRP vale como grupo; aspas simples funcionam', () => {
  const txt = '#EXTM3U\n#EXTINF:-1 tvg-id=\'X.br\' tvg-language="Portuguese",Canal X\n#EXTVLCOPT:http-user-agent=Mozilla/5.0 TV\n#EXTVLCOPT:http-referrer=https://site.br/\n#EXTGRP:Notícias\nhttps://x.br/live.m3u8\n';
  const [e] = parseM3UChunk(txt, 0, 10).entries;
  assert.equal(e.tvgId, 'X.br');
  assert.equal(e.userAgent, 'Mozilla/5.0 TV');
  assert.equal(e.referrer, 'https://site.br/');
  assert.equal(e.group, 'Notícias');
  assert.equal(e.language, 'Portuguese');
});

test('entrada sem link, link ftp e link solto sem #EXTINF vão para inválidos com a linha', () => {
  const txt = '#EXTM3U\n#EXTINF:-1,Sem Link\n#EXTINF:-1,FTP\nftp://x/y.ts\n#EXTINF:-1,Bom\nhttps://ok/a.m3u8\nhttps://solto/b.m3u8\n';
  const r = parseM3UChunk(txt, 0, 10);
  assert.deepEqual(r.entries.map((e) => e.name), ['Bom']);
  assert.deepEqual(r.invalid.map((i) => [i.line, i.name, i.reason]), [
    [2, 'Sem Link', 'entrada sem link'],
    [3, 'FTP', 'link não é http(s)'],
    [7, '', 'link sem #EXTINF antes'],
  ]);
});

test('ler em lotes a partir de nextPos dá o mesmo resultado que ler de uma vez', () => {
  const all = parseM3UChunk(FREE, 0, 1000);
  const parts = [];
  let pos = 0, guard = 0, line = 1, done = false;
  while (!done && guard++ < 100) {
    const r = parseM3UChunk(FREE, pos, 7, line);
    parts.push(...r.entries);
    pos = r.nextPos; line = r.nextLine; done = r.done;
  }
  assert.deepEqual(parts.map((e) => e.url), all.entries.map((e) => e.url));
});

test('lista com finais de linha do Windows e BOM', () => {
  const txt = '\uFEFF#EXTM3U\r\n#EXTINF:-1 group-title="A",Um\r\nhttps://a/1.m3u8\r\n';
  const r = parseM3UChunk(txt, 0, 10);
  assert.equal(r.entries[0].url, 'https://a/1.m3u8');
  assert.equal(r.entries[0].group, 'A');
});

test('a chave é estável: tvg-id ou nome normalizado, mais o grupo, e #2 na repetição', () => {
  const seen = new Map();
  const a = { name: 'Rede Vida HD', tvgId: '', group: 'Religiosos', url: 'https://a/1' };
  const b = { name: 'rede vida hd', tvgId: '', group: 'Religiosos', url: 'https://a/2' };
  const c = { name: 'Outro', tvgId: 'RedeVida.br', group: 'Religiosos', url: 'https://a/3' };
  assert.equal(entryKey(a, seen), 'n:rede vida hd|religiosos');
  assert.equal(entryKey(b, seen), 'n:rede vida hd|religiosos#2');
  assert.equal(entryKey(c, seen), 'i:redevida.br|religiosos');
  assert.equal(normName('  Canal  Ã Ç  '), 'canal a c');
});

test('o resumo muda quando o link muda e não muda quando nada muda', () => {
  const e = { name: 'A', tvgId: 'a', logo: 'l', group: 'g', url: 'https://x/1', attrs: {} };
  assert.equal(entryHash(e), entryHash({ ...e }));
  assert.notEqual(entryHash(e), entryHash({ ...e, url: 'https://x/2' }));
});

test('etiquetas auxiliares: adulto, tv paga e http', () => {
  assert.deepEqual(suggestTags({ name: 'Canal XXX', group: 'Adult', url: 'https://a' }), ['adulto']);
  assert.deepEqual(suggestTags({ name: 'HBO 2', group: 'Filmes', url: 'https://a' }), ['tv-paga']);
  assert.deepEqual(suggestTags({ name: 'Fox Weather', group: '', url: 'https://a' }), []);
  assert.deepEqual(suggestTags({ name: 'TV Brasil', group: '', url: 'http://a/b.m3u8' }), ['http']);
  assert.deepEqual(suggestTags({ name: 'Adult Swim', group: 'Desenhos', url: 'https://a' }), []);
});

test('URL de lista: só endereços públicos http(s)', () => {
  assert.equal(checkPublicUrl('https://raw.githubusercontent.com/x/y.m3u').ok, true);
  for (const bad of ['http://192.168.0.1/x', 'http://10.1.2.3/', 'http://127.0.0.1:8080/', 'http://localhost/a', 'http://[::1]/', 'http://169.254.169.254/latest', 'file:///etc/passwd', 'javascript:alert(1)', 'http://tv.local/a', 'https://user:senha@host.com/a', 'não é url']) {
    assert.equal(checkPublicUrl(bad).ok, false, bad);
  }
});

test('links aparecem mascarados no registro', () => {
  assert.equal(maskUrl('https://x.com/a.m3u?u=1&p=2'), 'https://x.com/a.m3u?…');
  assert.equal(maskUrl('https://x.com/get.php/usuario/senha/123.ts'), 'https://x.com/get.php/…');
  assert.equal(maskUrl('lixo'), '(link inválido)');
});
