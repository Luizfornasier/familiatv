// Sobe o Worker da FamiliaTV no Miniflare com D1 e KV em memória e a migração aplicada.
import { Miniflare } from 'miniflare';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function migrationStatements() {
  const dir = join(ROOT, 'migrations');
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .flatMap((f) => readFileSync(join(dir, f), 'utf8')
      .replace(/--.*$/gm, '')
      .split(/;\s*$/m)
      .map((s) => s.trim())
      .filter(Boolean));
}

/**
 * @param {object} [opts]
 * @param {Record<string,string>} [opts.bindings] variáveis e segredos
 * @param {(req: Request) => Response|Promise<Response>} [opts.outbound] responde aos fetch() externos do Worker
 */
export async function startWorker({ bindings = {}, outbound, noSecret = false } = {}) {
  const handler = { fn: outbound || (() => new Response('sem rede no teste', { status: 599 })) };
  const mf = new Miniflare({
    modules: true,
    scriptPath: join(ROOT, 'src', 'index.js'),
    modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
    compatibilityDate: '2026-08-01',
    compatibilityFlags: ['nodejs_compat'],
    d1Databases: { DB: 'familiatv-test' },
    kvNamespaces: ['KV'],
    bindings: { ...(noSecret ? {} : { SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!' }), ...bindings },
    serviceBindings: { ASSETS: () => new Response('<!doctype html><title>FamiliaTV</title>', { headers: { 'content-type': 'text/html' } }) },
    outboundService: (req) => handler.fn(req),
  });
  const DB = await mf.getD1Database('DB');
  for (const sql of migrationStatements()) await DB.prepare(sql).run();
  const KV = await mf.getKVNamespace('KV');
  const worker = await mf.getWorker();
  return {
    mf,
    env: { DB, KV },
    setOutbound(fn) { handler.fn = fn; },
    fetch: (path, init) => mf.dispatchFetch('https://familiatv.test' + path, init),
    scheduled: (cron = '* * * * *') => worker.scheduled({ cron, scheduledTime: new Date() }),
    close: () => mf.dispose(),
  };
}
