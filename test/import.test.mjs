import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminWorker, m3u, channelsList } from './helpers/admin.mjs';

const LIST_URL = 'https://listas.exemplo.com/casa.m3u';
let w, served;
before(async () => {
  w = await startAdminWorker({
    outbound: (req) => {
      if (req.url !== LIST_URL) return new Response('não encontrado', { status: 404 });
      if (typeof served === 'function') return served(req);
      return new Response(served, { headers: { 'content-type': 'audio/x-mpegurl' } });
    },
  });
});
after(() => w.close());
beforeEach(async () => {
  for (const t of ['channels', 'categories', 'sources', 'import_jobs', 'import_seen', 'import_errors', 'settings']) await w.q(`DELETE FROM ${t}`);
});

async function addSource(list) {
  served = list;
  const r = await w.api('POST', '/sources', { name: 'Casa', url: LIST_URL });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await w.drain();
  return r.data.id;
}
async function refresh(id, list) {
  served = list;
  assert.equal((await w.api('POST', `/sources/${id}/refresh`)).status, 202);
  return w.drain();
}

test('importação completa cria canais pendentes, categorias e estatísticas da fonte', async () => {
  const list = m3u([...channelsList(5), { name: 'Sem link', url: 'ftp://x/y' }]);
  const id = await addSource(list);
  const rows = await w.q('SELECT name, status, missing, category_id FROM channels ORDER BY id');
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.status === 'pending' && r.missing === 0 && r.category_id));
  const cats = await w.q('SELECT name FROM categories ORDER BY name');
  assert.deepEqual(cats.map((c) => c.name), ['Esportes', 'Notícias']);
  const [src] = await w.q('SELECT * FROM sources WHERE id = ?', id);
  assert.equal(src.last_status, 'ok');
  assert.equal(src.channels, 5);
  assert.equal(src.invalid, 1);
  assert.equal(src.added, 5);
  assert.ok(src.last_ok_at);
  const errs = (await w.api('GET', `/sources/${id}/errors`)).data.errors;
  assert.equal(errs[0].reason, 'link não é http(s)');
  assert.equal((await w.q("SELECT value FROM settings WHERE key = 'catalog_dirty'"))[0].value, '1');
});

test('reimportar a mesma lista não grava nenhum canal', async () => {
  const list = m3u(channelsList(6));
  const id = await addSource(list);
  await w.q("UPDATE channels SET updated_at = '2000-01-01'");
  await refresh(id, list);
  const changed = await w.q("SELECT COUNT(*) AS n FROM channels WHERE updated_at <> '2000-01-01'");
  assert.equal(changed[0].n, 0);
  const [src] = await w.q('SELECT added, changed, removed FROM sources WHERE id = ?', id);
  assert.deepEqual(src, { added: 0, changed: 0, removed: 0 });
});

test('link que muda (token novo) atualiza o canal e mantém a aprovação e as correções', async () => {
  const id = await addSource(m3u(channelsList(3, { urlPrefix: 'https://cdn.exemplo.com/live/token-a/' })));
  await w.q("UPDATE channels SET status = 'approved', name_override = 'Meu Canal' WHERE name = 'Canal 1'");
  await refresh(id, m3u(channelsList(3, { urlPrefix: 'https://cdn.exemplo.com/live/token-b/' })));
  const [c] = await w.q("SELECT status, url, name_override FROM channels WHERE name = 'Canal 1'");
  assert.equal(c.status, 'approved');
  assert.equal(c.name_override, 'Meu Canal');
  assert.match(c.url, /token-b/);
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels'))[0].n, 3);
});

test('link da lista devolvendo 404 ou HTML falha sem mexer nos canais', async () => {
  const id = await addSource(m3u(channelsList(4)));
  await w.q("UPDATE channels SET status = 'approved'");
  for (const bad of [() => new Response('sumiu', { status: 404 }), () => new Response('<html><body>Login</body></html>', { headers: { 'content-type': 'text/html' } }), '']) {
    await refresh(id, bad);
    const [src] = await w.q('SELECT last_status, last_error, channels FROM sources WHERE id = ?', id);
    assert.equal(src.last_status, 'failed');
    assert.match(src.last_error, /HTTP 404|não parece uma lista M3U/);
    assert.equal(src.channels, 4);
    const rows = await w.q('SELECT status, missing FROM channels');
    assert.equal(rows.length, 4);
    assert.ok(rows.every((r) => r.status === 'approved' && r.missing === 0));
  }
});

