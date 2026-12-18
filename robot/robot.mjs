#!/usr/bin/env node
// Robô do FamiliaTV: monta catalog/catalog.json com
//   - canais de TV aberta testados (API do iptv-org) + lives oficiais do YouTube
//   - filmes e séries em domínio público (Internet Archive), completados pelo TMDB
//   - legendas em português (do próprio Archive, OpenSubtitles ou tradução automática)
// e catalog/epg.json com o guia de programação (rodando com ONLY=epg depois do coletor iptv-org/epg).
// Roda uma vez por dia no GitHub Actions; também pode ser rodado no PC: `node robot/robot.mjs`

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import config from './config.mjs';
import {
  UA, decodeSubtitle, first, getJSON, http, log, norm, parseSubtitle, pool,
  sleep, splitEpisode, stripHtml, subtitleLang, toVTT,
} from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.CATALOG_DIR || join(HERE, '..', 'catalog');
const IPTV = process.env.IPTV_API || 'https://iptv-org.github.io/api';
const ARCHIVE = process.env.ARCHIVE_BASE || 'https://archive.org';
const OS_API = process.env.OS_API || 'https://api.opensubtitles.com/api/v1';
const TMDB = process.env.TMDB_API || 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p';
const EPG_WORK = process.env.EPG_WORK || join(HERE, '..', 'epg-work');
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean); // ex.: ONLY=live | ONLY=epg

const DAY = 86400000;
const now = Date.now();
const olderThan = (iso, days) => !iso || now - Date.parse(iso) > days * DAY;

