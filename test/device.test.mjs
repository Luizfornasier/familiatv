import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker } from './helpers/worker.mjs';
import { setHouseCode } from '../src/auth/device.js';
import { signToken, verifyToken } from '../src/lib/crypto.js';

const SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
let w, env;
before(async () => { w = await startWorker(); env = { ...w.env, SESSION_SECRET: SECRET }; });
after(() => w.close());
beforeEach(async () => {
  await w.env.DB.prepare('DELETE FROM login_attempts').run();
  await w.env.DB.prepare('DELETE FROM settings').run();
});

const login = (code, ip = '203.0.113.7') => w.fetch('/api/device', {
  method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify({ code }),
});

test('token assinado confere e token adulterado não', async () => {
  const t = await signToken(SECRET, { v: 1, iat: 5 });
  assert.deepEqual(await verifyToken(SECRET, t), { v: 1, iat: 5 });
  assert.equal(await verifyToken(SECRET, t.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a'))), null);
  assert.equal(await verifyToken('outro-segredo-qualquer-com-32-caracteres', t), null);
});

test('setHouseCode aceita só 6 a 8 dígitos', async () => {
  await assert.rejects(setHouseCode(env, '12345'), /6 a 8/);
  await assert.rejects(setHouseCode(env, '12ab56'), /6 a 8/);
  await setHouseCode(env, '123456');
});

test('sem código definido, o aparelho recebe 503', async () => {
  const r = await login('123456');
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /código da casa ainda não foi definido/i);
});

test('código certo devolve token que abre o catálogo', async () => {
  await setHouseCode(env, '246810');
  const r = await login('246810');
  assert.equal(r.status, 200);
  const { token } = await r.json();
  const c = await w.fetch('/api/catalog', { headers: { authorization: 'Bearer ' + token } });
  assert.equal(c.status, 200);
  assert.ok(Array.isArray((await c.json()).channels));
});

test('código errado dá 401 e catálogo sem token dá 401', async () => {
  await setHouseCode(env, '246810');
  assert.equal((await login('111111')).status, 401);
  assert.equal((await w.fetch('/api/catalog')).status, 401);
  assert.equal((await w.fetch('/api/catalog', { headers: { authorization: 'Bearer lixo' } })).status, 401);
});

test('depois de 10 erros do mesmo IP, a próxima tentativa dá 429 (outro IP segue livre)', async () => {
  await setHouseCode(env, '246810');
  for (let i = 0; i < 10; i++) assert.equal((await login('000000')).status, 401);
  assert.equal((await login('246810')).status, 429);
  assert.equal((await login('246810', '198.51.100.9')).status, 200);
});

test('trocar o código desconecta os aparelhos (401 no catálogo)', async () => {
  await setHouseCode(env, '246810');
  const { token } = await (await login('246810')).json();
  await setHouseCode(env, '135790');
  const c = await w.fetch('/api/catalog', { headers: { authorization: 'Bearer ' + token } });
  assert.equal(c.status, 401);
  assert.match((await c.json()).error, /código/i);
});

test('sem SESSION_SECRET configurado, o Worker cria um segredo próprio no banco e continua funcionando', async () => {
  const w2 = await startWorker({ noSecret: true, bindings: { ENVIRONMENT: 'development', DEV_ADMIN_EMAIL: 'luiz@exemplo.com' } });
  try {
    const put = await w2.fetch('/api/admin/settings', { method: 'PUT', headers: { 'x-ftv-admin': '1', 'content-type': 'application/json' }, body: JSON.stringify({ house_code: '246810' }) });
    assert.equal(put.status, 200);
    const secret = (await w2.env.DB.prepare("SELECT value FROM settings WHERE key = 'session_secret'").first()).value;
    assert.ok(secret.length >= 32);
    const r = await w2.fetch('/api/device', { method: 'POST', body: JSON.stringify({ code: '246810' }) });
    assert.equal(r.status, 200);
    const { token } = await r.json();
    assert.equal((await w2.fetch('/api/catalog', { headers: { authorization: 'Bearer ' + token } })).status, 200);
    assert.equal((await w2.env.DB.prepare("SELECT value FROM settings WHERE key = 'session_secret'").first()).value, secret);
  } finally { await w2.close(); }
});