test('lista que veio cortada (menos da metade) não tira nenhum canal e deixa aviso', async () => {
  const id = await addSource(m3u(channelsList(10)));
  await refresh(id, m3u(channelsList(4)));
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels WHERE missing = 1'))[0].n, 0);
  const [src] = await w.q('SELECT last_status, last_error FROM sources WHERE id = ?', id);
  assert.equal(src.last_status, 'warning');
  assert.match(src.last_error, /menos da metade/);
});

test('canal que saiu da lista fica marcado como fora da lista, e volta se reaparecer', async () => {
  const id = await addSource(m3u(channelsList(10)));
  await refresh(id, m3u(channelsList(10).slice(1)));
  const gone = await w.q('SELECT name FROM channels WHERE missing = 1');
  assert.deepEqual(gone.map((r) => r.name), ['Canal 1']);
  assert.equal((await w.q('SELECT removed FROM sources'))[0].removed, 1);
  await refresh(id, m3u(channelsList(10)));
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels WHERE missing = 1'))[0].n, 0);
});

test('mesmo link repetido na lista conta como duplicado e entra uma vez só', async () => {
  const id = await addSource(m3u([{ name: 'A', url: 'https://x.com/a.m3u8' }, { name: 'A cópia', url: 'https://x.com/a.m3u8' }, { name: 'B', url: 'https://x.com/b.m3u8' }]));
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels'))[0].n, 2);
  assert.equal((await w.q('SELECT duplicates FROM sources WHERE id = ?', id))[0].duplicates, 1);
});

test('lista grande é processada em várias etapas', async () => {
  served = m3u(channelsList(450));
  await w.api('POST', '/sources', { name: 'Grande', url: LIST_URL });
  const steps = await w.drain();
  assert.ok(steps.filter((s) => s === 'parse').length >= 3, steps.join(','));
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels'))[0].n, 450);
});

test('etapa que morreu 3 vezes (limite de CPU) vira falha com explicação', async () => {
  const id = await addSource(m3u(channelsList(2)));
  await w.q("INSERT INTO import_jobs (kind, source_id, state, attempts, lease_until, data) VALUES ('m3u', ?, 'parse', 3, 0, '{}')", id);
  await w.drain();
  const [job] = await w.q("SELECT state, error FROM import_jobs ORDER BY id DESC LIMIT 1");
  assert.equal(job.state, 'failed');
  assert.match(job.error, /limite de processamento/);
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels'))[0].n, 2);
});

test('cadastro recusa link local e nome vazio', async () => {
  assert.equal((await w.api('POST', '/sources', { name: 'X', url: 'http://192.168.0.10/lista.m3u' })).status, 400);
  assert.equal((await w.api('POST', '/sources', { name: '  ', url: LIST_URL })).status, 400);
});

test('lista enviada como arquivo é importada igual', async () => {
  const r = await w.api('POST', '/sources/upload', { name: 'Arquivo', text: m3u(channelsList(3)) });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await w.drain();
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels WHERE source_id = ?', r.data.id))[0].n, 3);
  assert.equal((await w.api('POST', '/sources/upload', { name: 'Ruim', text: 'oi' })).status, 400);
});

test('editar, desativar e remover fonte', async () => {
  const id = await addSource(m3u(channelsList(3)));
  let r = await w.api('PATCH', `/sources/${id}`, { name: 'Casa 2', active: false });
  assert.equal(r.status, 200);
  const [s] = await w.q('SELECT name, active FROM sources WHERE id = ?', id);
  assert.deepEqual(s, { name: 'Casa 2', active: 0 });
  const list = (await w.api('GET', '/sources')).data.sources;
  assert.equal(list[0].url, 'https://listas.exemplo.com/casa.m3u');
  r = await w.api('DELETE', `/sources/${id}`);
  assert.equal(r.status, 200);
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels'))[0].n, 0);
});

test('o cron enfileira as fontes vencidas e avança a fila', async () => {
  const id = await addSource(m3u(channelsList(2)));
  await w.q("UPDATE sources SET last_import_at = datetime('now', '-2 days')");
  served = m3u(channelsList(3));
  for (let i = 0; i < 6; i++) await w.scheduled();
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels WHERE source_id = ?', id))[0].n, 3);
});

test('o administrador pode aceitar uma lista que encolheu de verdade', async () => {
  const id = await addSource(m3u(channelsList(10)));
  await refresh(id, m3u(channelsList(4)));
  served = m3u(channelsList(4));
  assert.equal((await w.api('PATCH', `/sources/${id}`, { accept_shrink: true })).status, 200);
  await w.drain();
  assert.equal((await w.q('SELECT COUNT(*) AS n FROM channels WHERE missing = 1'))[0].n, 6);
  assert.equal((await w.q('SELECT last_status FROM sources WHERE id = ?', id))[0].last_status, 'ok');
});
