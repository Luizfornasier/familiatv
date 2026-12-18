// Interpretador de listas M3U/M3U8 (#EXTINF, #EXTVLCOPT, #EXTGRP), em lotes retomáveis.
import { fnv1a } from '../lib/crypto.js';

export function normName(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const ATTR_RE = /([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function readAttrs(s) {
  const out = {};
  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(s))) out[m[1].toLowerCase()] = (m[2] != null ? m[2] : m[3]).trim();
  return out;
}

/** "#EXTINF:-1 a="1" b='2',Título, com vírgula" → {attrs, title} (o título começa na 1ª vírgula fora de aspas). */
function splitExtinf(line) {
  const body = line.slice(line.indexOf(':') + 1);
  let q = null, cut = -1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (q) { if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === ',') { cut = i; break; }
  }
  return cut === -1 ? { attrs: readAttrs(body), title: '' } : { attrs: readAttrs(body.slice(0, cut)), title: body.slice(cut + 1).trim() };
}

/** Atributos da linha #EXTM3U (ex.: guias sugeridos em x-tvg-url). */
export function parseM3UHeader(text) {
  const end = text.indexOf('\n');
  const first = (end === -1 ? text : text.slice(0, end)).replace(/^\uFEFF/, '').trim();
  if (!/^#EXTM3U/i.test(first)) return { tvgUrls: [] };
  const a = readAttrs(first);
  const urls = (a['x-tvg-url'] || a['url-tvg'] || '').split(/[,\s]+/).filter((u) => /^https?:\/\//i.test(u));
  return { tvgUrls: urls };
}

function makeEntry(cur, url) {
  const a = cur.attrs;
  return {
    name: cur.title || a['tvg-name'] || '',
    tvgId: a['tvg-id'] || '',
    tvgName: a['tvg-name'] || '',
    logo: a['tvg-logo'] || a['logo'] || '',
    group: a['group-title'] || cur.grp || '',
    country: a['tvg-country'] || '',
    language: a['tvg-language'] || '',
    url,
    userAgent: cur.ua || a['user-agent'] || '',
    referrer: cur.ref || a['referrer'] || '',
    attrs: a,
    line: cur.line,
  };
}

/**
 * Lê até `maxEntries` entradas (válidas + inválidas) a partir de `startPos`.
 * Só para depois de uma linha de link, então a próxima chamada recomeça limpa.
 * @returns {{entries: object[], invalid: {line:number,name:string,reason:string}[], nextPos: number, nextLine: number, done: boolean}}
 */
export function parseM3UChunk(text, startPos = 0, maxEntries = 300, startLine = 1) {
  const entries = [], invalid = [];
  let pos = startPos, lineNo = startLine, cur = null;
  if (pos === 0 && text.charCodeAt(0) === 0xfeff) pos = 1;
  const len = text.length;
  while (pos < len) {
    let end = text.indexOf('\n', pos);
    if (end === -1) end = len;
    const line = text.slice(pos, end).replace(/\r$/, '').trim();
    const here = lineNo;
    pos = end + 1; lineNo++;
    if (!line) continue;
    if (line.charAt(0) === '#') {
      const up = line.slice(0, 12).toUpperCase();
      if (up.startsWith('#EXTINF')) {
        if (cur) invalid.push({ line: cur.line, name: cur.title, reason: 'entrada sem link' });
        const { attrs, title } = splitExtinf(line);
        cur = { attrs, title, line: here };
      } else if (cur && up.startsWith('#EXTVLCOPT')) {
        const opt = line.slice(line.indexOf(':') + 1);
        const eq = opt.indexOf('=');
        const k = opt.slice(0, eq).trim().toLowerCase(), v = opt.slice(eq + 1).trim();
        if (k === 'http-user-agent') cur.ua = v;
        else if (k === 'http-referrer' || k === 'http-referer') cur.ref = v;
      } else if (cur && up.startsWith('#EXTGRP')) {
        cur.grp = line.slice(line.indexOf(':') + 1).trim();
      }
      continue;
    }
    // linha de link
    if (!cur) invalid.push({ line: here, name: '', reason: 'link sem #EXTINF antes' });
    else if (!/^https?:\/\/\S+$/i.test(line)) invalid.push({ line: cur.line, name: cur.title, reason: 'link não é http(s)' });
    else entries.push(makeEntry(cur, line));
    cur = null;
    if (entries.length + invalid.length >= maxEntries) break;
  }
  const done = pos >= len;
  if (done && cur) invalid.push({ line: cur.line, name: cur.title, reason: 'entrada sem link' });
  return { entries, invalid, nextPos: Math.min(pos, len), nextLine: lineNo, done };
}

/**
 * Identidade estável do canal dentro da lista: tvg-id (ou nome) + grupo; repetições ganham #2, #3…
 * `seen` guarda as contagens entre lotes.
 */
export function entryKey(entry, seen) {
  const id = String(entry.tvgId || '').trim().toLowerCase();
  const base = (id ? 'i:' + id : 'n:' + normName(entry.name)) + '|' + normName(entry.group);
  const n = (seen.get(base) || 0) + 1;
  seen.set(base, n);
  return n === 1 ? base : base + '#' + n;
}

export function entryHash(e) {
  return fnv1a(JSON.stringify([e.name, e.tvgId, e.tvgName, e.logo, e.group, e.country, e.language, e.url, e.userAgent || '', e.referrer || '']));
}
