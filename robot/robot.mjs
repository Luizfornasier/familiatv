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
import { loadFontes, writeFontesStatus, failureReason, matchXmltvChannels, isAdultEntry, readBodyCapped } from './fontes.mjs';
import {
  UA, decodeSubtitle, first, getJSON, http, log, norm, parseSubtitle, pool,
  sleep, splitEpisode, stripHtml, subtitleLang, toVTT,
} from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.CATALOG_DIR || join(HERE, '..', 'catalog');
const ROOT = process.env.FONTES_DIR || join(HERE, '..');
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
  xxx: 'Adulto',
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
  const headers = { Origin: 'https://familiatv.github.io' };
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

/** Lê uma playlist M3U: [{name, tvgId, logo, group, url, referrer, userAgent}] */
function parseM3U(text) {
  const out = [];
  let cur = null;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attr = (k) => { const m = line.match(new RegExp(`${k}="([^"]*)"`)); return m ? m[1] : ''; };
      cur = { name: line.slice(line.lastIndexOf(',') + 1).trim(), tvgId: attr('tvg-id'), logo: attr('tvg-logo'), group: attr('group-title') };
    } else if (line.startsWith('#EXTVLCOPT:http-referrer=') && cur) cur.referrer = line.split('=').slice(1).join('=');
    else if (line.startsWith('#EXTVLCOPT:http-user-agent=') && cur) cur.userAgent = line.split('=').slice(1).join('=');
    else if (!line.startsWith('#') && cur) { out.push({ ...cur, url: line }); cur = null; }
  }
  return out;
}

/** Link de YouTube "watch?v=" vira player embutido. */
function youtubeEmbed(url) {
  const m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/live\/)([\w-]{6,})/);
  return m ? `https://www.youtube.com/embed/${m[1]}` : null;
}

// Canais gratuitos oficiais (FAST): plataformas que licenciam e distribuem de graça, com anúncios
const OFFICIAL_FREE = /pluto\.tv|plutotv|samsung|jmp2\.uk|plex\.tv|amagi\.tv|wurl\.(com|tv)|rakuten|xumo|roku|lgchannels|stingray|tubi|runtime\.tv|filmrise|redbox/i;
const isOfficialFree = (url, name) => OFFICIAL_FREE.test(url) || /pluto tv/i.test(name || '');