async function readJSON(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

// ======================================================================
// TV ao vivo
// ======================================================================

const CATEGORY_PT = {
  animation: 'Animação', auto: 'Automóveis', business: 'Negócios', classic: 'Clássicos',
  comedy: 'Comédia', cooking: 'Culinária', culture: 'Cultura', documentary: 'Documentários',
  education: 'Educação', entertainment: 'Entretenimento', family: 'Família', general: 'Variedades',
  interactive: 'Interativos', kids: 'Infantil', legislative: 'Governo e política', lifestyle: 'Estilo de vida',
  movies: 'Filmes', music: 'Música', news: 'Notícias', outdoor: 'Natureza e aventura',
  public: 'Públicos', relax: 'Relaxar', religious: 'Religiosos', science: 'Ciência',
  series: 'Séries', shop: 'Compras', sports: 'Esportes', travel: 'Viagem', weather: 'Clima',
};

/** Testa um link de transmissão. Lê só o começo da resposta. */
async function testStream(s) {
  const headers = { Origin: 'https://tela-livre.github.io' };
  if (s.referrer) headers.Referer = s.referrer;
  if (s.user_agent) headers['User-Agent'] = s.user_agent;
  const result = { status: 0, ok: false, cors: null };
  try {
    const res = await http(s.url, { timeout: config.live.testTimeout, retries: 0, headers });
    result.status = res.status;
    if (res.ok && res.body) {
      const reader = res.body.getReader();
      let got = new Uint8Array(0);
      while (got.length < 2048) {
        const { value, done } = await reader.read();
        if (done) break;
        const merged = new Uint8Array(got.length + value.length);
        merged.set(got);
        merged.set(value, got.length);
        got = merged;
      }
      reader.cancel().catch(() => {});
      const head = new TextDecoder().decode(got.slice(0, 2048));
      const type = res.headers.get('content-type') || '';
      result.ok = head.includes('#EXTM3U') || /video|mp2t|octet-stream|mpegurl/i.test(type);
      const acao = res.headers.get('access-control-allow-origin');
      result.cors = !!acao;
    }
  } catch {
    result.status = -1; // tempo esgotado ou erro de rede
  }
  return result;
}

async function buildLive() {
  const { countries, languages, concurrency } = config.live;
  log('TV ao vivo: baixando listas do iptv-org…');
  const [channels, streams, logos, categories, feeds] = await Promise.all(
    ['channels', 'streams', 'logos', 'categories', 'feeds'].map((n) => getJSON(`${IPTV}/${n}.json`, { timeout: 60000 })),
  );
  // opcionais: se faltarem, o resto segue
  const blocklist = await getJSON(`${IPTV}/blocklist.json`, { timeout: 60000 }).catch(() => []);
  const guides = await getJSON(`${IPTV}/guides.json`, { timeout: 60000 }).catch(() => []);
  const countryList = await getJSON(`${IPTV}/countries.json`, { timeout: 60000 }).catch(() => []);
  const blocked = new Set(blocklist.map((b) => b.channel));

  const byLanguage = new Set(
    feeds.filter((f) => (f.languages || []).some((l) => languages.includes(l))).map((f) => f.channel),
  );
  const chosen = new Map();
  for (const c of channels) {
    if (c.is_nsfw || c.closed || blocked.has(c.id) || isPayTv(c.name)) continue;
    if (countries.includes(c.country) || byLanguage.has(c.id)) chosen.set(c.id, c);
  }
  if (blocked.size) log(`TV ao vivo: ${blocked.size} canais na lista de bloqueio do iptv-org ficam de fora.`);

  const candidates = streams.filter((s) => s.channel && chosen.has(s.channel) && /^https?:\/\//.test(s.url));
  log(`TV ao vivo: ${chosen.size} canais, ${candidates.length} links para testar…`);

  let done = 0;
  const tested = await pool(candidates, concurrency, async (s) => {
    const r = await testStream(s);
    if (++done % 50 === 0) log(`  testados ${done}/${candidates.length}`);
    return { s, r };
  });

  const logoFor = new Map();
  for (const l of logos) {
    if (!chosen.has(l.channel)) continue;
    const prev = logoFor.get(l.channel);
    const score = (l.feed ? 0 : 2) + (l.in_use ? 1 : 0) + (/png|svg/i.test(l.format || '') ? 1 : 0);
    if (!prev || score > prev.score) logoFor.set(l.channel, { url: l.url, score });
  }

  const out = new Map();
  for (const item of tested) {
    if (!item) continue;
    const { s, r } = item;
    const geo = (s.labels || []).some((l) => /geo/i.test(l));
    // Mantém: respondeu OK, ou foi recusado (403/451) — o teste roda nos EUA e
    // muitos canais brasileiros só liberam acesso do Brasil.
    const likelyGeo = r.status === 403 || r.status === 451 || (geo && r.status !== 404);
    if (!r.ok && !likelyGeo) continue;

    const needsHeaders = !!(s.referrer || s.user_agent);
    const insecure = s.url.startsWith('http:');
    const stream = {
      type: 'hls',
      url: s.url,
      quality: s.quality || null,
      verified: r.ok,
      // false = o navegador não consegue tocar (http em site https, cabeçalho especial ou sem CORS)
      web: !(needsHeaders || insecure || (r.ok && r.cors === false)),
    };
    if (needsHeaders) stream.headers = { referrer: s.referrer || null, userAgent: s.user_agent || null };

    const c = chosen.get(s.channel);
    if (!out.has(c.id)) {
      out.set(c.id, {
        id: c.id,
        name: c.name,
        country: c.country,
        categories: (c.categories || []).filter((k) => CATEGORY_PT[k]),
        logo: logoFor.get(c.id)?.url || null,
        streams: [],
      });
    }
    out.get(c.id).streams.push(stream);
  }

  // lives oficiais do YouTube (lista do config)
  for (const y of config.youtube || []) {
    if (!y || !y.channelId) continue;
    const yt = {
      type: 'youtube',
      url: `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(y.channelId)}`,
      quality: null,
      verified: null,
      web: true,
    };
    if (out.has(y.id)) {
      out.get(y.id).streams.push(yt);
    } else {
      const base = chosen.get(y.id);
      out.set(y.id || `yt-${y.channelId}`, {
        id: y.id || `yt-${y.channelId}`,
        name: y.name || (base && base.name) || 'Canal do YouTube',
        country: y.country || (base && base.country) || 'BR',
        categories: (y.categories || (base && base.categories) || []).filter((k) => CATEGORY_PT[k]),
        logo: y.logo || logoFor.get(y.id)?.url || null,
        streams: [yt],
      });
    }
  }

  const rankStream = (x) => (x.web ? 0 : 4) + (x.verified ? 0 : x.verified === null ? 1 : 2) + (x.type === 'youtube' ? 1 : 0);
  const qNum = (q) => parseInt(String(q || '').replace(/\D/g, ''), 10) || 0;
  const list = [...out.values()];
  for (const ch of list) {
    ch.streams.sort((a, b) => rankStream(a) - rankStream(b));
    const playable = ch.streams.filter((s) => s.web);
    const best = (playable.length ? playable : ch.streams).reduce((m, s) => Math.max(m, qNum(s.quality)), 0);
    ch.quality = best ? `${best}p` : null;
    ch.online = ch.streams.some((s) => s.verified === true);
    if (CHANNEL_KIDS(ch)) ch.kids = true;
  }
  list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  const used = new Set(list.flatMap((c) => c.categories));
  const cats = categories
    .filter((k) => used.has(k.id))
    .map((k) => ({ id: k.id, name: CATEGORY_PT[k.id] || k.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const usedCountries = new Set(list.map((c) => c.country));
  const countriesOut = [...usedCountries].map((code) => {
    const c = countryList.find((x) => x.code === code);
    return { code, name: COUNTRY_PT[code] || (c && c.name) || code, flag: (c && c.flag) || '' };
  }).sort((a, b) => (a.code === 'BR' ? -1 : b.code === 'BR' ? 1 : a.name.localeCompare(b.name, 'pt-BR')));

  await writeEpgChannels(guides, new Set(list.map((c) => c.id)));

  const web = list.filter((c) => c.streams.some((s) => s.web)).length;
  log(`TV ao vivo: ${list.length} canais mantidos (${web} tocam no navegador).`);
  return { categories: cats, countries: countriesOut, channels: list };
}

/** Marca de TV paga (config.live.excludeNames). Canais do Pluto TV, gratuitos e oficiais, nunca entram aqui. */
function isPayTv(name = '') {
  if (/pluto/i.test(name)) return false;
  const n = ` ${name} `.toLowerCase();
  return (config.live.excludeNames || []).some((x) => {
    if (x.charAt(0) === '=') return name.trim().toLowerCase() === x.slice(1).trim().toLowerCase();
    const k = x.toLowerCase().trim();
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).test(n);
  });
}

const COUNTRY_PT = { BR: 'Brasil', PT: 'Portugal', AO: 'Angola', MZ: 'Moçambique', CV: 'Cabo Verde', US: 'Estados Unidos', GB: 'Reino Unido', ES: 'Espanha', FR: 'França', IT: 'Itália', DE: 'Alemanha', AR: 'Argentina', MX: 'México' };
const CHANNEL_KIDS = (ch) => ch.categories.some((k) => config.live.kidsCategories.includes(k));

// ======================================================================
// Guia de programação (EPG)
// ======================================================================

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Lista os canais com guia conhecido, no formato do coletor iptv-org/epg (channels.xml). */
async function writeEpgChannels(guides, ids) {
  const pick = new Map();
  for (const g of guides) {
    if (!ids.has(g.channel)) continue;
    const prev = pick.get(g.channel);
    const score = (g.lang === 'pt' ? 2 : 0) + (g.feed ? 0 : 1);
    if (!prev || score > prev.score) pick.set(g.channel, { g, score });
  }
  await mkdir(EPG_WORK, { recursive: true });
  const lines = [...pick.values()].map(({ g }) =>
    `  <channel site="${xmlEsc(g.site)}" lang="${xmlEsc(g.lang || 'pt')}" xmltv_id="${xmlEsc(g.channel + (g.feed ? '@' + g.feed : ''))}" site_id="${xmlEsc(g.site_id)}">${xmlEsc(g.site_name || g.channel)}</channel>`);
  await writeFile(join(EPG_WORK, 'channels.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<channels>\n${lines.join('\n')}\n</channels>\n`);
  log(`Guia: ${pick.size} canais têm guia conhecido (epg-work/channels.xml).`);
}

function xmlText(s = '') {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&').trim();
}

/** "20261218063000 -0300" → segundos Unix */
function xmltvTime(v = '') {
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/);
  if (!m) return null;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  let off = 0;
  if (m[7]) off = (m[7][0] === '-' ? -1 : 1) * (+m[7].slice(1, 3) * 60 + +m[7].slice(3)) * 60000;
  return Math.round((utc - off) / 1000);
}

/** Lê o guide.xml do coletor e grava catalog/epg.json com as próximas horas. */
async function buildEpg() {
  const file = process.env.EPG_FILE || join(EPG_WORK, 'guide.xml');
  let raw;
  try {
    raw = await readFile(file);
  } catch {
    log(`Guia: ${file} não existe (o coletor não rodou ou falhou); mantendo o guia anterior.`);
    return;
  }
  const xml = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8');
  const nowS = Math.floor(Date.now() / 1000);
  const from = nowS - 3 * 3600, to = nowS + config.epg.hours * 3600;
  const programs = {};
  let n = 0;
  const re = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const get = (a) => { const x = attrs.match(new RegExp(`${a}="([^"]*)"`)); return x ? x[1] : ''; };
    const s = xmltvTime(get('start')), e = xmltvTime(get('stop'));
    if (!s || !e || e < from || s > to) continue;
    const ch = xmlText(get('channel')).split('@')[0];
    const title = (m[2].match(/<title\b[^>]*>([\s\S]*?)<\/title>/) || [])[1];
    if (!ch || !title) continue;
    const desc = (m[2].match(/<desc\b[^>]*>([\s\S]*?)<\/desc>/) || [])[1];
    (programs[ch] ||= []).push({ s, e, t: xmlText(title), ...(desc ? { d: xmlText(desc).slice(0, 240) } : {}) });
    n++;
  }
  for (const k of Object.keys(programs)) programs[k].sort((a, b) => a.s - b.s);
  await writeFile(join(OUT, 'epg.json'), JSON.stringify({ generatedAt: new Date().toISOString(), programs }));
  log(`Guia: ${n} programas de ${Object.keys(programs).length} canais gravados em epg.json.`);
}

// ======================================================================
// Internet Archive
// ======================================================================

async function searchArchive(q, rows) {
  const params = new URLSearchParams({ q, rows: String(rows), page: '1', output: 'json' });
  for (const f of ['identifier', 'title', 'downloads', 'year']) params.append('fl[]', f);
  params.append('sort[]', 'downloads desc');
  const data = await getJSON(`${ARCHIVE}/advancedsearch.php?${params}`, { timeout: 45000 });
  return data?.response?.docs || [];
}

const VIDEO_RANK = ['h.264', 'h.264 ia', 'mpeg4', '512kb mpeg4', 'h.264 hd'];

function parseDuration(v) {
  if (v == null) return null;
  const s = String(v);
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s));
  const parts = s.split(':').map(Number);
  if (parts.some(isNaN)) return null;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function fileUrl(id, name) {
  return `${ARCHIVE}/download/${encodeURIComponent(id)}/${name.split('/').map(encodeURIComponent).join('/')}`;
}

async function fetchItem(id) {
  const md = await getJSON(`${ARCHIVE}/metadata/${encodeURIComponent(id)}`, { timeout: 30000 });
  const files = md.files || [];
  const videos = files
    .filter((f) => /\.mp4$/i.test(f.name))
    .map((f) => {
      const r = VIDEO_RANK.indexOf(String(f.format || '').toLowerCase());
      return { f, rank: r === -1 ? 9 : r, size: +f.size || 0 };
    })
    .sort((a, b) => a.rank - b.rank || a.size - b.size);
  if (!videos.length) return null;
  const v = videos[0].f;
  // versão econômica: o MP4 menor, se for outro arquivo
  const small = videos.slice().sort((a, b) => (a.size || 9e12) - (b.size || 9e12))[0].f;
  const m = md.metadata || {};
  const year = parseInt(String(first(m.year) || first(m.date) || '').slice(0, 4), 10) || null;
  return {
    id,
    title: stripHtml(first(m.title) || id),
    year,
    desc: stripHtml(m.description || '').slice(0, 600),
    video: fileUrl(id, v.name),
    videoLow: small.name !== v.name ? fileUrl(id, small.name) : null,
    duration: parseDuration(v.length) || parseDuration(m.runtime),
    language: [].concat(m.language || []).join(', ') || null,
    subtitleFiles: files
      .filter((f) => /\.(srt|vtt)$/i.test(f.name))
      .map((f) => ({ url: fileUrl(id, f.name), lang: subtitleLang(f.name) })),
  };
}

async function buildArchive(state) {
  const items = new Map(); // id -> { meta, collections:Set, popularity }
  const add = (doc, collId) => {
    const prev = items.get(doc.identifier);
    if (prev) prev.collections.add(collId);
    else items.set(doc.identifier, { id: doc.identifier, collections: new Set([collId]), popularity: +doc.downloads || 0 });
  };

  for (const c of config.collections) {
    try {
      const docs = await searchArchive(`${c.query || `collection:(${c.id})`} AND mediatype:(movies)`, c.max);
      log(`Archive: ${c.label} → ${docs.length} itens`);
      docs.forEach((d) => add(d, c.id));
    } catch (err) {
      log(`Archive: falha ao buscar ${c.id}: ${err.message}`);
    }
  }

  if (config.portugueseRow) {
    const colls = config.collections.map((c) => c.id).join(' OR ');
    try {
      const docs = await searchArchive(
        `mediatype:(movies) AND collection:(${colls}) AND language:(por OR portuguese OR "português" OR pt OR "pt-br")`,
        config.portugueseRow.max,
      );
      log(`Archive: ${config.portugueseRow.label} → ${docs.length} itens`);
      docs.forEach((d) => add(d, '_pt'));
    } catch (err) {
      log(`Archive: falha na busca em português: ${err.message}`);
    }
  }

  state.meta ||= {};
  const list = [...items.values()];
  const toFetch = list.filter((it) => olderThan(state.meta[it.id]?.fetchedAt, config.metadataRefreshDays));
  log(`Archive: ${list.length} itens no total, ${toFetch.length} precisam de dados novos…`);
  let done = 0;
  await pool(toFetch, config.archiveConcurrency, async (it) => {
    try {
      const meta = await fetchItem(it.id);
      state.meta[it.id] = { fetchedAt: new Date().toISOString(), item: meta };
    } catch (err) {
      if (!state.meta[it.id]) state.meta[it.id] = { fetchedAt: null, item: null };
    }
    if (++done % 50 === 0) log(`  dados de ${done}/${toFetch.length}`);
  });

  for (const it of list) it.meta = state.meta[it.id]?.item || null;
  return list.filter((it) => it.meta);
}

// ======================================================================
// Legendas
// ======================================================================

async function saveSubtitle(id, cues, kind, state) {
  if (!cues.length) return false;
  const rel = `subs/${id.replace(/[^\w.-]/g, '_')}.pt.vtt`;
  await writeFile(join(OUT, rel), toVTT(cues, `origem: ${kind}`));
  state.subs[id] = { ...(state.subs[id] || {}), pt: rel, kind };
  return true;
}

async function downloadText(url, headers) {
  const res = await http(url, { timeout: 30000, headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return decodeSubtitle(await res.arrayBuffer());
}

/** Camada 1: legenda em português que já vem no item do Archive. */
async function subsFromArchive(entries, state) {
  const todo = entries.filter((e) => !state.subs[e.id]?.pt && e.meta.subtitleFiles.some((f) => f.lang === 'pt'));
  let n = 0;
  await pool(todo, 4, async (e) => {
    const f = e.meta.subtitleFiles.find((x) => x.lang === 'pt');
    try {
      const cues = parseSubtitle(await downloadText(f.url));
      if (await saveSubtitle(e.id, cues, 'archive', state)) n++;
    } catch { /* tenta de novo amanhã */ }
  });
  log(`Legendas: ${n} vindas do próprio Archive.`);
}

/** Camada 2: OpenSubtitles. */
async function subsFromOpenSubtitles(entries, state, wantEnglish) {
  const key = process.env.OPENSUBTITLES_API_KEY;
  if (!key) {
    log('Legendas: OpenSubtitles pulado (OPENSUBTITLES_API_KEY não configurada).');
    return;
  }
  const base = { 'Api-Key': key, 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json' };
  let token = null;
  if (process.env.OPENSUBTITLES_USERNAME && process.env.OPENSUBTITLES_PASSWORD) {
    try {
      const res = await http(`${OS_API}/login`, {
        method: 'POST',
        headers: base,
        body: JSON.stringify({ username: process.env.OPENSUBTITLES_USERNAME, password: process.env.OPENSUBTITLES_PASSWORD }),
      });
      const data = await res.json();
      token = data.token || null;
      if (!token) log(`Legendas: login no OpenSubtitles falhou (${res.status}).`);
    } catch (err) {
      log(`Legendas: login no OpenSubtitles falhou: ${err.message}`);
    }
  }
  const auth = token ? { ...base, Authorization: `Bearer ${token}` } : base;

  const { openSubtitlesDownloads, openSubtitlesSearches, retryDays } = config.subtitles;
  const queue = entries
    .filter((e) => e.kind === 'movie' && !state.subs[e.id]?.pt && olderThan(state.subs[e.id]?.triedOS, retryDays))
    .sort((a, b) => b.popularity - a.popularity);

  let searches = 0;
  let downloads = 0;
  let found = 0;
  const langs = wantEnglish ? 'en,pt-br,pt-pt' : 'pt-br,pt-pt';

  for (const e of queue) {
    if (searches >= openSubtitlesSearches || downloads >= openSubtitlesDownloads) break;
    searches++;
    state.subs[e.id] = { ...(state.subs[e.id] || {}), triedOS: new Date().toISOString() };
    const cleanTitle = e.meta.title.replace(/\(\d{4}\)/, '').replace(/\[.*?\]/g, '').trim();
    const params = new URLSearchParams({ query: cleanTitle, languages: langs, type: 'movie' });
    if (e.meta.year) params.set('year', String(e.meta.year));
    let results = [];
    try {
      const res = await http(`${OS_API}/subtitles?${params}`, { headers: auth, timeout: 20000 });
      if (res.ok) results = (await res.json()).data || [];
      else if (res.status === 429) { await sleep(5000); continue; }
    } catch { continue; }
    await sleep(350);

    const want = norm(cleanTitle);
    const match = results.filter((r) => {
      const fd = r.attributes?.feature_details || {};
      const t = norm(fd.title || fd.movie_name || '');
      const yearOk = !e.meta.year || !fd.year || Math.abs(fd.year - e.meta.year) <= 1;
      return yearOk && t && (t === want || t.includes(want) || want.includes(t));
    });
    const pick = (codes) => match
      .filter((r) => codes.includes(r.attributes?.language))
      .sort((a, b) => (b.attributes.download_count || 0) - (a.attributes.download_count || 0))[0];
    const pt = pick(['pt-BR', 'pt-br']) || pick(['pt-PT', 'pt-pt', 'pt']);

    if (!pt) {
      const en = wantEnglish && pick(['en']);
      if (en) state.subs[e.id].osEnglishFile = en.attributes.files?.[0]?.file_id || null;
      continue;
    }
    const fileId = pt.attributes.files?.[0]?.file_id;
    if (!fileId) continue;
    try {
      const res = await http(`${OS_API}/download`, { method: 'POST', headers: auth, body: JSON.stringify({ file_id: fileId }) });
      const data = await res.json();
      if (!data.link) {
        log(`Legendas: OpenSubtitles recusou o download (${res.status}) — cota do dia provavelmente acabou.`);
        break;
      }
      downloads++;
      const cues = parseSubtitle(await downloadText(data.link));
      if (await saveSubtitle(e.id, cues, 'opensubtitles', state)) found++;
      if (data.remaining !== undefined && data.remaining <= 0) break;
      await sleep(500);
    } catch (err) {
      log(`Legendas: erro ao baixar de OpenSubtitles: ${err.message}`);
    }
  }
  log(`Legendas: OpenSubtitles — ${searches} buscas, ${downloads} downloads, ${found} legendas novas.`);
}

/** Camada 3: tradução automática de legenda em inglês (LibreTranslate). */
async function subsFromTranslation(entries, state) {
  const url = process.env.LIBRETRANSLATE_URL;
  if (!url) {
    log('Legendas: tradução automática desligada (LIBRETRANSLATE_URL não configurada).');
    return;
  }
  const target = process.env.LIBRETRANSLATE_TARGET || 'pt';
  const apiKey = process.env.LIBRETRANSLATE_API_KEY || undefined;
  const osKey = process.env.OPENSUBTITLES_API_KEY;
  const { machineTranslationsPerRun, retryDays } = config.subtitles;

  const queue = entries
    .filter((e) => !state.subs[e.id]?.pt && olderThan(state.subs[e.id]?.triedMT, retryDays))
    .filter((e) => e.meta.subtitleFiles.some((f) => f.lang !== 'pt') || state.subs[e.id]?.osEnglishFile)
    .sort((a, b) => b.popularity - a.popularity)
    .slice(0, machineTranslationsPerRun);

  let n = 0;
  for (const e of queue) {
    state.subs[e.id] = { ...(state.subs[e.id] || {}), triedMT: new Date().toISOString() };
    try {
      let text;
      const src = e.meta.subtitleFiles.find((f) => f.lang === 'en') || e.meta.subtitleFiles.find((f) => f.lang === 'unknown');
      if (src) text = await downloadText(src.url);
      else if (osKey) {
        const res = await http(`${OS_API}/download`, {
          method: 'POST',
          headers: { 'Api-Key': osKey, 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ file_id: state.subs[e.id].osEnglishFile }),
        });
        const data = await res.json();
        if (!data.link) continue;
        text = await downloadText(data.link);
      } else continue;

      const cues = parseSubtitle(text);
      for (let i = 0; i < cues.length; i += 40) {
        const batch = cues.slice(i, i + 40);
        const res = await http(`${url.replace(/\/$/, '')}/translate`, {
          method: 'POST',
          timeout: 60000,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: batch.map((c) => c.text), source: 'en', target, format: 'text', api_key: apiKey }),
        });
        const data = await res.json();
        const out = [].concat(data.translatedText || []);
        if (out.length !== batch.length) throw new Error('resposta de tradução incompleta');
        batch.forEach((c, k) => { c.text = out[k]; });
      }
      if (await saveSubtitle(e.id, cues, 'traducao-automatica', state)) n++;
    } catch (err) {
      log(`Legendas: tradução falhou para ${e.id}: ${err.message}`);
    }
  }
  log(`Legendas: ${n} traduzidas automaticamente.`);
}

// ======================================================================
// TMDB: gênero, sinopse em português, elenco e capas
// ======================================================================

async function enrichTmdb(movies, series, state) {
  const key = process.env.TMDB_API_KEY;
  state.tmdb ||= {};
  const attach = () => {
    for (const m of movies) { const c = state.tmdb[`m:${m.id}`]; if (c && c.data) m.tmdb = c.data; }
    for (const s of series) { const c = state.tmdb[`s:${norm(s.title)}`]; if (c && c.data) s.tmdb = c.data; }
  };
  if (!key) {
    log('TMDB: pulado (TMDB_API_KEY não configurada).');
    attach();
    return;
  }
  const bearer = key.length > 40; // token de leitura (v4) ou chave curta (v3)
  let budget = config.tmdb.requestsPerRun;
  const call = async (path, params) => {
    if (budget-- <= 0) throw new Error('cota da execução');
    const q = new URLSearchParams({ language: 'pt-BR', ...params, ...(bearer ? {} : { api_key: key }) });
    return getJSON(`${TMDB}${path}?${q}`, { timeout: 20000, headers: bearer ? { Authorization: `Bearer ${key}` } : {} });
  };
  const img = (p, size) => (p ? `${TMDB_IMG}/${size}${p}` : null);
  const yearOf = (d) => parseInt(String(d || '').slice(0, 4), 10) || null;
  const clean = (t) => t.replace(/\(\d{4}\)/g, '').replace(/\[.*?\]/g, '').replace(/\s+/g, ' ').trim();

  async function lookup(kind, title, year) {
    const want = norm(clean(title));
    const params = { query: clean(title) };
    if (year) params[kind === 'movie' ? 'year' : 'first_air_date_year'] = String(year);
    let res = (await call(`/search/${kind}`, params)).results || [];
    if (!res.length && year) res = (await call(`/search/${kind}`, { query: clean(title) })).results || [];
    const hit = res.find((r) => {
      const names = [r.title, r.original_title, r.name, r.original_name].filter(Boolean).map(norm);
      const y = yearOf(r.release_date || r.first_air_date);
      const yearOk = !year || !y || Math.abs(y - year) <= 1;
      return yearOk && names.some((n) => n === want || (want.length > 6 && (n.includes(want) || want.includes(n))));
    });
    if (!hit) return null;
    const d = await call(`/${kind}/${hit.id}`, { append_to_response: 'credits' });
    return {
      tmdbId: d.id,
      title: d.title || d.name || null,
      original: d.original_title || d.original_name || null,
      overview: d.overview || null,
      genres: (d.genres || []).map((g) => g.name),
      cast: ((d.credits && d.credits.cast) || []).slice(0, 5).map((c) => c.name),
      poster: img(d.poster_path, 'w342'),
      backdrop: img(d.backdrop_path, 'w780'),
      year: yearOf(d.release_date || d.first_air_date),
    };
  }

  const fresh = (c) => c && (c.data ? !olderThan(c.at, 180) : !olderThan(c.at, config.tmdb.retryDays));
  const todo = [
    ...movies.map((m) => ({ k: `m:${m.id}`, kind: 'movie', title: m.title, year: m.year, pop: m.pop })),
    ...series.map((s) => ({ k: `s:${norm(s.title)}`, kind: 'tv', title: s.title, year: s.year, pop: s.pop })),
  ].filter((t) => !fresh(state.tmdb[t.k])).sort((a, b) => b.pop - a.pop);

  let found = 0, done = 0;
  for (const t of todo) {
    try {
      const data = await lookup(t.kind, t.title, t.year);
      state.tmdb[t.k] = { at: new Date().toISOString(), data };
      if (data) found++;
      done++;
    } catch (err) {
      if (err.message === 'cota da execução') break;
      if (/HTTP 401/.test(err.message)) { log('TMDB: chave recusada (401). Confira o segredo TMDB_API_KEY.'); break; }
    }
  }
  log(`TMDB: ${done} títulos consultados, ${found} encontrados; ${todo.length - done} ficam para a próxima execução.`);
  attach();
}

// ======================================================================
// Montagem do catálogo
// ======================================================================

function assemble(entries, state) {
  const typeOf = Object.fromEntries(config.collections.map((c) => [c.id, c.type]));
  const movies = [];
  const episodes = [];
  for (const e of entries) {
    const colls = [...e.collections];
    const isSeries = colls.some((c) => typeOf[c] === 'series') && !colls.some((c) => typeOf[c] === 'movie');
    const sub = state.subs[e.id]?.pt ? { pt: state.subs[e.id].pt, kind: state.subs[e.id].kind } : null;
    const base = {
      id: e.id,
      title: e.meta.title,
      year: e.meta.year,
      desc: e.meta.desc,
      poster: `${ARCHIVE}/services/img/${encodeURIComponent(e.id)}`,
      video: e.meta.video,
      videoLow: e.meta.videoLow || null,
      duration: e.meta.duration,
      sub,
      pop: e.popularity,
    };
    if (isSeries) episodes.push({ ...base, collections: colls });
    else movies.push({ ...base, collections: colls });
  }
  movies.sort((a, b) => b.pop - a.pop);

  // agrupa episódios em séries pelo nome
  const groups = new Map();
  for (const ep of episodes) {
    const { series, season, episode } = splitEpisode(ep.title);
    const key = norm(series) || norm(ep.title);
    if (!groups.has(key)) groups.set(key, { names: new Map(), eps: [], collections: new Set() });
    const g = groups.get(key);
    g.names.set(series, (g.names.get(series) || 0) + 1);
    g.eps.push({ ...ep, season, episode });
    ep.collections.forEach((c) => g.collections.add(c));
  }
  const series = [...groups.entries()].map(([key, g]) => {
    const title = [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0];
    g.eps.sort((a, b) => (a.season - b.season) || ((a.episode ?? 1e9) - (b.episode ?? 1e9)) || a.title.localeCompare(b.title));
    return {
      id: `serie-${key.replace(/\s+/g, '-')}`.slice(0, 80),
      title,
      poster: g.eps[0].poster,
      desc: g.eps.find((x) => x.desc)?.desc || '',
      year: g.eps.map((x) => x.year).filter(Boolean).sort()[0] || null,
      collections: [...g.collections],
      pop: g.eps.reduce((s, x) => s + x.pop, 0),
      episodes: g.eps.map(({ collections, ...rest }) => rest),
    };
  }).sort((a, b) => b.pop - a.pop);

  const collections = config.collections.map(({ id, label, type, kids }) => ({ id, label, type, kids: !!kids }));
  if (config.portugueseRow) collections.unshift({ id: '_pt', label: config.portugueseRow.label, type: 'mixed' });
  return { movies, series, collections };
}

// ======================================================================

async function main() {
  await mkdir(join(OUT, 'subs'), { recursive: true });
  if (ONLY.length === 1 && ONLY[0] === 'epg') { await buildEpg(); return; }

  const previous = await readJSON(join(OUT, 'catalog.json'), {});
  const state = await readJSON(join(OUT, 'state.json'), {});
  state.subs ||= {};

  let live = previous.live || { categories: [], countries: [], channels: [] };
  if (!ONLY.length || ONLY.includes('live')) {
    try {
      live = await buildLive();
    } catch (err) {
      log(`TV ao vivo: falhou (${err.message}); mantendo a lista anterior.`);
    }
  }

  let vod = { movies: previous.movies || [], series: previous.series || [], collections: previous.collections || [], genres: previous.genres || [] };
  if (!ONLY.length || ONLY.includes('vod')) {
    try {
      const entries = await buildArchive(state);
      const typeOf = Object.fromEntries(config.collections.map((c) => [c.id, c.type]));
      for (const e of entries) e.kind = [...e.collections].some((c) => typeOf[c] === 'movie') ? 'movie' : 'episode';
      if (entries.length) {
        const wantEnglish = !!process.env.LIBRETRANSLATE_URL;
        await subsFromArchive(entries, state);
        await subsFromOpenSubtitles(entries, state, wantEnglish);
        await subsFromTranslation(entries, state);
        vod = assemble(entries, state);
        await enrichTmdb(vod.movies, vod.series, state);
        keepPublicDomain(vod);
        vod.genres = genreList(vod.movies, vod.series);
      } else {
        log('Archive: nenhum item obtido; mantendo filmes e séries anteriores.');
      }
    } catch (err) {
      log(`Archive: falhou (${err.message}); mantendo filmes e séries anteriores.`);
    }
  }

  const catalog = { generatedAt: new Date().toISOString(), kidsGenres: config.tmdb.kidsGenres, live, ...vod };
  await writeFile(join(OUT, 'catalog.json'), JSON.stringify(catalog));
  await writeFile(join(OUT, 'state.json'), JSON.stringify(state));
  if (ONLY.includes('epg')) await buildEpg();
  const withSub = catalog.movies.filter((m) => m.sub).length + catalog.series.reduce((s, x) => s + x.episodes.filter((e) => e.sub).length, 0);
  log(`Pronto: ${live.channels.length} canais, ${catalog.movies.length} filmes, ${catalog.series.length} séries, ${withSub} vídeos com legenda PT.`);
}

/** Mantém só o que já está em domínio público pela lei brasileira (70 anos após o lançamento). */
function keepPublicDomain(vod) {
  const maxYear = new Date().getFullYear() - (config.publicDomainYears || 70) - 1;
  const yearOf = (x, fallback) => x.year || (x.tmdb && x.tmdb.year) || fallback || null;
  const ok = (y) => !!y && y <= maxYear;
  const before = { m: vod.movies.length, s: vod.series.length };
  vod.movies = vod.movies.filter((m) => ok(yearOf(m)));
  vod.series = vod.series
    .map((s) => {
      const sy = s.tmdb && s.tmdb.year;
      // série: vale o ano do episódio; sem ano, vale o ano de estreia da série no TMDB
      const episodes = s.episodes.filter((e) => ok(e.year && (!sy || e.year >= sy) ? e.year : sy));
      return { ...s, episodes };
    })
    .filter((s) => s.episodes.length);
  log(`Domínio público (até ${maxYear}): ${vod.movies.length} de ${before.m} filmes e ${vod.series.length} de ${before.s} séries ficam no catálogo.`);
}

/** Gêneros do TMDB, do mais comum ao menos comum. */
function genreList(movies, series) {
  const count = new Map();
  for (const x of [...movies, ...series]) for (const g of (x.tmdb && x.tmdb.genres) || []) count.set(g, (count.get(g) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, count: n }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
