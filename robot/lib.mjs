// Utilitários do robô: requisições com tempo-limite, fila com concorrência,
// conversão de legendas SRT -> VTT e normalização de texto.

export const UA = `FamiliaTV/1.0 (${process.env.GITHUB_REPOSITORY ? 'https://github.com/' + process.env.GITHUB_REPOSITORY : 'https://github.com/Luizfornasier/familiatv'}; personal public-domain catalog) node-fetch`;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function log(...args) {
  const t = new Date().toISOString().slice(11, 19);
  console.log(`[${t}]`, ...args);
}

/** fetch com tempo-limite e novas tentativas para erros de rede / 429 / 5xx */
export async function http(url, { timeout = 20000, retries = 2, headers = {}, ...opts } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        ...opts,
        headers: { 'User-Agent': UA, ...headers },
        signal: ctrl.signal,
        redirect: 'follow',
      });
      clearTimeout(timer);
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        const ra = parseInt(res.headers.get('retry-after') || '', 10);
        await sleep(ra > 0 && ra < 120 ? ra * 1000 : 3000 * (attempt + 1));
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) await sleep(1000 * (attempt + 1));
    }
  }
  throw lastErr;
}

export async function getJSON(url, opts) {
  const res = await http(url, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${url}`);
  return res.json();
}

/** Executa `fn` sobre cada item com no máximo `limit` tarefas ao mesmo tempo. */
export async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        results[i] = undefined;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Remove acentos, caixa e pontuação para comparar títulos. */
export function norm(s = '') {
  return String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function stripHtml(s = '') {
  return String(Array.isArray(s) ? s.join(' ') : s)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function first(v) {
  return Array.isArray(v) ? v[0] : v;
}

/** Decodifica bytes de legenda tentando UTF-8 e caindo para Latin-1 (comum em .srt antigos). */
export function decodeSubtitle(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('latin1').decode(bytes);
  }
}

const TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;

/** Converte SRT (ou VTT já pronto) em lista de falas {start, end, text}. */
export function parseSubtitle(text) {
  const cues = [];
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx === -1) continue;
    const [a, b] = lines[idx].split('-->');
    const ma = a && a.match(TIME);
    const mb = b && b.match(TIME);
    if (!ma || !mb) continue;
    const toSec = (m) => +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0') / 1000;
    const body = lines
      .slice(idx + 1)
      .join('\n')
      .replace(/\{\\[^}]*\}/g, '') // marcações ASS
      .trim();
    if (body) cues.push({ start: toSec(ma), end: toSec(mb), text: body });
  }
  return cues;
}

function vttTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0');
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
  const r = String(ms % 1000).padStart(3, '0');
  return `${h}:${m}:${s}.${r}`;
}

export function toVTT(cues, note = '') {
  let out = 'WEBVTT\n';
  if (note) out += `\nNOTE ${note}\n`;
  for (const c of cues) {
    out += `\n${vttTime(c.start)} --> ${vttTime(c.end)}\n${c.text}\n`;
  }
  return out;
}

/** Detecta idioma pelo nome do arquivo de legenda. */
export function subtitleLang(name = '') {
  const n = name.toLowerCase();
  if (/(^|[^a-z])(pt|por|ptbr|pt-br|pt_br|brazil\w*|portugu\w*)([^a-z]|$)/.test(n)) return 'pt';
  if (/(^|[^a-z])(en|eng|english|ingles)([^a-z]|$)/.test(n)) return 'en';
  return 'unknown';
}

/** Tira de um título de episódio o nome da série e o número do episódio. */
export function splitEpisode(title = '') {
  const t = title.replace(/\s+/g, ' ').trim();
  const patterns = [
    /^(.*?)[\s\-–:|,]*\bS(\d{1,2})\s*E(\d{1,3})\b.*$/i,
    /^(.*?)[\s\-–:|,]*\b(\d{1,2})x(\d{1,3})\b.*$/i,
    /^(.*?)[\s\-–:|,]*\b(?:season|temporada)\s*(\d{1,2})[\s,\-–:]*(?:episode|ep\.?|epis[oó]dio)\s*(\d{1,3})\b.*$/i,
    /^(.*?)[\s\-–:|,]*\b(?:episode|ep\.?|epis[oó]dio|chapter|cap[ií]tulo|part)\s*#?(\d{1,3})\b(.*)$/i,
    /^(.*?)[\s\-–:|,]*#(\d{1,3})\b(.*)$/,
  ];
  for (const [i, re] of patterns.entries()) {
    const m = t.match(re);
    if (m && m[1] && m[1].trim().length >= 3) {
      const series = m[1].replace(/[\s\-–:|,(]+$/, '').trim();
      if (i <= 2) return { series, season: +m[2], episode: +m[3] };
      return { series, season: 1, episode: +m[2] };
    }
  }
  // "Série - Nome do episódio"
  const dash = t.match(/^(.{3,60}?)\s+[\-–:|]\s+(.+)$/);
  if (dash) return { series: dash[1].trim(), season: 1, episode: null };
  return { series: t, season: 1, episode: null };
}