async function buildLive(state, fontes, status) {
  const cfg = config.live;
  const all = cfg.countries === 'all';
  const priority = new Set(cfg.priorityCountries || ['BR']);
  log(`TV ao vivo: baixando listas do iptv-org (${all ? 'todos os países, como no index.m3u' : cfg.countries.join(', ')})…`);
  const [channels, streams, logos, categories, feeds] = await Promise.all(
    ['channels', 'streams', 'logos', 'categories', 'feeds'].map((n) => getJSON(`${IPTV}/${n}.json`, { timeout: 90000 })),
  );
  const blocklist = await getJSON(`${IPTV}/blocklist.json`, { timeout: 60000 }).catch(() => []);
  const guides = await getJSON(`${IPTV}/guides.json`, { timeout: 90000 }).catch(() => []);
  const countryList = await getJSON(`${IPTV}/countries.json`, { timeout: 60000 }).catch(() => []);
  const blocked = new Set(blocklist.map((b) => b.channel));

  const byLanguage = new Set(
    feeds.filter((f) => (f.languages || []).some((l) => (cfg.languages || []).includes(l))).map((f) => f.channel),
  );
  const speaksPt = new Set(feeds.filter((f) => (f.languages || []).includes('por')).map((f) => f.channel));
  const allById = new Map(channels.map((c) => [c.id, c]));
  const chosen = new Map();
  const adultIds = new Set(); // vão para a categoria Adulto (só perfis liberados pelo administrador)
  const iptvCut = [];         // o que a lista principal cortou, com o motivo (aparece na tela Fontes)
  let payCut = 0;
  for (const c of channels) {
    if (c.closed) continue;
    if (blocked.has(c.id)) { iptvCut.push({ name: c.name, country: c.country || null, reason: 'blocked' }); continue; }
    if (isPayTv(c.name)) { payCut++; iptvCut.push({ name: c.name, country: c.country || null, reason: 'paytv' }); continue; }
    if (all || cfg.countries.includes(c.country) || byLanguage.has(c.id)) {
      chosen.set(c.id, c);
      if (c.is_nsfw) adultIds.add(c.id);
    }
  }
  log(`TV ao vivo: ${blocked.size} canais na lista de bloqueio do iptv-org e ${payCut} de TV por assinatura ficam de fora.`);

  // links: os do iptv-org + listas extras (Free-TV), cada um ligado a um canal
  const candidates = [];
  const extraChannels = new Map(); // canais que só existem nas listas extras
  const pushStream = (chId, s, source) => candidates.push({ chId, s, source });

  for (const s of streams) {
    if (!/^https?:\/\//.test(s.url)) continue;
    if (s.channel) {
      if (chosen.has(s.channel)) pushStream(s.channel, s, 'iptv-org');
    } else if (all && s.title && isPayTv(s.title)) {
      iptvCut.push({ name: s.title, country: null, reason: 'paytv' });
    } else if (all && s.title) {
      // link sem canal cadastrado (o index.m3u também traz esses)
      const id = `iptv:${norm(s.title).replace(/\s+/g, '-')}`;
      if (!extraChannels.has(id)) extraChannels.set(id, { id, name: s.title.replace(/\s*\(\d+p\)\s*$/, '').replace(/\s*\[[^\]]*\]\s*$/, ''), country: null, categories: [], logo: null });
      pushStream(id, s, 'iptv-org');
    }
  }

  const nameToCode = new Map(countryList.map((c) => [norm(c.name), c.code]));
  // canais que o iptv-org bloqueia ou marca como adulto: nas listas cadastradas, entrada sem tvg-id é checada pelo nome
  const blockedNames = new Set(channels.filter((c) => blocked.has(c.id)).map((c) => norm(c.name)));
  const m3uStatus = {};
  for (const pl of fontes.m3u) {
    const st = { at: new Date().toISOString(), name: pl.name, url: pl.url, ok: false, entries: 0, added: 0, cut: 0, adult: 0, cutList: [], error: null };
    const cutIt = (name, reason) => { st.cut++; if (st.cutList.length < 1000) st.cutList.push({ name, reason }); };
    m3uStatus[pl.id] = st;
    try {
      const res = await http(pl.url, { timeout: 60000 });
      if (!res.ok) throw new Error(`o link respondeu HTTP ${res.status}`);
      const text = (await readBodyCapped(res, 50 * 1024 * 1024, 120000)).toString('utf8');
      if (!/#EXTM3U|#EXTINF/i.test(text.slice(0, 200000))) throw new Error('não parece uma lista M3U');
      const entries = parseM3U(text);
      st.entries = entries.length;
      let added = 0;
      for (const e of entries) {
        if (!/^https?:\/\//.test(e.url)) continue;
        if (blockedNames.has(norm(e.name))) { cutIt(e.name, 'blocked'); continue; }
        if (isPayTv(e.name)) { cutIt(e.name, 'paytv'); continue; }
        const adult = isAdultEntry(e.name, e.group);
        const tvg = (e.tvgId || '').split('@')[0];
        const s = { url: youtubeEmbed(e.url) || e.url, quality: null, referrer: e.referrer, user_agent: e.userAgent, labels: [], title: e.name, youtube: !!youtubeEmbed(e.url) };
        if (tvg && chosen.has(tvg)) { pushStream(tvg, s, pl.name); if (adult) { adultIds.add(tvg); st.adult++; } added++; continue; }
        if (tvg && allById.has(tvg)) continue; // canal existe mas foi filtrado (bloqueio, adulto, fora dos países)
        const code = nameToCode.get(norm(e.group)) || null;
        if (!all && !(code && cfg.countries.includes(code))) continue;
        const id = `${pl.id}:${norm(e.name).replace(/\s+/g, '-')}`;
        if (!extraChannels.has(id)) extraChannels.set(id, { id, name: e.name, country: code, categories: [], logo: e.logo || null });
        if (adult) { adultIds.add(id); st.adult++; }
        pushStream(id, s, pl.name);
        added++;
      }
      st.added = added; st.ok = true;
      log(`TV ao vivo: lista ${pl.name}: ${entries.length} entradas, ${added} aproveitadas, ${st.cut} de TV paga cortadas.`);
    } catch (err) {
      st.error = err.name === 'AbortError' || /abort|timeout/i.test(err.message) ? 'o link demorou demais para responder' : err.message;
      log(`TV ao vivo: lista ${pl.name} falhou (${st.error}).`);
    }
  }
  status.m3u = m3uStatus;

  // links trocados pelo administrador (passam pelo mesmo teste)
  const channelErrors = {};
  for (const [id, adj] of Object.entries(fontes.channels)) {
    if (!adj.url) continue;
    const c = chosen.get(id) || extraChannels.get(id);
    if (!c) { channelErrors[id] = isPayTv(id) ? 'canal de TV por assinatura' : 'canal não existe mais nas listas'; continue; }
    const yt = youtubeEmbed(adj.url);
    pushStream(id, { url: yt || adj.url, quality: null, labels: [], title: c.name, youtube: !!yt }, 'admin');
  }

  // tira links repetidos no mesmo canal
  const seen = new Set();
  const unique = candidates.filter((c) => { const k = `${c.chId}|${c.s.url}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const countryOf = (chId) => (chosen.get(chId) || extraChannels.get(chId) || {}).country;

  // teste: países prioritários todo dia; os outros quando o último teste tem mais de N dias
  state.tests ||= {};
  const needTest = unique.filter((c) => !c.s.youtube && (priority.has(countryOf(c.chId)) || olderThan(state.tests[c.s.url] && state.tests[c.s.url].at, cfg.retestDays || 3)));
  needTest.sort((a, b) => (priority.has(countryOf(b.chId)) - priority.has(countryOf(a.chId))) ||
    (Date.parse((state.tests[a.s.url] || {}).at || 0) - Date.parse((state.tests[b.s.url] || {}).at || 0)));
  log(`TV ao vivo: ${chosen.size + extraChannels.size} canais, ${unique.length} links; ${needTest.length} para testar hoje (limite de ${cfg.testBudgetMinutes} min)…`);

  const deadline = Date.now() + (cfg.testBudgetMinutes || 15) * 60000;
  let done = 0, skipped = 0;
  await pool(needTest, cfg.concurrency, async (c) => {
    if (Date.now() > deadline) { skipped++; return; }
    const r = await testStream(c.s);
    state.tests[c.s.url] = { at: new Date().toISOString(), ok: r.ok, status: r.status, cors: r.cors };
    if (++done % 500 === 0) log(`  testados ${done}/${needTest.length}`);
  });
  if (skipped) log(`TV ao vivo: ${skipped} links ficaram para o próximo teste (tempo esgotado).`);
  // esquece testes de links que sumiram da lista
  const live = new Set(unique.map((c) => c.s.url));
  for (const u of Object.keys(state.tests)) if (!live.has(u)) delete state.tests[u];

  const logoFor = new Map();
  for (const l of logos) {
    const prev = logoFor.get(l.channel);
    const score = (l.feed ? 0 : 2) + (l.in_use ? 1 : 0) + (/png|svg/i.test(l.format || '') ? 1 : 0);
    if (!prev || score > prev.score) logoFor.set(l.channel, { url: l.url, score });
  }

  const out = new Map();
  const lastFail = new Map(); // canal -> primeira falha vista (para o registro do administrador)
  const adminLinks = {};       // canal -> resultado do teste do link trocado pelo administrador
  for (const { chId, s, source } of unique) {
    const r = state.tests[s.url] || null; // null = ainda não testado
    if (source === 'admin') {
      const bad = r && !r.ok;
      adminLinks[chId] = { url: s.url, ok: r ? r.ok : null, at: r ? r.at : null, ...(bad ? { reason: (r.status === 403 || r.status === 451) ? 'geo' : failureReason(r) } : {}) };
    }
    if (r) {
      const geo = (s.labels || []).some((l) => /geo/i.test(l));
      const likelyGeo = r.status === 403 || r.status === 451 || (geo && r.status !== 404);
      if (!r.ok && !lastFail.has(chId)) lastFail.set(chId, { reason: likelyGeo ? 'geo' : failureReason(r), status: r.status, url: s.url, at: r.at, source });
      if (!r.ok && !likelyGeo) continue;
    }
    const needsHeaders = !!(s.referrer || s.user_agent);
    const insecure = s.url.startsWith('http:');
    const stream = {
      type: s.youtube ? 'youtube' : 'hls',
      url: s.url,
      quality: s.quality || null,
      verified: s.youtube || !r ? null : r.ok,
      web: s.youtube ? true : !(needsHeaders || insecure || (r && r.ok && r.cors === false)),
      source,
    };
    if (isOfficialFree(s.url, s.title)) stream.official = true;
    if (needsHeaders) stream.headers = { referrer: s.referrer || null, userAgent: s.user_agent || null };

    if (!out.has(chId)) {
      const c = chosen.get(chId) || extraChannels.get(chId);
      out.set(chId, {
        id: chId,
        name: c.name,
        country: c.country || null,
        categories: (c.categories || []).filter((k) => CATEGORY_PT[k]),
        logo: (logoFor.get(chId) && logoFor.get(chId).url) || c.logo || null,
        streams: [],
      });
    }
    out.get(chId).streams.push(stream);
  }

  // lives oficiais do YouTube (lista do config)
  for (const y of config.youtube || []) {
    if (!y || !y.channelId) continue;
    const yt = { type: 'youtube', url: `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(y.channelId)}`, quality: null, verified: null, web: true, source: 'config', official: true };
    if (out.has(y.id)) out.get(y.id).streams.push(yt);
    else {
      const base = allById.get(y.id);
      out.set(y.id || `yt-${y.channelId}`, {
        id: y.id || `yt-${y.channelId}`,
        name: y.name || (base && base.name) || 'Canal do YouTube',
        country: y.country || (base && base.country) || 'BR',
        categories: (y.categories || (base && base.categories) || []).filter((k) => CATEGORY_PT[k]),
        logo: y.logo || (logoFor.get(y.id) && logoFor.get(y.id).url) || null,
        streams: [yt],
      });
    }
  }

  const rankStream = (x) => (x.web ? 0 : 4) + (x.verified ? 0 : x.verified === null ? 1 : 2) + (x.type === 'youtube' ? 1 : 0) - (x.source === 'admin' ? 0.5 : 0);
  const qNum = (q) => parseInt(String(q || '').replace(/\D/g, ''), 10) || 0;
  const list = [...out.values()];
  for (const ch of list) {
    ch.streams.sort((a, b) => rankStream(a) - rankStream(b));
    const playable = ch.streams.filter((s) => s.web);
    const best = (playable.length ? playable : ch.streams).reduce((m, s) => Math.max(m, qNum(s.quality)), 0);
    ch.quality = best ? `${best}p` : null;
    ch.online = ch.streams.some((s) => s.verified === true);
    if (ch.streams.some((s) => s.official)) ch.official = true;
    if (adultIds.has(ch.id)) {
      ch.adult = true;
      if (!ch.categories.includes('xxx')) ch.categories.push('xxx');
    } else if (CHANNEL_KIDS(ch)) ch.kids = true;
    if (speaksPt.has(ch.id) || /portugu|brasil|brazil/i.test(ch.name)) ch.pt = true;
    // nenhum link bom (nem por testar): fica oculto para a família, a não ser que o administrador mande mostrar
    if ((fontes.channels[ch.id] || {}).show) ch.forceShow = true;
    else if (!ch.streams.some((x) => x.verified !== false)) ch.hidden = true;
  }

  // registro de falhas: canais ocultos e canais que sumiram porque nenhum link respondeu
  const falhas = [];
  for (const [chId, f] of lastFail) {
    const ch = out.get(chId);
    if (ch && !ch.hidden) continue;
    const c = ch || chosen.get(chId) || extraChannels.get(chId);
    falhas.push({ id: chId, name: c.name, country: c.country || null, pt: !!(speaksPt.has(chId) || /portugu|brasil|brazil/i.test(c.name)) || undefined,
      reason: f.reason, status: f.status, url: f.url, at: f.at, inCatalog: !!ch, admin: f.source === 'admin' || undefined });
  }
  falhas.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  status.falhas = falhas;
  status.channelErrors = channelErrors;
  status.adminLinks = adminLinks;
  status.iptvCut = iptvCut;
  log(`TV ao vivo: ${list.filter((c) => c.hidden).length} canais ocultos por falha, ${falhas.length} no registro de falhas.`);
  list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  const used = new Set(list.flatMap((c) => c.categories));
  const cats = categories
    .filter((k) => used.has(k.id))
    .map((k) => ({ id: k.id, name: CATEGORY_PT[k.id] || k.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  if (used.has('xxx') && !cats.some((k) => k.id === 'xxx')) cats.push({ id: 'xxx', name: 'Adulto' });
  const count = {};
  for (const c of list) count[c.country || '??'] = (count[c.country || '??'] || 0) + 1;
  const countriesOut = Object.keys(count).map((code) => {
    if (code === '??') return { code: '??', name: 'Sem país definido', flag: '', count: count[code] };
    const c = countryList.find((x) => x.code === code);
    return { code, name: COUNTRY_PT[code] || regionPt(code) || (c && c.name) || code, flag: (c && c.flag) || '', count: count[code] };
  }).sort((a, b) => (priority.has(b.code) - priority.has(a.code)) || b.count - a.count);

  // guia só dos países prioritários (o coletor leva tempo por canal)
  await writeEpgChannels(guides, new Set(list.filter((c) => priority.has(c.country) || c.pt).map((c) => c.id)));

  const web = list.filter((c) => c.streams.some((s) => s.web)).length;
  const official = list.filter((c) => c.official).length;
  log(`TV ao vivo: ${list.length} canais mantidos (${web} tocam no navegador, ${official} grátis oficiais, ${countriesOut.length} países).`);
  return { categories: cats, countries: countriesOut, channels: list };
}

/** Marca de TV paga (config.live.excludeNames). Canais do Pluto TV, gratuitos e oficiais, nunca entram aqui. */
function isPayTv(name = '') {
  if (/pluto/i.test(name)) return false;
  const low = String(name).toLowerCase();
  if ((config.live.allowNames || []).some((x) => low.includes(String(x).toLowerCase()))) return false;
  const n = ` ${name} `.toLowerCase();
  return (config.live.excludeNames || []).some((x) => {
    if (x.charAt(0) === '=') return name.trim().toLowerCase() === x.slice(1).trim().toLowerCase();
    const k = x.toLowerCase().trim();
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).test(n);
  });
}

const regionNames = (() => { try { return new Intl.DisplayNames(['pt-BR'], { type: 'region' }); } catch { return null; } })();
const regionPt = (code) => { try { return regionNames ? regionNames.of(code) : null; } catch { return null; } };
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

const EPG_MAX_BYTES = 200 * 1024 * 1024;

/** Programas de um XMLTV dentro da janela [from, to], por id de canal do guia. */
function parseXmltvPrograms(xml, from, to) {
  const programs = {};
  let n = 0;
  const re = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const get = (a) => { const x = attrs.match(new RegExp(`${a}="([^"]*)"`)); return x ? x[1] : ''; };
    const s = xmltvTime(get('start')), e = xmltvTime(get('stop'));
    if (!s || !e || e < from || s > to) continue;
    const ch = xmlText(get('channel'));
    const title = (m[2].match(/<title\b[^>]*>([\s\S]*?)<\/title>/) || [])[1];
    if (!ch || !title) continue;
    const desc = (m[2].match(/<desc\b[^>]*>([\s\S]*?)<\/desc>/) || [])[1];
    (programs[ch] ||= []).push({ s, e, t: xmlText(title), ...(desc ? { d: xmlText(desc).slice(0, 240) } : {}) });
    n++;
  }
  return { programs, n };
}

