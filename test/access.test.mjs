import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker } from './helpers/worker.mjs';
import { verifyAccessJwt } from '../src/auth/access.js';

const TEAM = 'https://casa.cloudflareaccess.com';
const AUD = 'aud-da-familiatv';
const b64u = (obj) => Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)).toString('base64url');

async function keypair(kid) {
  const k = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', k.publicKey);
  return { kid, privateKey: k.privateKey, jwk: { ...jwk, kid, alg: 'RS256', use: 'sig' } };
}
async function jwt(key, claims) {
  const head = b64u({ alg: 'RS256', kid: key.kid, typ: 'JWT' });
  const body = b64u(claims);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, new TextEncoder().encode(head + '.' + body));
  return head + '.' + body + '.' + Buffer.from(sig).toString('base64url');
}
const now = () => Math.floor(Date.now() / 1000);
const claims = (o = {}) => ({ aud: [AUD], email: 'luiz@exemplo.com', exp: now() + 600, iat: now(), iss: TEAM, type: 'app', ...o });

let good, other, jwks, w;
before(async () => {
  good = await keypair('k1');
  other = await keypair('k2');
  jwks = { keys: [good.jwk] };
  w = await startWorker({
    bindings: { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: 'luiz@exemplo.com, outra@exemplo.com' },
    outbound: (req) => (req.url === TEAM + '/cdn-cgi/access/certs' ? Response.json(jwks) : new Response('não', { status: 404 })),
  });
});
after(() => w.close());

const opts = () => ({ teamDomain: TEAM, aud: AUD, fetchJwks: async () => jwks });

test('JWT válido do Access devolve o e-mail', async () => {
  assert.deepEqual(await verifyAccessJwt(await jwt(good, claims()), opts()), { email: 'luiz@exemplo.com' });
});

test('JWT com audiência errada, vencido, de outro emissor ou assinado por outra chave é recusado', async () => {
  assert.equal(await verifyAccessJwt(await jwt(good, claims({ aud: ['outra'] })), opts()), null);
  assert.equal(await verifyAccessJwt(await jwt(good, claims({ exp: now() - 120 })), opts()), null);
  assert.equal(await verifyAccessJwt(await jwt(good, claims({ iss: 'https://outro.cloudflareaccess.com' })), opts()), null);
  const forged = await jwt({ ...other, kid: 'k1' }, claims());
  assert.equal(await verifyAccessJwt(forged, opts()), null);
  assert.equal(await verifyAccessJwt('a.b.c', opts()), null);
});

const asAdmin = async (path, init = {}, c = claims()) =>
  w.fetch(path, { ...init, headers: { 'cf-access-jwt-assertion': await jwt(good, c), ...(init.headers || {}) } });

test('administrador listado entra no painel', async () => {
  const r = await asAdmin('/api/admin/me');
  assert.equal(r.status, 200);
  assert.equal((await r.json()).email, 'luiz@exemplo.com');
});

test('sem o cabeçalho do Access dá 401; e-mail fora da lista dá 403', async () => {
  assert.equal((await w.fetch('/api/admin/me')).status, 401);
  assert.equal((await asAdmin('/api/admin/me', {}, claims({ email: 'intruso@exemplo.com' }))).status, 403);
});

test('e-mail cadastrado na tabela admins também entra', async () => {
  await w.env.DB.prepare('INSERT INTO admins (email) VALUES (?)').bind('vo@exemplo.com').run();
  assert.equal((await asAdmin('/api/admin/me', {}, claims({ email: 'Vo@Exemplo.com' }))).status, 200);
});

test('mudança sem o cabeçalho X-FTV-Admin é recusada (proteção contra CSRF)', async () => {
  assert.equal((await asAdmin('/api/admin/me', { method: 'POST' })).status, 403);
});

test('sem ACCESS_AUD configurado, a área do administrador fica fechada (503)', async () => {
  const w2 = await startWorker({ bindings: { ACCESS_TEAM_DOMAIN: TEAM, ADMIN_EMAILS: 'luiz@exemplo.com' } });
  try {
    const r = await w2.fetch('/api/admin/me', { headers: { 'cf-access-jwt-assertion': await jwt(good, claims()) } });
    assert.equal(r.status, 503);
  } finally { await w2.close(); }
});

test('modo de desenvolvimento só vale com ENVIRONMENT=development', async () => {
  const dev = await startWorker({ bindings: { ENVIRONMENT: 'development', DEV_ADMIN_EMAIL: 'dev@exemplo.com' } });
  const prod = await startWorker({ bindings: { ENVIRONMENT: 'production', DEV_ADMIN_EMAIL: 'dev@exemplo.com' } });
  try {
    assert.equal((await dev.fetch('/api/admin/me')).status, 200);
    assert.equal((await prod.fetch('/api/admin/me')).status, 503);
  } finally { await dev.close(); await prod.close(); }
});

test('sem ADMIN_EMAILS e sem administradores, o primeiro login válido do Access vira administrador (e só ele)', async () => {
  const w3 = await startWorker({
    bindings: { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD },
    outbound: (req) => (req.url === TEAM + '/cdn-cgi/access/certs' ? Response.json(jwks) : new Response('não', { status: 404 })),
  });
  try {
    const as = async (email) => w3.fetch('/api/admin/me', { headers: { 'cf-access-jwt-assertion': await jwt(good, claims({ email })) } });
    assert.equal((await as('dono@exemplo.com')).status, 200);
    assert.equal((await as('outro@exemplo.com')).status, 403);
    const rows = (await w3.env.DB.prepare('SELECT email FROM admins').all()).results;
    assert.deepEqual(rows.map((r) => r.email), ['dono@exemplo.com']);
  } finally { await w3.close(); }
});
