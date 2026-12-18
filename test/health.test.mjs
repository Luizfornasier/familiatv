import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyProbe, HEALTH_CODES } from '../src/health/probe.js';

const O = 'https://familiatv.test';
const U = 'https://cdn.exemplo.com/live/canal.m3u8';
const PL = '#EXTM3U\n#EXT-X-VERSION:3';
const c = (p) => classifyProbe({ url: U, origin: O, ...p }).code;

test('classifyProbe: playlist liberada → ok', () => {
  assert.equal(c({ status: 200, acao: '*', head: PL }), 'ok');
  assert.equal(c({ status: 200, acao: O, head: '\uFEFF  ' + PL }), 'ok');
});

test('classifyProbe: link http → http, sem olhar resposta', () => {
  assert.equal(classifyProbe({ url: 'http://cdn.exemplo.com/a.m3u8', origin: O }).code, 'http');
});

test('classifyProbe: códigos HTTP', () => {
  assert.equal(c({ status: 401 }), 'login');
  assert.equal(c({ status: 403 }), 'forbidden');
  assert.equal(c({ status: 404 }), 'notfound');
  assert.equal(c({ status: 410 }), 'expired');
  assert.equal(c({ status: 503 }), 'down');
  assert.equal(c({ status: 429 }), 'down');
});

test('classifyProbe: 403 em link com chave de acesso → expired', () => {
  const url = 'https://cdn.exemplo.com/live/a.m3u8?token=abc123&expires=1797600000';
  assert.equal(classifyProbe({ url, origin: O, status: 403 }).code, 'expired');
  const jwt = 'https://edge.exemplo.com/eu/123/eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjF9.sig/playlist.m3u8';
  assert.equal(classifyProbe({ url: jwt, origin: O, status: 401 }).code, 'expired');
});

test('classifyProbe: 200 sem liberar a origem → cors', () => {
  assert.equal(c({ status: 200, acao: null, head: PL }), 'cors');
  assert.equal(c({ status: 200, acao: 'https://outro-site.com', head: PL }), 'cors');
});

test('classifyProbe: página HTML com 200 → format', () => {
  assert.equal(c({ status: 200, acao: '*', contentType: 'text/html; charset=utf-8', head: '<!doctype html>' }), 'format');
});

test('classifyProbe: vídeo direto liberado → ok', () => {
  assert.equal(c({ status: 200, acao: '*', contentType: 'video/mp2t', head: '\u0047\u0040' }), 'ok');
  assert.equal(c({ status: 200, acao: '*', contentType: 'application/vnd.apple.mpegurl', head: '' }), 'ok');
});

test('classifyProbe: erro de rede → down; estouro de tempo → timeout', () => {
  assert.equal(c({ error: 'network' }), 'down');
  assert.equal(c({ error: 'timeout' }), 'timeout');
});

test('classifyProbe: detalhe curto e todos os códigos conhecidos', () => {
  const r = classifyProbe({ url: U, origin: O, status: 403 });
  assert.match(r.detail, /403/);
  for (const code of ['ok', 'http', 'login', 'forbidden', 'expired', 'notfound', 'down', 'cors', 'timeout', 'format']) {
    assert.ok(HEALTH_CODES.includes(code), code);
  }
});