/** Canais declarados num XMLTV: [{id, names}] */
function parseXmltvChannels(xml) {
  const out = [];
  const re = /<channel\b[^>]*\bid="([^"]*)"[^>]*>([\s\S]*?)<\/channel>/g;
  let m;
  while ((m = re.exec(xml))) {
    const names = [...m[2].matchAll(/<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g)].map((x) => xmlText(x[1]));
    out.push({ id: xmlText(m[1]), names });
  }
  return out;
}

async function downloadXmltv(url) {
  const res = await http(url, { timeout: 180000, retries: 1 });
  if (!res.ok) throw new Error(`o link respondeu HTTP ${res.status}`);
  const len = +res.headers.get('content-length') || 0;
  if (len > EPG_MAX_BYTES) throw new Error('o guia passa de 200 MB');
  let buf;
  try {
    buf = await readBodyCapped(res, EPG_MAX_BYTES, 300000);
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf, { maxOutputLength: EPG_MAX_BYTES });
  } catch (err) {
    if (/passa de|ERR_BUFFER_TOO_LARGE|larger than/i.test(`${err.code || ''} ${err.message}`)) throw new Error('o guia passa de 200 MB');
    throw err;
  }
  const xml = buf.toString('utf8');
  if (!/<tv[\s>]/i.test(xml.slice(0, 5000))) throw new Error('não parece um guia XMLTV');
  return xml;
}

