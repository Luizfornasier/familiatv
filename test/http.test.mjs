import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker } from './helpers/worker.mjs';

let w;
before(async () => { w = await startWorker(); });
after(() => w.close());

test('GET /api/health responde ok', async () => {
  const r = await w.fetch('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('cache-control'), /no-store/);
});

test('rota desconhecida da API dá 404 em JSON', async () => {
  const r = await w.fetch('/api/nada');
  assert.equal(r.status, 404);
  assert.ok((await r.json()).error);
});

test('fora da API, o Worker entrega os arquivos do app', async () => {
  const r = await w.fetch('/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /FamiliaTV/);
});

test('a migração cria as tabelas', async () => {
  const { results } = await w.env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const names = results.map((r) => r.name);
  for (const t of ['admins', 'settings', 'sources', 'categories', 'channels', 'import_jobs', 'import_seen', 'import_errors', 'epg_sources', 'epg_programs', 'epg_staging', 'login_attempts', 'audit_log']) {
    assert.ok(names.includes(t), t);
  }
});
