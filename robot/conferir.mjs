// Confere o catálogo antes de publicar: todo .json da pasta precisa ser JSON válido
// e o catalog.json precisa ter a lista de canais. Sai com 1 se algo estiver quebrado.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const dir = process.argv[2] || 'catalog';
let bad = 0;
for (const f of (await readdir(dir)).filter((x) => x.endsWith('.json'))) {
  try {
    const data = JSON.parse(await readFile(join(dir, f), 'utf8'));
    if (f === 'catalog.json' && !(data.live && Array.isArray(data.live.channels))) throw new Error('sem a lista de canais');
  } catch (err) {
    console.error(`Catálogo quebrado: ${f} (${err.message.slice(0, 120)})`);
    bad++;
  }
}
if (bad) { console.error('Publicação cancelada; o site continua com a versão anterior.'); process.exit(1); }
console.log('Catálogo conferido.');
