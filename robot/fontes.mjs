// Fontes cadastradas pelo administrador no app (fontes.json na raiz do repositório)
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { norm } from './lib.mjs';

const isHttp = (u) => typeof u === 'string' && /^https?:\/\/\S+$/i.test(u.trim());

/** "Clube TV" → "clube-tv" (com -2, -3… se já existir) */
export function slugId(name, taken) {
  const base = String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'fonte';
  let id = base, n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}

function cleanList(list) {
  const taken = new Set();
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || x.active === false || !isHttp(x.url)) continue;
    const id = x.id && !taken.has(x.id) ? String(x.id) : slugId(x.name, taken);
    taken.add(id);
    out.push({ id, name: String(x.name || id), url: x.url.trim(), active: true, added: x.added || null });
  }
  return out;
}

function cleanChannels(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [id, v] of Object.entries(obj)) {
    if (!v || typeof v !== 'object') continue;
    const c = {};
    if (v.show === true) c.show = true;
    if (isHttp(v.url)) c.url = v.url.trim();
    out[id] = c;
  }
  return out;
}

/**
 * Lê fontes.json. Sem o arquivo (ou com ele quebrado) usa as listas antigas do config.
 * @returns {{m3u: object[], epg: object[], channels: object, fromFile: boolean, error?: string}}
 */
export async function loadFontes(rootDir, fallbackPlaylists = []) {
  const fallback = () => ({ m3u: cleanList(fallbackPlaylists), epg: [], channels: {}, fromFile: false });
  let raw;
  try {
    raw = await readFile(join(rootDir, 'fontes.json'), 'utf8');
  } catch {
    return fallback();
  }
  try {
    const data = JSON.parse(raw);
    return { m3u: cleanList(data.m3u), epg: cleanList(data.epg), channels: cleanChannels(data.channels), fromFile: true };
  } catch (err) {
    return { ...fallback(), error: `fontes.json com erro de escrita (${err.message}); usando as listas padrão.` };
  }
}

/** Mescla e grava catalog/fontes-status.json (o passo do guia grava só a parte epg). */
export async function writeFontesStatus(outDir, part) {
  const file = join(outDir, 'fontes-status.json');
  let prev = {};
  try { prev = JSON.parse(await readFile(file, 'utf8')); } catch { /* primeira vez */ }
  const next = { ...prev, ...part, generatedAt: new Date().toISOString() };
  await writeFile(file, JSON.stringify(next));
  return next;
}

/** Motivo de falha a partir do teste do link: timeout | geo | gone | notStream | http */
export function failureReason(t) {
  const st = t && t.status;
  if (!st || st < 0) return 'timeout';
  if (st === 403 || st === 451) return 'geo';
  if (st === 404 || st === 410) return 'gone';
  if (st >= 200 && st < 300) return 'notStream';
  return 'http';
}

const chanKey = (name) => norm(name).replace(/\s*\b(hd|sd|fhd|uhd|4k|720p|1080p)\b\s*$/g, '').replace(/\s+/g, ' ').trim();

/**
 * Liga os canais de um guia XMLTV aos do catálogo: pelo id (sem o "@feed") e, se não houver, pelo nome.
 * Nome repetido em vários canais: fica o do Brasil/português se for um só; senão não liga.
 * @returns {Map<string, string>} id do guia -> id do catálogo
 */
export function matchXmltvChannels(xmlChannels, catalog) {
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const byName = new Map();
  for (const c of catalog) {
    const k = chanKey(c.name);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(c);
  }
  const out = new Map();
  for (const x of xmlChannels) {
    const base = String(x.id || '').split('@')[0];
    if (byId.has(base)) { out.set(x.id, base); continue; }
    for (const n of x.names || []) {
      const cands = byName.get(chanKey(n)) || [];
      const pick = cands.length === 1 ? cands : cands.filter((c) => c.country === 'BR' || c.pt);
      if (pick.length === 1) { out.set(x.id, pick[0].id); break; }
    }
  }
  return out;
}

// Canal adulto numa lista cadastrada (sem tvg-id não há como checar no iptv-org)
const ADULT = /\b(xxx|porn\w*|p0rn|erotic\w*|er[oó]tic\w*|hentai|brazzers|playboy|penthouse|hustler|private ?tv|redlight|venus|dorcel|vivid|sexy ?hot|sex|adult(?:o|os|s)?|adulto|\+ ?18|18 ?\+)(?!\s*swim)\b/i;
export function isAdultEntry(name, group) {
  const txt = `${name || ''} | ${group || ''}`;
  if (/\+ ?18|18 ?\+/.test(txt)) return true;
  return ADULT.test(txt);
}

/** Lê o corpo da resposta com prazo e limite de bytes (Content-Length pode faltar). */
export async function readBodyCapped(res, maxBytes, timeoutMs) {
  const reader = res.body.getReader();
  const parts = [];
  let total = 0, timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('o link demorou demais para responder')), timeoutMs); });
  const mb = Math.round(maxBytes / 1048576);
  try {
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      total += value.length;
      if (total > maxBytes) throw new Error(`passa de ${mb} MB`);
      parts.push(value);
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.length)));
}