/** Lê o guide.xml do coletor + os guias cadastrados e grava catalog/epg.json com as próximas horas. */
async function buildEpg() {
  const nowS = Math.floor(Date.now() / 1000);
  const from = nowS - 3 * 3600, to = nowS + config.epg.hours * 3600;
  let programs = {};
  let grabberOk = false;
  const file = process.env.EPG_FILE || join(EPG_WORK, 'guide.xml');
  try {
    const raw = await readFile(file);
    const xml = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8');
    const r = parseXmltvPrograms(xml, from, to);
    for (const [ch, list] of Object.entries(r.programs)) (programs[ch.split('@')[0]] ||= []).push(...list);
    grabberOk = true;
    log(`Guia: coletor iptv-org — ${r.n} programas de ${Object.keys(programs).length} canais.`);
  } catch {
    // coletor falhou: parte do guia anterior, para o guia cadastrado só somar canais
    const prev = await readJSON(join(OUT, 'epg.json'), {});
    for (const [ch, list] of Object.entries(prev.programs || {})) {
      const keep = (list || []).filter((x) => x.e >= from);
      if (keep.length) programs[ch] = keep;
    }
    log(`Guia: ${file} não existe (o coletor não rodou ou falhou); usando o guia anterior (${Object.keys(programs).length} canais).`);
  }

  // guias cadastrados pelo administrador: só completam canais que o coletor não cobriu
  const fontes = await loadFontes(ROOT, []);
  const epgStatus = {};
  if (fontes.epg.length) {
    const catalog = await readJSON(join(OUT, 'catalog.json'), {});
    const chans = ((catalog.live || {}).channels || []);
    for (const g of fontes.epg) {
      const st = { at: new Date().toISOString(), name: g.name, url: g.url, ok: false, channels: 0, programs: 0, error: null };
      epgStatus[g.id] = st;
      try {
        const xml = await downloadXmltv(g.url);
        const map = matchXmltvChannels(parseXmltvChannels(xml), chans);
        const r = parseXmltvPrograms(xml, from, to);
        const covered = new Set(Object.keys(programs));
        const got = {};
        for (const [xid, list] of Object.entries(r.programs)) {
          const cid = map.get(xid);
          if (!cid || covered.has(cid)) continue;
          (got[cid] ||= []).push(...list);
        }
        for (const [cid, list] of Object.entries(got)) { programs[cid] = list; st.programs += list.length; }
        st.channels = Object.keys(got).length;
        st.ok = true;
        log(`Guia: ${g.name} — ${st.channels} canais novos, ${st.programs} programas.`);
      } catch (err) {
        st.error = /abort|timeout/i.test(err.message) ? 'o link demorou demais para responder' : err.message;
        log(`Guia: ${g.name} falhou (${st.error}).`);
      }
    }
  }
  await writeFontesStatus(OUT, { epg: epgStatus });

  if (!grabberOk && !Object.keys(programs).length) { log('Guia: nada novo; mantendo o guia anterior.'); return; }
  for (const k of Object.keys(programs)) programs[k].sort((a, b) => a.s - b.s);
  await writeFile(join(OUT, 'epg.json'), JSON.stringify({ generatedAt: new Date().toISOString(), programs }));
  log(`Guia: ${Object.values(programs).reduce((a, l) => a + l.length, 0)} programas de ${Object.keys(programs).length} canais gravados em epg.json.`);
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

async function buildArchive(state, extraIds = []) {
  const items = new Map(); // id -> { meta, collections:Set, popularity }
  const add = (doc, collId) => {
    const prev = items.get(doc.identifier);
    if (prev) prev.collections.add(collId);
    else items.set(doc.identifier, { id: doc.identifier, collections: new Set([collId]), popularity: +doc.downloads || 0 });
  };

  for (const c of config.collections) {
    if (c.virtual) continue;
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

  for (const x of extraIds) add({ identifier: x.id, downloads: x.pop || 0 }, 'wikidata');

  state.meta ||= {};
  const list = [...items.values()];
  const toFetch = list.filter((it) => olderThan(state.meta[it.id]?.fetchedAt, config.metadataRefreshDays))
    .sort((a, b) => (state.meta[a.id] ? 1 : 0) - (state.meta[b.id] ? 1 : 0) || b.popularity - a.popularity)
    .slice(0, config.archiveFetchPerRun || 1500);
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
// Wikidata / WikiFlix: filmes em domínio público ou com licença livre
// ======================================================================

const WD_SPARQL = process.env.WD_SPARQL || 'https://query.wikidata.org/sparql';
const WD_API = process.env.WD_API || 'https://www.wikidata.org/w/api.php';
const COMMONS = process.env.COMMONS_BASE || 'https://commons.wikimedia.org';
const PUBLIC_DOMAIN = 'Q19652';

async function sparql(query) {
  const res = await http(WD_SPARQL, {
    method: 'POST',
    timeout: 120000,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' },
    body: new URLSearchParams({ query }).toString(),
  });
  if (!res.ok) throw new Error(`SPARQL HTTP ${res.status}`);
  return (await res.json()).results.bindings;
}

async function wbget(ids, props) {
  const q = new URLSearchParams({ action: 'wbgetentities', ids: ids.join('|'), props, languages: 'pt-br|pt|en', format: 'json' });
  const data = await getJSON(`${WD_API}?${q}`, { timeout: 60000 });
  return data.entities || {};
}

const pickLabel = (obj) => obj && ((obj['pt-br'] || obj.pt || obj.en || {}).value || null);

/** "filme de terror" → "Terror" (combina com os gêneros do TMDB) */
const GENRE_FIX = { 'comédia cinematográfica': 'Comédia', 'sobre crimes': 'Crime', 'dramático': 'Drama', 'de drama': 'Drama', 'policial': 'Crime', 'de ação': 'Ação', 'cinebiografia': 'Biografia' };
function genreName(label) {
  if (!label) return null;
  let g = label.replace(/^(filme|filmes|cinema)\s+(de\s+|do\s+|da\s+)?/i, '').trim();
  if (!g) return null;
  if (GENRE_FIX[g.toLowerCase()]) return GENRE_FIX[g.toLowerCase()];
  return g.charAt(0).toUpperCase() + g.slice(1);
}
// gêneros que ficam fora de um app de família (o WikiFlix também tira propaganda)
const BLOCKED_GENRE = /pornogr|er[óo]tic|sexploitation|propaganda|hentai|snuff/i;

async function buildWikidata(state) {
  const cfg = config.wikidata;
  if (!cfg || !cfg.enabled) return [];
  log('Wikidata: buscando filmes com vídeo livre (base do WikiFlix)…');
  const rows = await sparql(`SELECT ?film ?video ?ia ?status ?license ?date ?image ?dur WHERE {
    VALUES ?type { wd:Q11424 wd:Q24862 wd:Q202866 wd:Q506240 wd:Q93204 }
    ?film wdt:P31 ?type .
    { ?film wdt:P10 ?video . } UNION { ?film wdt:P724 ?ia . }
    OPTIONAL { ?film wdt:P6216 ?status . }
    OPTIONAL { ?film wdt:P275 ?license . }
    OPTIONAL { ?film wdt:P577 ?date . }
    OPTIONAL { ?film wdt:P18 ?image . }
    OPTIONAL { ?film wdt:P2047 ?dur . }
  }`);
  const qidOf = (u) => String(u).split('/').pop();
  const films = new Map();
  for (const b of rows) {
    const q = qidOf(b.film.value);
    const f = films.get(q) || { qid: q, videos: [], ia: [], status: new Set(), licenses: new Set(), year: null, image: null, dur: null };
    if (b.video) { const v = b.video.value.replace(/^http:/, 'https:'); if (!f.videos.includes(v)) f.videos.push(v); }
    if (b.ia && !f.ia.includes(b.ia.value)) f.ia.push(b.ia.value);
    if (b.status) f.status.add(qidOf(b.status.value));
    if (b.license) f.licenses.add(qidOf(b.license.value));
    if (b.date) { const y = parseInt(b.date.value.slice(0, 4), 10); if (y && (!f.year || y < f.year)) f.year = y; }
    if (b.image && !f.image) f.image = b.image.value.replace(/^http:/, 'https:');
    if (b.dur && !f.dur) f.dur = Math.round(parseFloat(b.dur.value) * 60) || null;
    films.set(q, f);
  }
  // só o que é livre: domínio público, licença livre, ou vídeo no Commons (que só aceita obras livres)
  const legal = [...films.values()].filter((f) => {
    const free = [...f.licenses].some((l) => l !== PUBLIC_DOMAIN);
    const pd = f.status.has(PUBLIC_DOMAIN) || f.licenses.has(PUBLIC_DOMAIN);
    if (f.status.size && !pd && !free) return false; // marcado como protegido
    f.free = free;
    return pd || free || f.videos.length > 0;
  });
  log(`Wikidata: ${films.size} filmes com vídeo, ${legal.length} livres.`);

  // rótulos em português, descrição, gêneros e fama (nº de Wikipédias)
  state.wd ||= {};
  state.wdLabels ||= {};
  const stale = legal.filter((f) => olderThan(state.wd[f.qid] && state.wd[f.qid].at, 30)).map((f) => f.qid);
  const batches = [];
  for (let i = 0; i < stale.length; i += 50) batches.push(stale.slice(i, i + 50));
  let done = 0, refused = 0;
  for (const ids of batches.slice(0, cfg.labelBatchesPerRun || 120)) {
    if (refused >= 3) { log('Wikidata: pedindo devagar demais não adiantou (429); o resto fica para amanhã.'); break; }
    try {
      const ents = await wbget(ids, 'labels|descriptions|claims|sitelinks');
      refused = 0;
      for (const id of ids) {
        const e = ents[id];
        if (!e) continue;
        const claim = (p) => ((e.claims && e.claims[p]) || []).map((c) => c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value).filter(Boolean);
        state.wd[id] = {
          at: new Date().toISOString(),
          label: pickLabel(e.labels),
          en: e.labels && e.labels.en ? e.labels.en.value : null,
          desc: pickLabel(e.descriptions),
          genres: claim('P136').map((v) => v.id).filter(Boolean).slice(0, 4),
          pop: e.sitelinks ? Object.keys(e.sitelinks).length : 0,
        };
      }
      done += ids.length;
      await sleep(1000);
    } catch (err) {
      if (/429/.test(err.message)) { refused++; await sleep(30000); }
      else log(`Wikidata: falha num lote de rótulos (${err.message.slice(0, 80)}).`);
    }
  }
  const genreIds = [...new Set(Object.values(state.wd).flatMap((x) => x.genres || []))].filter((g) => !state.wdLabels[g]);
  for (let i = 0; i < genreIds.length; i += 50) {
    try {
      const ents = await wbget(genreIds.slice(i, i + 50), 'labels');
      for (const [id, e] of Object.entries(ents)) {
        state.wdLabels[id] = genreName(pickLabel(e.labels)) || '';
        if (e.labels && e.labels.en && BLOCKED_GENRE.test(e.labels.en.value)) state.wdLabels[id] = 'Propaganda/erótico';
      }
      await sleep(1000);
    } catch { /* fica para depois */ }
  }
  log(`Wikidata: ${done} fichas atualizadas, ${stale.length - done} ficam para a próxima execução.`);

  // sem ficha ainda (título em português), o filme espera a próxima execução
  const blockedGenre = (f) => ((state.wd[f.qid] || {}).genres || []).some((g) => BLOCKED_GENRE.test(state.wdLabels[g] || '') || BLOCKED_GENRE.test(g));
  const ready = legal.filter((f) => state.wd[f.qid] && (state.wd[f.qid].label || state.wd[f.qid].en));
  const out = ready.filter((f) => !blockedGenre(f));
  log(`Wikidata: ${ready.length - out.length} filmes de propaganda, eróticos ou pornográficos ficam de fora.`);
  return out.map((f) => {
    const w = state.wd[f.qid] || {};
    const video = f.videos.find((v) => /\.(mp4|webm)$/i.test(v)) || f.videos.find((v) => /\.og[gv]$/i.test(v)) || null;
    return {
      qid: f.qid,
      title: w.label || w.en || f.qid,
      original: w.en || null,
      desc: w.desc || '',
      genres: [...new Set((w.genres || []).map((g) => genreName(state.wdLabels[g])).filter(Boolean))],
      year: f.year,
      poster: f.image ? `${f.image}?width=640` : null,
      video,
      ia: f.ia[0] || null,
      free: f.free,
      duration: f.dur,
      pop: w.pop || 0,
    };
  });
}

/** Ficha do Wikidata no formato que o app usa (mesmo do TMDB). */
function wdInfo(f) {
  return { title: f.title, original: f.original, overview: f.desc || null, genres: f.genres, cast: [], poster: f.poster, backdrop: f.poster, year: f.year, source: 'wikidata' };
}

/** Legenda em português do próprio Wikimedia Commons (páginas TimedText). */
async function subsFromCommons(entries, state) {
  const cfg = config.wikidata;
  const todo = entries
    .filter((e) => e.meta.commons && !state.subs[e.id]?.pt && olderThan(state.subs[e.id]?.triedCommons, 30))
    .sort((a, b) => b.popularity - a.popularity)
    .slice(0, (cfg && cfg.subtitleLookupsPerRun) || 300);
  let n = 0;
  await pool(todo, 4, async (e) => {
    state.subs[e.id] = { ...(state.subs[e.id] || {}), triedCommons: new Date().toISOString() };
    const file = decodeURIComponent(e.meta.video.split('/Special:FilePath/')[1] || '').replace(/_/g, ' ');
    if (!file) return;
    try {
      const q = new URLSearchParams({ action: 'query', list: 'allpages', apnamespace: '710', apprefix: file, aplimit: '50', format: 'json' });
      const data = await getJSON(`${COMMONS}/w/api.php?${q}`, { timeout: 30000 });
      const pages = ((data.query && data.query.allpages) || []).map((p) => p.title);
      const pt = pages.find((t) => /\.pt-br\.srt$/i.test(t)) || pages.find((t) => /\.pt\.srt$/i.test(t));
      if (!pt) return;
      const text = await downloadText(`${COMMONS}/w/index.php?title=${encodeURIComponent(pt)}&action=raw`);
      if (await saveSubtitle(e.id, parseSubtitle(text), 'commons', state)) n++;
    } catch { /* tenta de novo outro dia */ }
  });
  log(`Legendas: ${n} vindas do Wikimedia Commons.`);
}

// ======================================================================
// TMDB: gênero, sinopse em português, elenco e capas
// ======================================================================

async function enrichTmdb(movies, series, state) {
  const key = process.env.TMDB_API_KEY;
  state.tmdb ||= {};
  const attach = () => {
    for (const m of movies) { const c = state.tmdb[`m:${m.id}`]; if (c && c.data) m.tmdb = { ...c.data, genres: c.data.genres.length ? c.data.genres : (m.tmdb && m.tmdb.genres) || [] }; }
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
      poster: e.meta.poster || (e.meta.commons ? null : `${ARCHIVE}/services/img/${encodeURIComponent(e.id)}`),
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
  const fontes = await loadFontes(ROOT, config.live.extraPlaylists || []);
  if (fontes.error) log(`Fontes: ${fontes.error}`);
  log(`Fontes: ${fontes.fromFile ? 'fontes.json' : 'listas padrão do config'} — ${fontes.m3u.length} listas M3U, ${fontes.epg.length} guias, ${Object.keys(fontes.channels).length} ajustes de canal.`);
  const fontesStatus = { fontesError: fontes.error || null };
  if (!ONLY.length || ONLY.includes('live')) {
    try {
      live = await buildLive(state, fontes, fontesStatus);
    } catch (err) {
      log(`TV ao vivo: falhou (${err.message}); mantendo a lista anterior.`);
    }
  }

  let vod = { movies: previous.movies || [], series: previous.series || [], collections: previous.collections || [], genres: previous.genres || [] };
  if (!ONLY.length || ONLY.includes('vod')) {
    try {
      let wd = [];
      try { wd = await buildWikidata(state); } catch (err) { log(`Wikidata: falhou (${err.message}); seguindo sem ele.`); }
      const wdByIa = new Map(wd.filter((f) => f.ia).map((f) => [f.ia, f]));
      const entries = await buildArchive(state, wd.filter((f) => !f.video && f.ia).map((f) => ({ id: f.ia, pop: f.pop })));
      // filmes com vídeo no Commons entram direto, sem passar pelo Archive
      for (const f of wd.filter((x) => x.video)) {
        if (f.ia && entries.some((e) => e.id === f.ia)) continue;
        entries.push({
          id: `wd-${f.qid}`, collections: new Set(['wikidata']), popularity: f.pop, commons: true,
          meta: { title: f.title, year: f.year, desc: f.desc, video: f.video, videoLow: null, duration: f.duration, language: null, subtitleFiles: [], poster: f.poster, commons: true },
        });
      }
      const typeOf = Object.fromEntries(config.collections.map((c) => [c.id, c.type]));
      for (const e of entries) e.kind = [...e.collections].some((c) => typeOf[c] === 'movie') ? 'movie' : 'episode';
      if (entries.length) {
        const wantEnglish = !!process.env.LIBRETRANSLATE_URL;
        await subsFromArchive(entries, state);
        await subsFromCommons(entries, state);
        await subsFromOpenSubtitles(entries, state, wantEnglish);
        await subsFromTranslation(entries, state);
        vod = assemble(entries, state);
        // ficha do Wikidata (título em português, gêneros) e marca de licença livre
        const wdByQid = new Map(wd.map((f) => [`wd-${f.qid}`, f]));
        for (const m of vod.movies) {
          const f = wdByQid.get(m.id) || wdByIa.get(m.id);
          if (!f) continue;
          m.qid = f.qid;
          if (f.free) m.free = true;
          if (!m.year && f.year) m.year = f.year;
          m.tmdb = wdInfo(f);
          if (!m.collections.includes('wikidata')) m.collections.push('wikidata');
        }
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
  if (fontesStatus.m3u) await writeFontesStatus(OUT, fontesStatus);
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
  vod.movies = vod.movies.filter((m) => m.free || ok(yearOf(m)));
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
