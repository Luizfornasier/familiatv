/* FamiliaTV — central de TV da casa, para TV box (controle remoto), PC e celular.
 * JavaScript propositalmente conservador (sem ?. e ??) para funcionar em TV boxes com navegador antigo.
 * Mapa do arquivo: utilidades · dados (catálogo, guia, perfis) · cartões · telas · navegação · PIN · player · rotas
 */
(function () {
  'use strict';

  // ====================================================================
  // utilidades
  // ====================================================================
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function fmtDur(sec) {
    if (!sec) return '';
    var m = Math.round(sec / 60);
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0');
  }
  function fmtHour(unix) {
    var d = new Date(unix * 1000);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function fmtAgo(ms) {
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 2) return 'agora há pouco';
    if (m < 60) return 'há ' + m + ' min';
    var h = Math.round(m / 60);
    if (h < 24) return 'há ' + plural(h, 'hora', 'horas');
    return 'há ' + plural(Math.round(h / 24), 'dia', 'dias');
  }
  function fmtOffset(v) {
    return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',') + ' s';
  }
  function cssEsc(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* cheio ou bloqueado */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* ok */ } }
  };

  var toastTimer;
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }

  // SHA-256 (o PIN nunca é guardado, só o resumo)
  function sha256(ascii) {
    function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
    var maxWord = Math.pow(2, 32), result = '', words = [], bitLen = ascii.length * 8, hash = [], k = [], pc = 0, comp = {}, i, j;
    for (var cand = 2; pc < 64; cand++) {
      if (!comp[cand]) {
        for (i = 0; i < 313; i += cand) comp[i] = cand;
        hash[pc] = (Math.pow(cand, 0.5) * maxWord) | 0;
        k[pc++] = (Math.pow(cand, 1 / 3) * maxWord) | 0;
      }
    }
    ascii += '\x80';
    while (ascii.length % 64 - 56) ascii += '\x00';
    for (i = 0; i < ascii.length; i++) { j = ascii.charCodeAt(i); words[i >> 2] |= j << ((3 - i) % 4) * 8; }
    words[words.length] = ((bitLen / maxWord) | 0);
    words[words.length] = bitLen;
    for (j = 0; j < words.length;) {
      var w = words.slice(j, j += 16), old = hash;
      hash = hash.slice(0, 8);
      for (i = 0; i < 64; i++) {
        var w15 = w[i - 15], w2 = w[i - 2], a = hash[0], e = hash[4];
        var t1 = hash[7] + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & hash[5]) ^ ((~e) & hash[6])) + k[i] +
          (w[i] = (i < 16) ? w[i] : (w[i - 16] + (rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10))) | 0);
        var t2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash = [(t1 + t2) | 0].concat(hash);
        hash[4] = (hash[4] + t1) | 0;
      }
      for (i = 0; i < 8; i++) hash[i] = (hash[i] + old[i]) | 0;
    }
    for (i = 0; i < 8; i++) for (j = 3; j + 1; j--) { var b = (hash[i] >> (j * 8)) & 255; result += (b < 16 ? '0' : '') + b.toString(16); }
    return result;
  }
  function pinHash(pin) { return sha256('familiatv:' + pin); }

  // ====================================================================
  // legendas
  // ====================================================================
  var TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;
  function parseSubs(text) {
    var cues = [];
    text.replace(/\r/g, '').split(/\n{2,}/).forEach(function (block) {
      var lines = block.split('\n').filter(function (l) { return l.trim() !== ''; });
      var i = -1;
      for (var k = 0; k < lines.length; k++) if (lines[k].indexOf('-->') !== -1) { i = k; break; }
      if (i === -1) return;
      var parts = lines[i].split('-->');
      var a = parts[0].match(TIME), b = (parts[1] || '').match(TIME);
      if (!a || !b) return;
      var sec = function (m) { return +m[1] * 3600 + +m[2] * 60 + +m[3] + +(m[4] + '00').slice(0, 3) / 1000; };
      var body = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim();
      if (body) cues.push({ start: sec(a), end: sec(b), text: body });
    });
    return cues;
  }
  function decodeBytes(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('latin1').decode(buf); }
  }

  // ====================================================================
  // dados: catálogo, guia, perfis
  // ====================================================================
  var C = null;
  var EPG = {};
  var idx = { movie: {}, series: {}, ep: {}, live: {}, coll: {} };
  var remote = {};

  var prefs = Object.assign({ fullscreen: true, subs: true, subScale: 1, subDelay: {}, showAppOnly: false, vodQuality: 'high', onlyPt: false }, store.get('ftv.prefs', {}));
  function savePrefs() { store.set('ftv.prefs', prefs); }

  var profiles = store.get('ftv.profiles', []);
  var me = null;     // perfil em uso
  var D = null;      // dados do perfil: favs, progress, watched, history
  var blocked = {};  // 'cat:news' / 'col:feature_films' / 'gen:Terror' → true
  var COLORS = ['#4C8DFF', '#4CC38A', '#FF7A59', '#B07CFF', '#33C3D6', '#F2618E'];

  function saveProfiles() { store.set('ftv.profiles', profiles); }
  function profileById(id) { return profiles.filter(function (p) { return p.id === id; })[0] || null; }
  function useProfile(p) {
    me = p;
    store.set('ftv.current', p.id);
    D = Object.assign({ favs: [], progress: {}, watched: {}, history: [] }, store.get('ftv.p.' + p.id, {}));
    blocked = {};
    (p.blocked || []).forEach(function (b) { blocked[b] = true; });
    document.body.classList.toggle('is-kids', !!p.kids);
    renderMenu();
    clearViews();
  }
  function saveData() { if (me) store.set('ftv.p.' + me.id, D); }
  function hasPin() { return !!store.get('ftv.pin', null); }

  function isPt(item) { return !!(item && item.sub && item.sub.pt); }
  function seriesHasPt(s) { return s.episodes.some(isPt); }
  function title(x) { return (x.tmdb && x.tmdb.title) || x.title; }
  function genresOf(x) { return (x.tmdb && x.tmdb.genres) || []; }
  function webStreams(ch) { return ch.streams.filter(function (s) { return s.web; }); }

  // o que o perfil pode ver
  function liveOk(ch) {
    if (ch.hidden) return false; // nenhum link funcionando no último teste (o administrador vê em Fontes)
    if (ch.adult && !(me && me.adult)) return false; // categoria Adulto: só perfis liberados pelo administrador
    if (!prefs.showAppOnly && !webStreams(ch).length) return false;
    if (me && me.kids && !ch.kids) return false;
    return !ch.categories.some(function (c) { return blocked['cat:' + c]; });
  }
  function titleOk(x) {
    var colls = x.collections || [], gens = genresOf(x);
    if (me && me.kids) {
      var kidsColl = colls.some(function (c) { return idx.coll[c] && idx.coll[c].kids; });
      var kidsGen = gens.some(function (g) { return (C.kidsGenres || []).indexOf(g) !== -1; });
      if (!kidsColl && !kidsGen) return false;
    }
    if (colls.some(function (c) { return blocked['col:' + c]; })) return false;
    if (gens.some(function (g) { return blocked['gen:' + g]; })) return false;
    return true;
  }
  function channels() { return C.live.channels.filter(liveOk); }
  // 'pt' = Brasil + canais de qualquer país que transmitem em português (ex.: Pluto TV Brasil)
  function homeCountry() { return 'pt'; }
  function inCountry(ch, code) {
    if (code === 'todos') return true;
    if (code === 'pt') return ch.country === 'BR' || !!ch.pt;
    return (ch.country || '??') === code;
  }
  function countryName(code) {
    if (code === 'pt') return '🇧🇷 Brasil e em português';
    var c = C.live.countries.filter(function (x) { return x.code === code; })[0];
    return c ? (c.flag ? c.flag + ' ' : '') + c.name : code;
  }
  function movies() { return C.movies.filter(titleOk); }
  function seriesList() { return C.series.filter(titleOk); }

  function loadCatalog() {
    return fetch('catalog/catalog.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        C = data;
        C.live = C.live || { categories: [], countries: [], channels: [] };
        C.live.countries = C.live.countries || [];
        C.movies = C.movies || []; C.series = C.series || []; C.collections = C.collections || []; C.genres = C.genres || [];
        C.movies.forEach(function (m) { idx.movie[m.id] = m; });
        C.series.forEach(function (s) {
          idx.series[s.id] = s;
          s.episodes.forEach(function (e, i) { idx.ep[e.id] = { ep: e, series: s, index: i }; });
        });
        C.live.channels.forEach(function (c) { idx.live[c.id] = c; });
        C.collections.forEach(function (c) { idx.coll[c.id] = c; });
      });
  }
  function loadEpg() {
    return fetch('catalog/epg.json', { cache: 'no-cache' })
      .then(function (r) { return r.ok ? r.json() : { programs: {} }; })
      .then(function (d) { EPG = d.programs || {}; })
      .catch(function () { EPG = {}; });
  }
  function nowNext(chId) {
    var list = EPG[chId];
    if (!list) return null;
    var t = Date.now() / 1000;
    for (var i = 0; i < list.length; i++) {
      if (list[i].s <= t && t < list[i].e) return { now: list[i], next: list[i + 1] || null };
      if (list[i].s > t) return { now: null, next: list[i] };
    }
    return null;
  }

  // histórico, favoritos, progresso
  function addHistory(kind, id) {
    D.history = D.history.filter(function (h) { return !(h.kind === kind && h.id === id); });
    D.history.unshift({ kind: kind, id: id, at: Date.now() });
    D.history = D.history.slice(0, 60);
    saveData();
  }
  function isFav(key) { return D.favs.indexOf(key) !== -1; }
  function toggleFav(key) {
    var i = D.favs.indexOf(key);
    if (i === -1) D.favs.unshift(key); else D.favs.splice(i, 1);
    saveData();
    return i === -1;
  }
  function inProgress(id) { var p = D.progress[id]; return p && p.t > 30 && (!p.d || p.t < p.d - 90); }
  function continueIds() {
    return Object.keys(D.progress).filter(inProgress)
      .filter(function (id) { var p = D.progress[id]; return p.kind === 'remote' || (p.kind === 'ep' ? idx.ep[id] && titleOk(idx.ep[id].series) : idx.movie[id] && titleOk(idx.movie[id])); })
      .sort(function (a, b) { return D.progress[b].at - D.progress[a].at; }).slice(0, 20);
  }
  function recommended() {
    var score = {};
    var bump = function (x, w) { genresOf(x).forEach(function (g) { score[g] = (score[g] || 0) + w; }); };
    D.history.forEach(function (h) {
      if (h.kind === 'movie' && idx.movie[h.id]) bump(idx.movie[h.id], 2);
      if (h.kind === 'ep' && idx.ep[h.id]) bump(idx.ep[h.id].series, 2);
    });
    D.favs.forEach(function (k) { var id = k.slice(k.indexOf(':') + 1); if (k.indexOf('movie:') === 0 && idx.movie[id]) bump(idx.movie[id], 3); });
    var top = Object.keys(score).sort(function (a, b) { return score[b] - score[a]; })[0];
    if (!top) return null;
    var seen = {};
    D.history.forEach(function (h) { seen[h.id] = 1; });
    var list = movies().filter(function (m) { return !seen[m.id] && genresOf(m).indexOf(top) !== -1; });
    return list.length ? { genre: top, list: list } : null;
  }

  // ====================================================================
  // cartões
  // ====================================================================
  function frameImg(src, alt) {
    if (!src) return '<div class="noimg">' + esc(alt) + '</div>';
    return '<img src="' + esc(src) + '" alt="" loading="lazy" data-fallback="' + esc(alt) + '">';
  }
  document.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t.tagName === 'IMG' && t.hasAttribute('data-fallback')) {
      var d = document.createElement('div');
      d.className = 'noimg';
      d.textContent = t.getAttribute('data-fallback');
      t.replaceWith(d);
    }
  }, true);

  function art(x) { return (x.tmdb && x.tmdb.backdrop) || x.poster; }
  function progressBar(id) {
    var p = D.progress[id];
    if (!p || !p.d) return '';
    return '<div class="progress"><i style="width:' + Math.min(100, (p.t / p.d) * 100).toFixed(1) + '%"></i></div>';
  }
  function subCorner(item) {
    if (!isPt(item)) return '';
    return '<span class="corner">' + (item.sub.kind === 'traducao-automatica' ? 'PT auto' : 'Legenda PT') + '</span>';
  }
  function movieCard(m) {
    return '<div class="card f" tabindex="0" data-key="movie:' + esc(m.id) + '" data-go="#/filme/' + encodeURIComponent(m.id) + '">' +
      '<div class="frame">' + frameImg(art(m), title(m)) + subCorner(m) + progressBar(m.id) + '</div>' +
      '<div class="label">' + esc(title(m)) + (m.year ? ' (' + m.year + ')' : '') + '</div></div>';
  }
  function seriesCard(s) {
    var pt = seriesHasPt(s) ? '<span class="corner">Legenda PT</span>' : '';
    return '<div class="card f" tabindex="0" data-key="series:' + esc(s.id) + '" data-go="#/serie/' + encodeURIComponent(s.id) + '">' +
      '<div class="frame">' + frameImg(art(s), title(s)) + pt + '</div>' +
      '<div class="label">' + esc(title(s)) + ' (' + plural(s.episodes.length, 'episódio', 'episódios') + ')</div></div>';
  }
  function qualityTag(ch) {
    var n = parseInt(ch.quality, 10);
    if (!n) return '';
    return '<span class="corner q">' + (n >= 720 ? 'HD' : 'SD') + '</span>';
  }
  function channelCard(ch, ctx) {
    var nn = nowNext(ch.id);
    var now = nn && nn.now ? 'Agora: ' + nn.now.t : (ch.online ? 'Online' : 'Não confirmado hoje');
    return '<div class="card channel f" tabindex="0" data-key="live:' + esc(ch.id) + '" data-live="' + esc(ch.id) + '" data-ctx="' + esc(ctx || '') + '">' +
      '<div class="frame">' + frameImg(ch.logo, ch.name) + qualityTag(ch) + (ch.official ? '<span class="corner off">Grátis oficial</span>' : '') +
      '<span class="status ' + (ch.online ? 'on' : 'off') + '" title="' + (ch.online ? 'Online' : 'Não confirmado') + '"></span></div>' +
      '<div class="label">' + esc(ch.name) + '</div><div class="sublabel">' + esc(now) + '</div></div>';
  }
  function continueCard(id) {
    var p = D.progress[id];
    var go = p.kind === 'ep' ? '#/play/ep/' : p.kind === 'remote' ? '#/play/remote/' : '#/play/movie/';
    return '<div class="card f" tabindex="0" data-key="cont:' + esc(id) + '" data-go="' + go + encodeURIComponent(id) + '">' +
      '<div class="frame">' + frameImg(p.poster, p.title) + progressBar(id) + '</div>' +
      '<div class="label">' + esc(p.title) + '</div></div>';
  }
  function moreCard(go, n) {
    return '<div class="card more f" tabindex="0" data-key="more:' + esc(go) + '" data-go="' + esc(go) + '">' +
      '<div class="frame"><span>Ver todos (' + n + ')</span></div><div class="label">&nbsp;</div></div>';
  }
  function row(heading, cardsHtml, note) {
    if (!cardsHtml) return '';
    return '<section class="row"><h2 class="row-title">' + esc(heading) + (note ? ' <small>' + esc(note) + '</small>' : '') + '</h2>' +
      '<div class="row-track" data-memory>' + cardsHtml + '</div></section>';
  }
  function favCardHtml(key) {
    var kind = key.split(':')[0], id = key.slice(kind.length + 1);
    if (kind === 'movie' && idx.movie[id] && titleOk(idx.movie[id])) return movieCard(idx.movie[id]);
    if (kind === 'series' && idx.series[id] && titleOk(idx.series[id])) return seriesCard(idx.series[id]);
    if (kind === 'live' && idx.live[id] && liveOk(idx.live[id])) return channelCard(idx.live[id], 'fav');
    return '';
  }
  function emptyState(h, text, button) {
    return '<div class="empty"><h2>' + esc(h) + '</h2><p>' + text + '</p>' +
      (button ? '<div class="btn-row"><button class="btn primary f" data-key="empty-btn" data-action="' + button.action + '"' +
        (button.go ? ' data-go="' + button.go + '"' : '') + '>' + esc(button.label) + '</button></div>' : '') + '</div>';
  }
  function avatarHtml(p, cls) {
    return '<div class="avatar ' + (cls || '') + '" style="background:' + esc(p.color || COLORS[0]) + '">' + esc((p.name || '?').trim().charAt(0).toUpperCase()) + '</div>';
  }

  // contexto de canais para trocar com ↑/↓ no player
  var liveContexts = {};
  function setLiveContext(name, list) { liveContexts[name] = list.map(function (c) { return c.id; }); }

  // ====================================================================
  // menu lateral
  // ====================================================================
  var ICON = {
    inicio: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
    guia: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M15 9v11M3 14.5h18"/>',
    aovivo: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M8 2l4 4 4-4"/>',
    filmes: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    series: '<rect x="3" y="8" width="14" height="12" rx="2"/><path d="M7 4h12a2 2 0 0 1 2 2v10"/>',
    favoritos: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    historico: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    buscar: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    config: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
    perfis: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'
  };
  // [rota, nome que aparece sempre (curto), nome completo (menu aberto)]
  var MENU = [
    ['inicio', 'Início', 'Início'], ['aovivo', 'Ao vivo', 'Canais ao vivo'], ['guia', 'Guia', 'Guia de programação'], ['filmes', 'Filmes', 'Filmes'], ['series', 'Séries', 'Séries'],
    ['favoritos', 'Favoritos', 'Favoritos'], ['historico', 'Histórico', 'Histórico'], ['buscar', 'Busca', 'Busca'], ['config', 'Ajustes', 'Configurações'], ['perfis', 'Perfis', 'Trocar perfil']
  ];
  function icon(name) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICON[name] + '</svg>';
  }
  function renderMenu() {
    if (!me) return;
    $('#tabs').innerHTML = MENU.filter(function (m) { return !(me.kids && m[0] === 'config'); }).map(function (m) {
      return '<a class="mi f" tabindex="0" data-key="m:' + m[0] + '" data-go="#/' + m[0] + '" title="' + m[2] + '">' + icon(m[0]) + '<span class="lbl">' + m[1] + '</span><span class="full">' + m[2] + '</span></a>';
    }).join('');
    $('#menu-avatar').outerHTML = '<div class="avatar sm" id="menu-avatar" style="background:' + esc(me.color) + '">' + esc(me.name.charAt(0).toUpperCase()) + '</div>';
    $('#menu-pname').textContent = me.name + (me.kids ? ' (infantil)' : '');
  }
  function markMenu(name) {
    var map = { filme: 'filmes', serie: 'series', remoto: 'buscar', perfil: 'config' };
    var cur = map[name] || name;
    $$('#tabs .mi').forEach(function (a) {
      var on = a.getAttribute('data-go') === '#/' + cur;
      a.classList.toggle('is-current', on);
      if (on) $('#tabs')._last = a;
    });
  }
  document.addEventListener('focusin', function (e) {
    document.body.classList.toggle('menu-open', !!(e.target.closest && e.target.closest('#menu')));
  });

  // ====================================================================
  // telas (cada rota vira uma "tela" guardada para voltar rápido)
  // ====================================================================
  var views = {}, viewOrder = [], current = null, MAX_VIEWS = 6;

  function clearViews() {
    Object.keys(views).forEach(function (h) { views[h].el.remove(); });
    views = {}; viewOrder = []; current = null;
  }
  function invalidate(prefix) {
    Object.keys(views).forEach(function (h) {
      if (h.indexOf(prefix) === 0 && views[h] !== current) {
        views[h].el.remove(); delete views[h];
        viewOrder = viewOrder.filter(function (x) { return x !== h; });
      }
    });
  }
  function mount(hash, build) {
    var v = views[hash];
    if (v) {
      if (v.refresh) v.refresh();
    } else {
      v = { hash: hash, el: document.createElement('div'), lastKey: null, refresh: null };
      v.el.className = 'screen';
      build(v);
      $('#view').appendChild(v.el);
      views[hash] = v;
      viewOrder.push(hash);
      while (viewOrder.length > MAX_VIEWS) {
        var old = viewOrder.shift();
        if (views[old] && views[old] !== v) { views[old].el.remove(); delete views[old]; }
      }
    }
    Object.keys(views).forEach(function (h) {
      var on = views[h] === v;
      views[h].el.style.visibility = on ? 'visible' : 'hidden';
      views[h].el.style.zIndex = on ? '1' : '0';
      views[h].el.setAttribute('aria-hidden', on ? 'false' : 'true');
    });
    current = v;
    var target = v.lastKey && v.el.querySelector('[data-key="' + cssEsc(v.lastKey) + '"]');
    focusEl(target || v.el.querySelector('.f') || $('#tabs .is-current'), true);
  }
  function refocus(v, key) {
    var t = v.el.querySelector('[data-key="' + cssEsc(key) + '"]');
    if (t) focusEl(t, true);
  }

  // ---------- Quem vai assistir? ----------
  function viewProfiles(v) {
    function draw() {
      var html = '<div class="who"><div class="brand-big">FamiliaTV</div><h1 class="who-title">' +
        (profiles.length ? 'Quem vai assistir?' : 'Bem-vindo! Quem é você?') + '</h1>' +
        '<div class="who-list" data-memory>';
      profiles.forEach(function (p) {
        html += '<button class="who-card f" data-key="p:' + esc(p.id) + '" data-pick="' + esc(p.id) + '">' + avatarHtml(p, 'lg') +
          '<span class="who-name">' + esc(p.name) + '</span>' +
          '<span class="who-tags">' + (p.kids ? '<span class="tag">Infantil</span>' : '') + (p.locked ? '<span class="tag">Com PIN</span>' : '') + '</span></button>';
      });
      if (profiles.length < 8) {
        html += '<button class="who-card f" data-key="p:new" data-go="#/perfil/novo"><div class="avatar lg add">+</div>' +
          '<span class="who-name">Novo perfil</span><span class="who-tags"></span></button>';
      }
      html += '</div>' + (profiles.length ? '' : '<p class="who-hint">Só precisa do nome. Cada pessoa da casa pode ter o seu perfil, com favoritos e histórico próprios.</p>') + '</div>';
      v.el.innerHTML = html;
    }
    draw();
    v.refresh = draw;
    v.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-pick]');
      if (!b) return;
      var p = profileById(b.getAttribute('data-pick'));
      if (!p) return;
      var needPin = hasPin() && (p.locked || (me && me.kids && me.id !== p.id));
      (needPin ? askPin('Digite o PIN para entrar no perfil ' + p.name) : Promise.resolve(true)).then(function (ok) {
        if (!ok) return;
        useProfile(p);
        location.hash = '#/inicio';
      });
    });
  }

  // ---------- Novo / editar perfil ----------
  function viewProfileForm(v, id) {
    var p = id === 'novo' ? null : profileById(id);
    var form = {
      name: p ? p.name : '', color: p ? p.color : COLORS[profiles.length % COLORS.length],
      kids: p ? !!p.kids : false, locked: p ? !!p.locked : false, adult: p ? !!p.adult : false, blocked: p ? (p.blocked || []).slice() : []
    };
    function draw(focusKey) {
      var html = '<div class="page-head"><h1 class="page-title">' + (p ? 'Editar perfil' : 'Novo perfil') + '</h1></div><div class="scroller v form">' +
        '<label class="field"><span>Nome</span><input class="text-input f" id="pf-name" data-key="pf:name" maxlength="20" autocomplete="off" value="' + esc(form.name) + '" placeholder="Ex.: Vó Maria"></label>' +
        '<div class="field"><span>Cor</span><div class="chips" data-memory>' + COLORS.map(function (c, i) {
          return '<button class="swatch f' + (form.color === c ? ' on' : '') + '" data-key="pf:c' + i + '" data-color="' + c + '" style="background:' + c + '" aria-label="Cor ' + (i + 1) + '"></button>';
        }).join('') + '</div></div>' +
        '<div class="field"><span>Tipo</span><div class="chips" data-memory>' +
        '<button class="chip toggle f' + (form.kids ? ' on' : '') + '" data-key="pf:kids" data-act="kids">Perfil infantil</button>' +
        '<button class="chip toggle f' + (form.locked ? ' on' : '') + '" data-key="pf:locked" data-act="locked">Pedir PIN para entrar</button>' +
        (form.kids ? '' : '<button class="chip toggle f' + (form.adult ? ' on' : '') + '" data-key="pf:adult" data-act="adult">Pode ver conteúdo adulto</button>') + '</div>' +
        '<small>O perfil infantil mostra só canais infantis, desenhos e títulos de animação ou família. Para sair dele é preciso o PIN.' +
        (form.kids ? '' : ' Conteúdo adulto mostra a categoria Adulto do Ao vivo e obriga o PIN para entrar no perfil.') + '</small></div>' +
        '<div class="field"><span>Esconder deste perfil</span>' + blockChips() + '</div>' +
        '<div class="btn-row" data-memory><button class="btn primary f" data-key="pf:save" data-act="save">Salvar perfil</button>' +
        (p && profiles.length > 1 ? '<button class="btn danger f" data-key="pf:del" data-act="del">Excluir perfil</button>' : '') +
        '<button class="btn f" data-key="pf:cancel" data-action="back">Cancelar</button></div></div>';
      v.el.innerHTML = html;
      if (focusKey) refocus(v, focusKey);
    }
    function blockChips() {
      var groups = [
        ['Categorias de canal', C.live.categories.map(function (c) { return ['cat:' + c.id, c.name]; })],
        ['Coleções', C.collections.filter(function (c) { return c.id !== '_pt'; }).map(function (c) { return ['col:' + c.id, c.label]; })],
        ['Gêneros', C.genres.slice(0, 16).map(function (g) { return ['gen:' + g.name, g.name]; })]
      ];
      return groups.filter(function (g) { return g[1].length; }).map(function (g) {
        return '<div class="subfield"><small>' + g[0] + '</small><div class="chips" data-memory>' + g[1].map(function (it) {
          return '<button class="chip toggle f' + (form.blocked.indexOf(it[0]) !== -1 ? ' on' : '') + '" data-key="pf:b:' + esc(it[0]) + '" data-block="' + esc(it[0]) + '">' + esc(it[1]) + '</button>';
        }).join('') + '</div></div>';
      }).join('');
    }
    draw();
    v.el.addEventListener('input', function (e) { if (e.target.id === 'pf-name') form.name = e.target.value; });
    v.el.addEventListener('click', function (e) {
      var t;
      if ((t = e.target.closest('[data-color]'))) { form.color = t.getAttribute('data-color'); draw(t.getAttribute('data-key')); return; }
      if ((t = e.target.closest('[data-block]'))) {
        var b = t.getAttribute('data-block'), i = form.blocked.indexOf(b);
        if (i === -1) form.blocked.push(b); else form.blocked.splice(i, 1);
        draw(t.getAttribute('data-key'));
        return;
      }
      if (!(t = e.target.closest('[data-act]'))) return;
      var act = t.getAttribute('data-act');
      if (act === 'kids') { form.kids = !form.kids; if (form.kids) form.adult = false; draw('pf:kids'); }
      else if (act === 'adult') {
        if (form.adult) { form.adult = false; draw('pf:adult'); return; }
        var allow = function () { form.adult = true; form.locked = true; draw('pf:adult'); };
        if (!hasPin()) createPin('Para liberar conteúdo adulto, crie um PIN da casa').then(function (ok) { if (ok) allow(); });
        else allow();
      }
      else if (act === 'locked') {
        if (form.locked && form.adult) { toast('Perfil com conteúdo adulto precisa pedir o PIN'); return; }
        if (!form.locked && !hasPin()) {
          createPin().then(function (ok) { if (ok) { form.locked = true; draw('pf:locked'); } });
        } else { form.locked = !form.locked; draw('pf:locked'); }
      } else if (act === 'save') {
        var name = form.name.trim();
        if (!name) { toast('Escreva o nome do perfil'); refocus(v, 'pf:name'); return; }
        var finish = function () {
          var data = { id: p ? p.id : 'p' + Date.now().toString(36), name: name, color: form.color, kids: form.kids, locked: form.locked || form.adult, adult: !form.kids && form.adult, blocked: form.blocked };
          if (p) profiles = profiles.map(function (x) { return x.id === p.id ? data : x; }); else profiles.push(data);
          saveProfiles();
          toast(p ? 'Perfil salvo' : 'Perfil criado');
          if (!me || me.id === data.id) { useProfile(data); location.hash = '#/inicio'; return; }
          invalidate('#/perfis'); invalidate('#/config');
          history.back();
        };
        if (form.kids && !hasPin()) createPin('Para o perfil infantil funcionar, crie um PIN da casa').then(function (ok) { if (ok) finish(); });
        else finish();
      } else if (act === 'del') {
        if (t.getAttribute('data-confirm') !== '1') { t.setAttribute('data-confirm', '1'); t.textContent = 'Aperte de novo para excluir'; return; }
        profiles = profiles.filter(function (x) { return x.id !== p.id; });
        saveProfiles();
        store.del('ftv.p.' + p.id);
        toast('Perfil excluído');
        if (me && me.id === p.id) { me = null; location.hash = '#/perfis'; return; }
        invalidate('#/perfis'); invalidate('#/config');
        history.back();
      }
    });
  }

  // ---------- Início ----------
  function viewHome(v) {
    v.el.innerHTML = '<section class="hero" id="hero"><img class="hero-art" alt="" hidden><div class="hero-body">' +
      '<h1 class="hero-title"></h1><div class="hero-meta"></div><p class="hero-desc"></p></div></section>' +
      '<div class="scroller v" id="home-rows"></div>';
    function rows() {
      var html = '';
      var cont = continueIds();
      if (cont.length) html += row('Continuar assistindo', cont.map(continueCard).join(''));
      var home = homeCountry();
      var chans = channels().filter(function (c) { return inCountry(c, home); });
      setLiveContext('home', chans);
      if (chans.length) html += row('Ao vivo agora', chans.slice(0, 24).map(function (c) { return channelCard(c, 'home'); }).join('') +
        (chans.length > 24 ? moreCard('#/aovivo', chans.length) : ''), countryName(home));
      var off = channels().filter(function (c) { return c.official; })
        .sort(function (a, b) { return inCountry(b, home) - inCountry(a, home); });
      setLiveContext('oficiais', off);
      if (off.length) html += row('Canais grátis oficiais', off.slice(0, 24).map(function (c) { return channelCard(c, 'oficiais'); }).join('') +
        (off.length > 24 ? moreCard('#/aovivo/oficiais', off.length) : ''), 'Pluto TV, Samsung TV Plus, Plex e outros, com anúncios');
      var rec = recommended();
      if (rec) html += row('Recomendados para você', rec.list.slice(0, 20).map(movieCard).join(''), 'porque você gosta de ' + rec.genre.toLowerCase());
      var favs = D.favs.map(favCardHtml).filter(Boolean);
      if (favs.length) html += row('Favoritos', favs.slice(0, 24).join(''));
      var ms = movies();
      var withPt = ms.filter(isPt);
      if (withPt.length) html += row('Com legenda em português', withPt.slice(0, 24).map(movieCard).join('') +
        (withPt.length > 24 ? moreCard('#/filmes/pt', withPt.length) : ''));
      C.genres.slice(0, 4).forEach(function (g) {
        var list = ms.filter(function (m) { return genresOf(m).indexOf(g.name) !== -1; });
        if (list.length >= 4) html += row(g.name, list.slice(0, 24).map(movieCard).join('') +
          (list.length > 24 ? moreCard('#/filmes/' + encodeURIComponent('g:' + g.name), list.length) : ''));
      });
      C.collections.forEach(function (c) {
        if (c.type === 'series') {
          var ss = seriesList().filter(function (s) { return s.collections.indexOf(c.id) !== -1; });
          if (ss.length) html += row(c.label, ss.slice(0, 24).map(seriesCard).join('') + (ss.length > 24 ? moreCard('#/series', ss.length) : ''));
        } else {
          var list = ms.filter(function (m) { return m.collections.indexOf(c.id) !== -1; });
          if (list.length) html += row(c.label, list.slice(0, 24).map(movieCard).join('') +
            (list.length > 24 ? moreCard('#/filmes/' + encodeURIComponent('c:' + c.id), list.length) : ''));
        }
      });
      $('#home-rows', v.el).innerHTML = html || emptyState('Nada por aqui ainda', me.kids
        ? 'Ainda não há canais ou desenhos liberados para o perfil infantil.' : 'O catálogo está vazio. Veja o guia de instalação para rodar o robô.');
    }
    rows();
    v.refresh = rows;
    var heroTimer;
    v.el.addEventListener('focusin', function (e) {
      var card = e.target.closest('.card');
      if (!card) return;
      clearTimeout(heroTimer);
      heroTimer = setTimeout(function () { updateHero(v.el, card.getAttribute('data-key')); }, 120);
    });
    var first = v.el.querySelector('.card');
    if (first) updateHero(v.el, first.getAttribute('data-key'));
  }

  function subBadge(item) {
    if (!isPt(item)) return '<span class="badge quiet">Sem legenda PT</span>';
    return '<span class="badge sub">' + (item.sub.kind === 'traducao-automatica' ? 'Legenda PT automática' : 'Legenda PT') + '</span>';
  }
  function updateHero(root, key) {
    if (!key) return;
    var kind = key.split(':')[0], id = key.slice(kind.length + 1);
    var h = '', meta = [], desc = '', img = '', isLogo = false;
    if (kind === 'cont' && D.progress[id]) {
      var p = D.progress[id];
      var real = p.kind === 'ep' ? idx.ep[id] && idx.ep[id].series : idx.movie[id];
      h = p.title; img = p.poster;
      meta.push('Faltam ' + fmtDur(Math.max(60, p.d - p.t)));
      if (real) desc = (real.tmdb && real.tmdb.overview) || real.desc || '';
    } else if ((kind === 'movie' && idx.movie[id]) || (kind === 'series' && idx.series[id])) {
      var x = kind === 'movie' ? idx.movie[id] : idx.series[id];
      h = title(x); img = art(x); desc = (x.tmdb && x.tmdb.overview) || x.desc;
      if (x.year) meta.push(x.year);
      if (kind === 'movie' && x.duration) meta.push(fmtDur(x.duration));
      if (kind === 'series') meta.push(plural(x.episodes.length, 'episódio', 'episódios'));
      if (genresOf(x).length) meta.push(esc(genresOf(x).slice(0, 2).join(', ')));
      meta.push(kind === 'movie' ? subBadge(x) : (seriesHasPt(x) ? '<span class="badge sub">Legenda PT</span>' : ''));
    } else if (kind === 'live' && idx.live[id]) {
      var c = idx.live[id];
      h = c.name; img = c.logo; isLogo = true;
      meta.push('<span class="badge live"><span class="dot"></span>Ao vivo</span>');
      if (c.country) meta.push(esc(countryName(c.country)) + (c.pt && c.country !== 'BR' ? ', em português' : ''));
      if (c.quality) meta.push(c.quality);
      if (c.official) meta.push('<span class="badge sub">Grátis oficial</span>');
      meta.push(c.online ? '<span class="ok">Online</span>' : 'Não confirmado hoje');
      var nn = nowNext(c.id);
      if (nn && nn.now) desc = 'Agora: ' + nn.now.t + ' (até ' + fmtHour(nn.now.e) + ')' + (nn.next ? '. Depois: ' + nn.next.t + ', às ' + fmtHour(nn.next.s) : '');
      else if (nn && nn.next) desc = 'Às ' + fmtHour(nn.next.s) + ': ' + nn.next.t;
      else desc = catNames(c);
    } else return;
    var hero = $('#hero', root);
    var im = $('.hero-art', hero);
    if (img) { im.src = img; im.hidden = false; im.className = 'hero-art' + (isLogo ? ' is-logo' : ''); } else im.hidden = true;
    im.onerror = function () { im.hidden = true; };
    $('.hero-title', hero).textContent = h;
    $('.hero-meta', hero).innerHTML = meta.filter(Boolean).map(function (m) { return '<span>' + m + '</span>'; }).join('');
    $('.hero-desc', hero).textContent = desc || '';
  }
  function catNames(c) {
    return c.categories.map(function (k) { var x = C.live.categories.filter(function (y) { return y.id === k; })[0]; return x ? x.name : ''; }).filter(Boolean).join(', ');
  }

  // ---------- Canais ao vivo ----------
  function viewLive(v, arg) {
    var sel = { cat: 'todos', country: arg === 'oficiais' ? 'todos' : homeCountry(), q: 'todas', off: arg === 'oficiais' };
    var MAX = 400;
    v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Canais ao vivo</h1>' +
      '<input class="text-input f lv-q" id="lv-q" data-key="lv:q" type="search" autocomplete="off" spellcheck="false" placeholder="Procurar canal ou programa que está passando">' +
      '<div id="lv-chips"></div><div class="count" id="lv-count"></div></div>' +
      '<div class="scroller v"><div class="grid" data-memory id="lv-grid"></div></div>';
    function query() { var i = $('#lv-q', v.el); return i ? norm(i.value).trim() : ''; }
    function matches(ch, q) {
      if (norm(ch.name).indexOf(q) !== -1) return true;
      var nn = nowNext(ch.id);
      return !!(nn && nn.now && norm(nn.now.t).indexOf(q) !== -1);
    }
    function base() {
      var q = query();
      // com busca, procura em todos os países
      return channels().filter(function (ch) {
        if (q.length >= 2) return matches(ch, q) && (!sel.off || ch.official);
        return inCountry(ch, sel.country) && (!sel.off || ch.official);
      });
    }
    function chips() {
      var list = base();
      var cats = C.live.categories.filter(function (c) { return list.some(function (ch) { return ch.categories.indexOf(c.id) !== -1; }); });
      var html = '<div class="chips" data-memory>' +
        '<button class="chip on f" data-key="lv:country" data-act="country">País: ' + esc(sel.country === 'todos' ? 'todos' : countryName(sel.country)) + ' ▾</button>' +
        '<button class="chip toggle f' + (sel.off ? ' on' : '') + '" data-key="lv:off" data-act="off">Só grátis oficiais</button>' +
        chip('q', 'todas', 'Qualquer qualidade') + chip('q', 'hd', 'HD') + chip('q', 'sd', 'SD') + '</div>';
      html += '<div class="chips" data-memory>' + chip('cat', 'todos', 'Todas as categorias') + cats.map(function (c) { return chip('cat', c.id, c.name); }).join('') + '</div>';
      $('#lv-chips', v.el).innerHTML = html;
    }
    function chip(group, val, label) {
      return '<button class="chip f' + (sel[group] === val ? ' on' : '') + '" data-key="lv:' + group + ':' + esc(val) + '" data-sel="' + group + '" data-val="' + esc(val) + '">' + esc(label) + '</button>';
    }
    function grid() {
      var list = base().filter(function (ch) {
        var q = parseInt(ch.quality, 10) || 0;
        return (sel.cat === 'todos' || ch.categories.indexOf(sel.cat) !== -1) &&
          (sel.q === 'todas' || (sel.q === 'hd' ? q >= 720 : q > 0 && q < 720));
      });
      setLiveContext('aovivo', list);
      var shown = list.slice(0, MAX);
      $('#lv-count', v.el).textContent = (query().length >= 2 ? 'Busca em todos os países: ' : '') + plural(list.length, 'canal', 'canais') + ', ' + list.filter(function (c) { return c.online; }).length + ' confirmados online' +
        (list.length > MAX ? '. Mostrando os ' + MAX + ' primeiros: escolha um país ou use a Busca.' : '');
      $('#lv-grid', v.el).innerHTML = shown.length ? shown.map(function (c) { return channelCard(c, 'aovivo'); }).join('') :
        emptyState('Nenhum canal com esses filtros', 'Escolha outro país, categoria ou qualidade.');
    }
    function pickCountry() {
      var counts = {};
      channels().forEach(function (c) { var k = c.country || '??'; counts[k] = (counts[k] || 0) + 1; });
      var list = C.live.countries.filter(function (c) { return counts[c.code]; });
      var ptCount = channels().filter(function (c) { return inCountry(c, 'pt'); }).length;
      var html = '<h2>Escolha o país</h2><div class="country-list">' +
        '<button class="chip f' + (sel.country === 'pt' ? ' on' : '') + '" data-key="cp:pt" data-cp="pt">🇧🇷 Brasil e em português (' + ptCount + ')</button>' +
        '<button class="chip f' + (sel.country === 'todos' ? ' on' : '') + '" data-key="cp:todos" data-cp="todos">Todos os países (' + channels().length + ')</button>' +
        list.map(function (c) { return '<button class="chip f' + (sel.country === c.code ? ' on' : '') + '" data-key="cp:' + esc(c.code) + '" data-cp="' + esc(c.code) + '">' + esc((c.flag ? c.flag + ' ' : '') + c.name) + ' (' + counts[c.code] + ')</button>'; }).join('') +
        '</div><div class="btn-row"><button class="btn f" data-key="cp:close" data-cp="">Fechar</button></div>';
      openModal(html, function (k) { if (k === 'back') { closeModal(); return true; } return false; }, function (e) {
        var b = e.target.closest('[data-cp]');
        if (!b) return;
        var code = b.getAttribute('data-cp');
        closeModal();
        if (code) { sel.country = code; sel.cat = 'todos'; chips(); grid(); refocus(v, 'lv:country'); }
      });
      var cur = $('[data-key="cp:' + cssEsc(sel.country) + '"]', $('#modal'));
      if (cur) focusEl(cur, true);
    }
    chips(); grid();
    v.refresh = grid;
    var qTimer;
    $('#lv-q', v.el).addEventListener('input', function () { clearTimeout(qTimer); qTimer = setTimeout(function () { chips(); grid(); }, 150); });
    v.el.addEventListener('click', function (e) {
      var a = e.target.closest('[data-act]');
      if (a && a.getAttribute('data-act') === 'country') { pickCountry(); return; }
      if (a && a.getAttribute('data-act') === 'off') { sel.off = !sel.off; sel.cat = 'todos'; chips(); grid(); refocus(v, 'lv:off'); return; }
      var b = e.target.closest('[data-sel]');
      if (!b) return;
      sel[b.getAttribute('data-sel')] = b.getAttribute('data-val');
      chips(); grid(); refocus(v, b.getAttribute('data-key'));
    });
  }

  // ---------- Guia de programação (grade do dia) ----------
  var GD_REM_PER_MIN = 0.2; // 30 min = 6rem
  function fmtHM(unix) { var d = new Date(unix * 1000); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function viewGuide(v) {
    var sel = { country: homeCountry() };
    var now = Math.floor(Date.now() / 1000);
    var start = Math.floor((now - 1800) / 1800) * 1800, end = start + 12 * 3600;
    var x = function (t) { return (Math.max(t, start) - start) / 60 * GD_REM_PER_MIN; };
    function rows() {
      return channels().filter(function (ch) {
        var p = EPG[ch.id];
        if (!p || !p.length) return false;
        if (sel.country === 'fav') return isFav('live:' + ch.id);
        return inCountry(ch, sel.country);
      });
    }
    function chip(val, label) { return '<button class="chip f' + (sel.country === val ? ' on' : '') + '" data-key="gd:c:' + val + '" data-gc="' + val + '">' + label + '</button>'; }
    function draw() {
      now = Math.floor(Date.now() / 1000);
      var list = rows(), width = x(end), times = '', t, firstNow = null;
      for (t = start; t < end; t += 1800) times += '<span class="gd-time" style="left:' + x(t) + 'rem">' + fmtHM(t) + '</span>';
      var body = list.map(function (ch) {
        var blocks = EPG[ch.id].map(function (p, i) {
          if (p.e <= start || p.s >= end) return '';
          var isNow = p.s <= now && p.e > now, past = p.e <= now;
          var key = 'gd:' + ch.id + ':' + i;
          if (isNow && !firstNow) firstNow = key;
          var w = Math.max(x(p.e) - x(p.s), 1.2);
          return '<button class="gd-prog f' + (isNow ? ' is-now' : past ? ' is-past' : '') + '" data-key="' + esc(key) + '" data-ch="' + esc(ch.id) + '" data-i="' + i + '" style="left:' + x(p.s) + 'rem;width:' + w + 'rem">' +
            '<b>' + esc(p.t) + '</b><small>' + fmtHM(p.s) + ' – ' + fmtHM(p.e) + '</small></button>';
        }).join('');
        return '<div class="gd-row"><div class="gd-name">' + (ch.logo ? '<img src="' + esc(ch.logo) + '" alt="" loading="lazy" onerror="this.remove()">' : '') + '<span>' + esc(ch.name) + '</span></div>' +
          '<div class="gd-track" style="width:' + width + 'rem">' + blocks + '</div></div>';
      }).join('');
      v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Guia de programação</h1>' +
        '<div class="chips" data-memory>' + chip('pt', '🇧🇷 Brasil e em português') + chip('todos', 'Todos os países') + chip('fav', 'Favoritos') + '</div>' +
        '<p class="count">' + plural(list.length, 'canal', 'canais') + ' com guia · das ' + fmtHM(start) + ' às ' + fmtHM(end) + '. OK num programa no ar abre o canal; nos outros, mostra os detalhes.</p></div>' +
        (list.length ? '<div class="gd-scroll" id="gd-scroll"><div class="gd-inner">' +
          '<div class="gd-head"><div class="gd-name"></div><div class="gd-times" style="width:' + width + 'rem">' + times + '</div></div>' + body +
          '<div class="gd-now" style="left:calc(var(--gd-names) + ' + x(now) + 'rem)"></div></div></div>'
          : emptyState('Nenhum canal com guia aqui', 'Escolha outra opção acima. O guia cobre os canais que têm programação publicada.'));
      v.lastKey = firstNow || v.lastKey;
      var sc = $('#gd-scroll', v.el);
      if (sc) {
        var remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        sc.scrollLeft = Math.max(0, (x(now) - 6) * remPx);
      }
    }
    function details(ch, p) {
      var html = '<h2>' + esc(p.t) + '</h2><p class="pin-note">' + esc(ch.name) + ' · ' + fmtHM(p.s) + ' às ' + fmtHM(p.e) + '</p>' +
        (p.d ? '<p class="gd-desc">' + esc(p.d) + '</p>' : '') +
        '<div class="btn-row"><button class="btn primary f" data-key="gd:go" data-gd="go">Ir para o canal</button><button class="btn f" data-key="gd:close" data-gd="close">Fechar</button></div>';
      openModal(html, function (k) { if (k === 'back') { closeModal(); return true; } return false; }, function (e) {
        var b = e.target.closest('[data-gd]');
        if (!b) return;
        closeModal();
        if (b.getAttribute('data-gd') === 'go') watch(ch);
      });
    }
    function watch(ch) {
      P.liveList = rows().map(function (c) { return c.id; });
      location.hash = '#/play/live/' + encodeURIComponent(ch.id);
    }
    draw();
    v.refresh = function () { var k = v.lastKey; draw(); if (k) v.lastKey = k; };
    v.el.addEventListener('click', function (e) {
      var c = e.target.closest('[data-gc]');
      if (c) { sel.country = c.getAttribute('data-gc'); v.lastKey = null; draw(); refocus(v, 'gd:c:' + sel.country); return; }
      var b = e.target.closest('.gd-prog');
      if (!b) return;
      var ch = idx.live[b.getAttribute('data-ch')], p = ch && EPG[ch.id][+b.getAttribute('data-i')];
      if (!p) return;
      var t = Math.floor(Date.now() / 1000);
      if (p.s <= t && p.e > t) watch(ch); else details(ch, p);
    });
  }

  // ---------- Filmes ----------
  function viewMovies(v, arg) {
    var sel = arg || 'todos'; // 'todos' | 'pt' | 'g:Terror' | 'c:feature_films'
    v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Filmes</h1><div class="chips" data-memory id="mv-chips"></div>' +
      '<div class="count" id="mv-count"></div></div><div class="scroller v"><div class="grid" data-memory id="mv-grid"></div></div>';
    function chips() {
      var ms = movies();
      var gens = C.genres.filter(function (g) { return ms.some(function (m) { return genresOf(m).indexOf(g.name) !== -1; }); }).slice(0, 10);
      var colls = C.collections.filter(function (c) { return c.type !== 'series' && ms.some(function (m) { return m.collections.indexOf(c.id) !== -1; }); });
      var html = chip('todos', 'Todos');
      gens.forEach(function (g) { html += chip('g:' + g.name, g.name); });
      colls.forEach(function (c) { html += chip('c:' + c.id, c.label); });
      html += '<button class="chip toggle f' + (prefs.onlyPt || sel === 'pt' ? ' on' : '') + '" data-key="mv:pt" data-act="pt">Só com legenda PT</button>';
      $('#mv-chips', v.el).innerHTML = html;
    }
    function chip(val, label) {
      return '<button class="chip f' + (sel === val ? ' on' : '') + '" data-key="mv:' + esc(val) + '" data-val="' + esc(val) + '">' + esc(label) + '</button>';
    }
    function grid() {
      var onlyPt = prefs.onlyPt || sel === 'pt';
      var list = movies().filter(function (m) {
        if (onlyPt && !isPt(m)) return false;
        if (sel.indexOf('g:') === 0) return genresOf(m).indexOf(sel.slice(2)) !== -1;
        if (sel.indexOf('c:') === 0) return m.collections.indexOf(sel.slice(2)) !== -1;
        return true;
      });
      $('#mv-count', v.el).textContent = plural(list.length, 'filme', 'filmes');
      $('#mv-grid', v.el).innerHTML = list.length ? list.map(movieCard).join('') :
        emptyState('Nenhum filme com esse filtro', 'Desligue "Só com legenda PT" ou escolha outro gênero. O robô busca novas legendas todo dia.');
    }
    chips(); grid();
    v.refresh = grid;
    v.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-val]');
      if (b) { sel = b.getAttribute('data-val'); chips(); grid(); refocus(v, b.getAttribute('data-key')); return; }
      if (e.target.closest('[data-act="pt"]')) {
        if (sel === 'pt') sel = 'todos';
        prefs.onlyPt = !prefs.onlyPt; savePrefs(); chips(); grid(); refocus(v, 'mv:pt');
      }
    });
  }

  // ---------- Séries ----------
  function viewSeries(v) {
    v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Séries</h1><div class="chips" data-memory id="sr-chips"></div>' +
      '<div class="count" id="sr-count"></div></div><div class="scroller v"><div class="grid" data-memory id="sr-grid"></div></div>';
    function draw() {
      $('#sr-chips', v.el).innerHTML = '<button class="chip toggle f' + (prefs.onlyPt ? ' on' : '') + '" data-key="sr:pt" data-act="pt">Só com legenda PT</button>';
      var list = seriesList().filter(function (s) { return !prefs.onlyPt || seriesHasPt(s); });
      $('#sr-count', v.el).textContent = plural(list.length, 'série', 'séries');
      $('#sr-grid', v.el).innerHTML = list.length ? list.map(seriesCard).join('') : emptyState('Nenhuma série aqui', 'Desligue "Só com legenda PT" para ver todas.');
    }
    draw();
    v.refresh = draw;
    v.el.addEventListener('click', function (e) {
      if (e.target.closest('[data-act="pt"]')) { prefs.onlyPt = !prefs.onlyPt; savePrefs(); draw(); refocus(v, 'sr:pt'); }
    });
  }

  // ---------- Favoritos ----------
  function viewFavs(v) {
    function draw() {
      var get = function (kind) { return D.favs.filter(function (k) { return k.indexOf(kind + ':') === 0; }).map(favCardHtml).filter(Boolean).join(''); };
      var html = row('Canais', get('live')) + row('Filmes', get('movie')) + row('Séries', get('series'));
      v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Favoritos</h1></div><div class="scroller v">' +
        (html || emptyState('Nenhum favorito ainda', 'Abra um canal, filme ou série e escolha "Adicionar aos favoritos". No canal ao vivo, aperte → e depois Favoritar.')) + '</div>';
    }
    draw();
    v.refresh = draw;
  }

  // ---------- Histórico ----------
  function viewHistory(v) {
    function draw() {
      var live = [], vod = [];
      D.history.forEach(function (h) {
        if (h.kind === 'live' && idx.live[h.id] && liveOk(idx.live[h.id])) live.push(histCard(h));
        else if (h.kind === 'movie' && idx.movie[h.id] && titleOk(idx.movie[h.id])) vod.push(histCard(h));
        else if (h.kind === 'ep' && idx.ep[h.id] && titleOk(idx.ep[h.id].series)) vod.push(histCard(h));
        else if (h.kind === 'remote' && D.progress[h.id]) vod.push(histCard(h));
      });
      var html = row('Canais assistidos', live.join('')) + row('Filmes e séries iniciados', vod.join(''));
      v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Histórico</h1></div><div class="scroller v">' +
        (html ? html + '<div class="btn-row"><button class="btn f" data-key="hist:clear" data-act="clear">Limpar histórico deste perfil</button></div>'
          : emptyState('Nada assistido ainda', 'Os canais e títulos que você abrir aparecem aqui, do mais recente ao mais antigo.')) + '</div>';
    }
    function histCard(h) {
      var when = fmtAgo(h.at);
      if (h.kind === 'live') {
        var ch = idx.live[h.id];
        return '<div class="card channel f" tabindex="0" data-key="h:' + esc(h.kind + h.id) + '" data-live="' + esc(ch.id) + '" data-ctx="hist">' +
          '<div class="frame">' + frameImg(ch.logo, ch.name) + '</div><div class="label">' + esc(ch.name) + '</div><div class="sublabel">' + esc(when) + '</div></div>';
      }
      var x, go, img;
      if (h.kind === 'movie') { x = idx.movie[h.id]; go = '#/filme/' + encodeURIComponent(h.id); img = art(x); }
      else if (h.kind === 'ep') { x = idx.ep[h.id]; go = '#/play/ep/' + encodeURIComponent(h.id); img = art(x.series); x = { title: title(x.series) + ', ' + epLabel(x.ep, x.index) }; }
      else { var p = D.progress[h.id]; x = { title: p.title }; go = '#/play/remote/' + encodeURIComponent(h.id); img = p.poster; }
      return '<div class="card f" tabindex="0" data-key="h:' + esc(h.kind + h.id) + '" data-go="' + go + '">' +
        '<div class="frame">' + frameImg(img, title(x)) + progressBar(h.id) + '</div><div class="label">' + esc(title(x)) + '</div><div class="sublabel">' + esc(when) + '</div></div>';
    }
    setLiveContext('hist', D.history.filter(function (h) { return h.kind === 'live' && idx.live[h.id]; }).map(function (h) { return idx.live[h.id]; }));
    draw();
    v.refresh = draw;
    v.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act="clear"]');
      if (!b) return;
      if (b.getAttribute('data-confirm') !== '1') { b.setAttribute('data-confirm', '1'); b.textContent = 'Aperte de novo para limpar'; return; }
      D.history = []; saveData(); draw(); toast('Histórico limpo'); focusEl($('#tabs .is-current'), true);
    });
  }

  // ---------- Detalhe do filme ----------
  function epLabel(e, i) { return e.episode != null ? ((e.season > 1 ? 'T' + e.season + ' ' : '') + 'E' + e.episode) : 'Episódio ' + (i + 1); }
  function detailHead(x, extraMeta) {
    var t = x.tmdb || {};
    var meta = [];
    if (x.year) meta.push(x.year);
    extraMeta.forEach(function (m) { if (m) meta.push(m); });
    if (genresOf(x).length) meta.push(esc(genresOf(x).join(', ')));
    var orig = t.original && norm(t.original) !== norm(title(x)) ? '<p class="orig">Título original: ' + esc(t.original) + '</p>' : '';
    var cast = t.cast && t.cast.length ? '<p class="cast">Elenco: ' + esc(t.cast.join(', ')) + '</p>' : '';
    return '<h1 class="hero-title">' + esc(title(x)) + '</h1>' + orig +
      '<div class="hero-meta">' + meta.map(function (m) { return '<span>' + m + '</span>'; }).join('') + '</div>' +
      '<p class="detail-desc">' + esc(t.overview || x.desc || '') + '</p>' + cast;
  }
  function viewMovie(v, id, isRemote) {
    function draw() {
      var m = isRemote ? remote[id] : idx.movie[id];
      if (!m || (!isRemote && !titleOk(m))) { v.el.innerHTML = emptyState('Filme não encontrado', 'Ele saiu do catálogo ou não está liberado para este perfil.', { label: 'Voltar', action: 'back' }); return; }
      var key = 'movie:' + m.id, p = D.progress[m.id], resume = inProgress(m.id);
      var playBase = (isRemote ? '#/play/remote/' : '#/play/movie/') + encodeURIComponent(m.id);
      v.el.innerHTML = '<div class="detail">' + (art(m) ? '<img class="detail-art" src="' + esc(art(m)) + '" alt="" onerror="this.remove()">' : '') +
        '<div class="detail-body">' + detailHead(m, [m.duration ? fmtDur(m.duration) : '', subBadge(m)]) +
        '<div class="btn-row" data-memory>' +
        (resume ? '<button class="btn primary f" data-key="play" data-go="' + playBase + '">Continuar de ' + fmtClock(p.t) + '</button>' +
          '<button class="btn f" data-key="start" data-go="' + playBase + '/inicio">Assistir do começo</button>'
          : '<button class="btn primary f" data-key="play" data-go="' + playBase + '/inicio">Assistir</button>') +
        (isRemote ? '' : '<button class="btn f" data-key="fav" data-action="fav" data-fav="' + esc(key) + '">' + (isFav(key) ? '✓ Nos favoritos' : 'Adicionar aos favoritos') + '</button>') +
        '</div></div>' + (isRemote ? '' : relatedRow(m)) + '</div>';
    }
    draw();
    v.refresh = draw;
  }
  function relatedRow(m) {
    var g = genresOf(m)[0], list, label;
    if (g) { list = movies().filter(function (x) { return x.id !== m.id && genresOf(x).indexOf(g) !== -1; }); label = 'Mais de ' + g.toLowerCase(); }
    if (!list || list.length < 3) {
      var coll = (m.collections || []).filter(function (c) { return c !== '_pt' && idx.coll[c]; })[0];
      if (!coll) return '';
      list = movies().filter(function (x) { return x.id !== m.id && x.collections.indexOf(coll) !== -1; });
      label = 'Mais de ' + idx.coll[coll].label.toLowerCase();
    }
    if (!list.length) return '';
    return '<div class="scroller related">' + row(label.charAt(0).toUpperCase() + label.slice(1), list.slice(0, 20).map(movieCard).join('')) + '</div>';
  }

  // ---------- Detalhe da série ----------
  function nextEpisode(s) {
    var best = null;
    s.episodes.forEach(function (e) { if (inProgress(e.id) && (!best || D.progress[e.id].at > D.progress[best.id].at)) best = e; });
    if (best) return { ep: best, resume: true };
    for (var i = 0; i < s.episodes.length; i++) if (!D.watched[s.episodes[i].id]) return { ep: s.episodes[i], resume: false };
    return { ep: s.episodes[0], resume: false };
  }
  function viewSerie(v, id) {
    function draw() {
      var s = idx.series[id];
      if (!s || !titleOk(s)) { v.el.innerHTML = emptyState('Série não encontrada', 'Ela saiu do catálogo ou não está liberada para este perfil.', { label: 'Voltar', action: 'back' }); return; }
      var key = 'series:' + s.id, nx = nextEpisode(s), nxi = s.episodes.indexOf(nx.ep);
      var html = '<div class="detail">' + (art(s) ? '<img class="detail-art" src="' + esc(art(s)) + '" alt="" onerror="this.remove()">' : '') +
        '<div class="detail-body">' + detailHead(s, [plural(s.episodes.length, 'episódio', 'episódios'), seriesHasPt(s) ? '<span class="badge sub">Legenda PT</span>' : '']) +
        '<div class="btn-row" data-memory>' +
        '<button class="btn primary f" data-key="play" data-go="#/play/ep/' + encodeURIComponent(nx.ep.id) + (nx.resume ? '' : '/inicio') + '">' +
        (nx.resume ? 'Continuar ' : 'Assistir ') + epLabel(nx.ep, nxi) + '</button>' +
        '<button class="btn f" data-key="fav" data-action="fav" data-fav="' + esc(key) + '">' + (isFav(key) ? '✓ Nos favoritos' : 'Adicionar aos favoritos') + '</button>' +
        '</div></div><div class="scroller v episodes" data-memory>';
      s.episodes.forEach(function (e, i) {
        var meta = [fmtDur(e.duration)];
        if (isPt(e)) meta.push(e.sub.kind === 'traducao-automatica' ? 'Legenda PT automática' : 'Legenda PT');
        if (D.watched[e.id]) meta.push('Assistido');
        html += '<div class="episode f" tabindex="0" data-key="ep:' + esc(e.id) + '" data-go="#/play/ep/' + encodeURIComponent(e.id) + '">' +
          '<div class="num">' + esc(e.episode != null ? epLabel(e, i) : String(i + 1)) + '</div>' +
          '<div class="thumb">' + frameImg(e.poster, e.title) + progressBar(e.id) + '</div>' +
          '<div class="ep-title">' + esc(e.title) + '</div><div class="ep-meta">' + meta.filter(Boolean).join(', ') + '</div></div>';
      });
      v.el.innerHTML = html + '</div></div>';
    }
    draw();
    v.refresh = draw;
  }

  // ---------- Busca ----------
  var ARCHIVE = 'https://archive.org';
  function viewSearch(v) {
    v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Busca</h1>' +
      '<div class="search-box" data-memory><input class="text-input search-input f" id="q" data-key="q" type="search" placeholder="Canal, filme ou série" autocomplete="off">' +
      (me.kids ? '' : '<button class="btn f" data-key="ia" data-action="archive">Procurar no Internet Archive</button>') + '</div>' +
      '<div class="suggest" id="suggest" data-memory></div></div><div class="scroller v" id="results"></div>';
    var input = $('#q', v.el), timer;
    function run() {
      var q = norm(input.value), box = $('#results', v.el), sug = $('#suggest', v.el);
      if (q.length < 2) {
        sug.innerHTML = '';
        box.innerHTML = '<p class="count">Digite pelo menos 2 letras. As sugestões aparecem enquanto você digita.</p>';
        return;
      }
      var words = q.split(' ');
      var hit = function (t) { var n = norm(t); return words.every(function (w) { return n.indexOf(w) !== -1; }); };
      var hitX = function (x) { return hit(x.title) || (x.tmdb && (hit(x.tmdb.title || '') || hit(x.tmdb.original || ''))); };
      var chans = channels().filter(function (c) { return hit(c.name); });
      var ms = movies().filter(hitX);
      var ss = seriesList().filter(function (s) { return hitX(s) || s.episodes.some(function (e) { return hit(e.title); }); });
      setLiveContext('busca', chans);
      // sugestões instantâneas: os 6 primeiros nomes, cada um abre direto
      var sugg = chans.slice(0, 2).map(function (c) { return ['live', c.id, c.name]; })
        .concat(ms.slice(0, 3).map(function (m) { return ['movie', m.id, title(m)]; }))
        .concat(ss.slice(0, 2).map(function (s) { return ['series', s.id, title(s)]; })).slice(0, 6);
      sug.innerHTML = sugg.map(function (s) {
        var attr = s[0] === 'live' ? 'data-live="' + esc(s[1]) + '" data-ctx="busca"' : 'data-go="#/' + (s[0] === 'movie' ? 'filme/' : 'serie/') + encodeURIComponent(s[1]) + '"';
        return '<button class="chip f" data-key="sg:' + esc(s[0] + s[1]) + '" ' + attr + '>' + esc(s[2]) + '</button>';
      }).join('');
      var html = row('Canais', chans.slice(0, 30).map(function (c) { return channelCard(c, 'busca'); }).join('')) +
        row('Filmes', ms.slice(0, 40).map(movieCard).join(''), ms.length > 40 ? 'mostrando 40 de ' + ms.length : '') +
        row('Séries', ss.slice(0, 30).map(seriesCard).join(''));
      box.innerHTML = (html || '<p class="count">Nada encontrado com "' + esc(input.value) + '".' + (me.kids ? '' : ' Tente "Procurar no Internet Archive".') + '</p>') + '<div id="ia-results"></div>';
    }
    input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(run, 200); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { clearTimeout(timer); run(); } });
    run();
    v.el.addEventListener('click', function (e) { if (e.target.closest('[data-action="archive"]')) searchArchive(v, input.value); });
  }
  function searchArchive(v, term) {
    var q = String(term || '').replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
    if (q.length < 2) { toast('Digite o que procurar primeiro'); return; }
    var box = $('#ia-results', v.el) || $('#results', v.el);
    box.innerHTML = '<p class="count">Procurando no Internet Archive…</p>';
    var colls = C.collections.filter(function (c) { return c.id !== '_pt'; }).map(function (c) { return c.id; }).join(' OR ');
    var params = new URLSearchParams({ q: 'title:(' + q + ') AND mediatype:(movies) AND collection:(' + colls + ')', rows: '40', output: 'json' });
    ['identifier', 'title', 'year'].forEach(function (f) { params.append('fl[]', f); });
    params.append('sort[]', 'downloads desc');
    fetch(ARCHIVE + '/advancedsearch.php?' + params)
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var docs = (d.response && d.response.docs) || [];
        var html = docs.map(function (doc) {
          if (idx.movie[doc.identifier]) return titleOk(idx.movie[doc.identifier]) ? movieCard(idx.movie[doc.identifier]) : '';
          if (idx.ep[doc.identifier]) return titleOk(idx.ep[doc.identifier].series) ? seriesCard(idx.ep[doc.identifier].series) : '';
          var t = Array.isArray(doc.title) ? doc.title[0] : (doc.title || doc.identifier);
          remote[doc.identifier] = remote[doc.identifier] || { id: doc.identifier, title: t, year: parseInt(doc.year, 10) || null, poster: ARCHIVE + '/services/img/' + encodeURIComponent(doc.identifier), loaded: false };
          return '<div class="card f" tabindex="0" data-key="ia:' + esc(doc.identifier) + '" data-go="#/remoto/' + encodeURIComponent(doc.identifier) + '">' +
            '<div class="frame">' + frameImg(remote[doc.identifier].poster, t) + '</div><div class="label">' + esc(t) + '</div></div>';
        }).join('');
        box.innerHTML = html ? row('No Internet Archive', html, plural(docs.length, 'resultado', 'resultados')) : '<p class="count">O Internet Archive não achou nada com esse nome nas coleções de domínio público.</p>';
        var first = box.querySelector('.f');
        if (first) focusEl(first, true);
      })
      .catch(function () { box.innerHTML = '<p class="count">Não deu para falar com o Internet Archive agora. Confira a internet e tente de novo.</p>'; });
  }
  function loadRemote(id) {
    var m = remote[id] || { id: id, title: id };
    remote[id] = m;
    if (m.loaded) return Promise.resolve(m);
    return fetch(ARCHIVE + '/metadata/' + encodeURIComponent(id)).then(function (r) { return r.json(); }).then(function (md) {
      var files = md.files || [], rank = ['h.264', 'h.264 ia', 'mpeg4', '512kb mpeg4'];
      var vids = files.filter(function (f) { return /\.mp4$/i.test(f.name); }).sort(function (a, b) {
        var ra = rank.indexOf(String(a.format || '').toLowerCase()), rb = rank.indexOf(String(b.format || '').toLowerCase());
        return (ra === -1 ? 9 : ra) - (rb === -1 ? 9 : rb);
      });
      var meta = md.metadata || {};
      var url = function (name) { return ARCHIVE + '/download/' + encodeURIComponent(id) + '/' + name.split('/').map(encodeURIComponent).join('/'); };
      m.title = [].concat(meta.title || m.title)[0];
      m.desc = String([].concat(meta.description || '').join(' ')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
      m.year = m.year || parseInt(String([].concat(meta.year || meta.date || '')[0]).slice(0, 4), 10) || null;
      m.video = vids.length ? url(vids[0].name) : null;
      m.duration = vids.length ? parseFloat(vids[0].length) || null : null;
      var pt = files.filter(function (f) { return /\.(srt|vtt)$/i.test(f.name) && /(^|[^a-z])(pt|por|ptbr|pt-br|pt_br|portugu\w*)([^a-z]|$)/i.test(f.name); })[0];
      m.sub = pt ? { url: url(pt.name), kind: 'archive', pt: 'remote' } : null;
      m.loaded = true;
      return m;
    });
  }
  function viewRemote(v, id) {
    v.el.innerHTML = '<div class="empty"><h2>Carregando…</h2><p>Buscando os dados no Internet Archive.</p></div>';
    loadRemote(id).then(function (m) {
      if (!m.video) {
        v.el.innerHTML = emptyState('Sem vídeo compatível', 'Este item não tem uma versão em MP4 que a TV box consiga tocar.', { label: 'Voltar', action: 'back' });
      } else viewMovie(v, id, true);
      if (current === v) focusEl(v.el.querySelector('.f'), true);
    }).catch(function () {
      v.el.innerHTML = emptyState('Não deu para abrir', 'O Internet Archive não respondeu. Tente de novo em instantes.', { label: 'Voltar', action: 'back' });
      focusEl(v.el.querySelector('.f'), true);
    });
  }

  // ---------- Configurações ----------
  function viewConfig(v) {
    function draw(focusKey) {
      var pin = hasPin();
      var html = '<div class="page-head"><h1 class="page-title">Configurações</h1></div><div class="scroller v form">' +
        '<section class="cfg"><h2 class="row-title">Controle parental</h2><p class="count">' +
        (pin ? 'O PIN da casa está ativo. Ele protege esta tela, a saída do perfil infantil e os perfis marcados com PIN.' : 'Crie um PIN de 4 números para proteger esta tela e usar o perfil infantil.') + '</p>' +
        '<div class="btn-row" data-memory>' + (pin
          ? '<button class="btn f" data-key="cfg:pin" data-act="pin">Trocar PIN</button><button class="btn f" data-key="cfg:nopin" data-act="nopin">Remover PIN</button>'
          : '<button class="btn primary f" data-key="cfg:pin" data-act="pin">Criar PIN</button>') + '</div></section>' +
        '<section class="cfg"><h2 class="row-title">Perfis</h2><div class="btn-row" data-memory>' +
        profiles.map(function (p) { return '<button class="btn f" data-key="cfg:p:' + esc(p.id) + '" data-go="#/perfil/' + encodeURIComponent(p.id) + '">' + avatarHtml(p, 'xs') + esc(p.name) + (p.kids ? ' (infantil)' : '') + '</button>'; }).join('') +
        '<button class="btn f" data-key="cfg:new" data-go="#/perfil/novo">+ Novo perfil</button></div>' +
        '<p class="count">Em cada perfil dá para esconder categorias de canal, coleções e gêneros.</p></section>' +
        '<section class="cfg"><h2 class="row-title">Fontes (administrador)</h2><p class="count">Listas de canais, guias de programação, canais com problema e o registro de falhas. As mudanças valem para todos os aparelhos.</p>' +
        '<div class="btn-row" data-memory><button class="btn f" data-key="cfg:fontes" data-go="#/fontes">Abrir Fontes</button></div></section>' +
        '<section class="cfg"><h2 class="row-title">Reprodução</h2><div class="chips" data-memory>' +
        toggle('cfg:fs', 'fs', prefs.fullscreen !== false, 'Abrir o player em tela cheia') +
        toggle('cfg:subs', 'subs', prefs.subs, 'Legenda em português ligada') +
        toggle('cfg:app', 'app', prefs.showAppOnly, 'Mostrar canais que só abrem no app') +
        toggle('cfg:low', 'low', prefs.vodQuality === 'low', 'Filmes em qualidade econômica (internet lenta)') + '</div></section>' +
        '<section class="cfg"><h2 class="row-title">Sobre</h2><p class="count">Catálogo atualizado em ' + esc(new Date(C.generatedAt).toLocaleString('pt-BR')) + ': ' +
        plural(C.live.channels.length, 'canal', 'canais') + ', ' + plural(C.movies.length, 'filme', 'filmes') + ', ' + plural(C.series.length, 'série', 'séries') + '.</p>' +
        '<p class="count">Canais: lista pública iptv-org e lives oficiais das emissoras. Filmes e séries: coleções de domínio público do Internet Archive. Legendas: OpenSubtitles. ' +
        'Este produto usa a API do TMDB, mas não é endossado nem certificado pelo TMDB.</p>' +
        '<div class="btn-row" data-memory><button class="btn danger f" data-key="cfg:wipe" data-act="wipe">Apagar dados deste aparelho</button></div></section></div>';
      v.el.innerHTML = html;
      if (focusKey) refocus(v, focusKey);
    }
    function toggle(key, act, on, label) { return '<button class="chip toggle f' + (on ? ' on' : '') + '" data-key="' + key + '" data-act="' + act + '">' + esc(label) + '</button>'; }
    draw();
    v.refresh = function () { draw(); };
    v.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var a = b.getAttribute('data-act');
      if (a === 'pin') createPin().then(function () { draw('cfg:pin'); });
      else if (a === 'nopin') {
        if (profiles.some(function (p) { return p.kids; })) { toast('Há perfil infantil: o PIN precisa continuar'); return; }
        store.del('ftv.pin'); profiles.forEach(function (p) { p.locked = false; }); saveProfiles(); toast('PIN removido'); draw('cfg:pin');
      } else if (a === 'subs') { prefs.subs = !prefs.subs; savePrefs(); draw('cfg:subs'); }
      else if (a === 'fs') { prefs.fullscreen = prefs.fullscreen === false; savePrefs(); draw('cfg:fs'); }
      else if (a === 'app') { prefs.showAppOnly = !prefs.showAppOnly; savePrefs(); invalidate('#/'); draw('cfg:app'); }
      else if (a === 'low') { prefs.vodQuality = prefs.vodQuality === 'low' ? 'high' : 'low'; savePrefs(); draw('cfg:low'); }
      else if (a === 'wipe') {
        if (b.getAttribute('data-confirm') !== '1') { b.setAttribute('data-confirm', '1'); b.textContent = 'Aperte de novo: apaga perfis, PIN, favoritos e histórico'; return; }
        Object.keys(localStorage).forEach(function (k) { if (k.indexOf('ftv.') === 0) store.del(k); });
        location.replace(location.pathname + '#/perfis');
        location.reload();
      }
    });
  }

  // ====================================================================
  // Fontes (administrador): fontes.json no GitHub + registro do robô
  // ====================================================================
  var GH_REPO = 'Luizfornasier/familiatv';
  function ghApi() { return store.get('ftv.ghApi', 'https://api.github.com'); }
  function ghToken() { return store.get('ftv.ghToken', ''); }
  /** Chama a API do GitHub. Resolve com { status, data }. */
  function gh(method, path, body) {
    var opt = { method: method, cache: 'no-store', headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + ghToken() } };
    if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(ghApi() + '/repos/' + GH_REPO + path, opt).then(function (r) {
      return r.text().then(function (t) { var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) { d = null; } return { status: r.status, data: d }; });
    }, function () { return { status: 0, data: null }; });
  }
  function b64encode(str) { return btoa(unescape(encodeURIComponent(str))); }
  function b64decode(b64) { return decodeURIComponent(escape(atob(String(b64 || '').replace(/\s/g, '')))); }
  function emptyFontes() { return { m3u: [], epg: [], channels: {} }; }
  /** Lê fontes.json do GitHub: { ok, data, sha, status } */
  function readFontes() {
    return gh('GET', '/contents/fontes.json?ref=main').then(function (r) {
      if (r.status === 404) return { ok: true, data: emptyFontes(), sha: null, status: 404 };
      if (r.status !== 200 || !r.data) return { ok: false, status: r.status };
      var data;
      try { data = JSON.parse(b64decode(r.data.content)); } catch (e) { data = null; }
      // arquivo editado à mão com erro: não mostra vazio (salvar por cima apagaria tudo)
      if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, broken: true, status: 200 };
      data.m3u = data.m3u || []; data.epg = data.epg || []; data.channels = data.channels || {};
      if (!Array.isArray(data.m3u) || !Array.isArray(data.epg) || typeof data.channels !== 'object' || Array.isArray(data.channels)) return { ok: false, broken: true, status: 200 };
      return { ok: true, data: data, sha: r.data.sha, status: 200 };
    });
  }
  /** Aplica a mudança e grava; se outro aparelho mexeu antes (409/422), relê e tenta de novo uma vez. */
  function commitFontes(current, msg, mutate) {
    function put(base) {
      var next = JSON.parse(JSON.stringify(base.data));
      mutate(next);
      var body = { message: msg, content: b64encode(JSON.stringify(next, null, 2) + '\n'), branch: 'main' };
      if (base.sha) body.sha = base.sha;
      return gh('PUT', '/contents/fontes.json', body).then(function (r) {
        if (r.status === 200 || r.status === 201) return { ok: true, data: next, sha: r.data && r.data.content ? r.data.content.sha : null };
        return { ok: false, status: r.status };
      });
    }
    return put(current).then(function (res) {
      if (res.ok || (res.status !== 409 && res.status !== 422)) return res;
      return readFontes().then(function (fresh) { return fresh.ok ? put(fresh) : fresh; });
    });
  }
  function ghErrorText(status) {
    if (status === 401 || status === 403) return 'A chave não foi aceita. Confira se ela é deste repositório e tem permissão de leitura e escrita em Contents e Actions, ou crie outra.';
    if (status === 409 || status === 422) return 'As fontes foram mudadas em outro aparelho ao mesmo tempo. Abra a tela de novo e repita.';
    if (!status) return 'Sem conexão com o GitHub agora. Tente de novo em instantes.';
    return 'O GitHub respondeu com erro ' + status + '. Tente de novo em instantes.';
  }
  var CUT_REASON = { paytv: 'TV paga', blocked: 'bloqueado (pedido de retirada no iptv-org)' };
  var REASON = {
    timeout: 'não respondeu a tempo',
    geo: 'bloqueado fora do Brasil (o teste roda nos EUA; pode funcionar em casa)',
    gone: 'o link não existe mais',
    notStream: 'o link abre, mas não é um canal de vídeo',
    http: 'o servidor do canal deu erro'
  };
  function sourceId(name, list) {
    var base = norm(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'fonte', id = base, n = 2;
    var taken = {};
    list.forEach(function (x) { taken[x.id] = true; });
    while (taken[id]) id = base + '-' + (n++);
    return id;
  }
  function adminLinkHtml(status, id, url) {
    var al = (status.adminLinks || {})[id];
    var yt = /youtube\.com|youtu\.be/i.test(url);
    if (!al || (al.url !== url && !yt)) return '<span class="fx-st wait">Link novo aguardando teste: ' + esc(url) + '</span>';
    if (al.ok === true) return '<span class="fx-st ok">Link novo funcionando: ' + esc(url) + '</span>';
    if (al.ok === false) return '<span class="fx-st bad">O link novo também falhou (' + esc(REASON[al.reason] || 'não funcionou') + '): ' + esc(url) + '</span>';
    return '<span class="fx-st wait">' + (yt ? 'Link do YouTube (não passa pelo teste): ' : 'Link novo aguardando teste: ') + esc(url) + '</span>';
  }
  function isLink(u) { return /^https?:\/\/\S+$/i.test(String(u || '').trim()); }

  function viewFontes(v) {
    var st = { phase: ghToken() ? 'loading' : 'token', error: '', data: null, sha: null, status: null, form: null, region: 'pt', busy: false, openCuts: {} };

    function load() {
      st.phase = 'loading'; draw();
      Promise.all([
        readFontes(),
        fetch('catalog/fontes-status.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
      ]).then(function (res) {
        st.status = res[1] || {};
        if (res[0].broken) { st.phase = 'broken'; draw('fx:retry'); return; }
        if (!res[0].ok) { st.phase = 'token'; st.error = ghErrorText(res[0].status); draw('fx:token-forget'); return; }
        st.data = res[0].data; st.sha = res[0].sha; st.phase = 'ready'; st.error = '';
        draw();
      });
    }
    function save(msg, mutate, focusKey) {
      if (st.busy) return;
      st.busy = true;
      commitFontes({ data: st.data, sha: st.sha }, msg, mutate).then(function (r) {
        st.busy = false;
        if (r.broken) { st.phase = 'broken'; st.form = null; draw('fx:retry'); return; }
        if (!r.ok) { toast(ghErrorText(r.status)); if (r.status === 401 || r.status === 403) { st.phase = 'token'; st.error = ghErrorText(r.status); draw('fx:token-forget'); } return; }
        st.data = r.data; st.sha = r.sha; st.form = null;
        toast('Salvo. O catálogo de todos vai ser atualizado em alguns minutos.');
        draw(focusKey);
      });
    }

    function sourceStatus(kind, x) {
      if (x.active === false) return '<span class="fx-st off">Pausada</span>';
      var s = (st.status[kind] || {})[x.id];
      if (!s || s.url !== x.url || (x.updated && Date.parse(s.at) < Date.parse(x.updated))) return '<span class="fx-st wait">Aguardando a próxima atualização</span>';
      var when = fmtAgo(Date.parse(s.at));
      if (!s.ok) return '<span class="fx-st bad">Falhou ' + esc(when) + ': ' + esc(s.error || 'erro') + '</span>';
      if (kind === 'm3u') return '<span class="fx-st ok">' + plural(s.added, 'canal aproveitado', 'canais aproveitados') +
        (s.adult ? ' (' + plural(s.adult, 'adulto na categoria Adulto', 'adultos na categoria Adulto') + ')' : '') +
        (s.cut ? ', ' + plural(s.cut, 'cortado pelos filtros', 'cortados pelos filtros') : '') + ' · ' + esc(when) + '</span>';
      return '<span class="fx-st ok">' + plural(s.channels, 'canal novo', 'canais novos') + ' no guia, ' + plural(s.programs, 'programa', 'programas') + ' · ' + esc(when) + '</span>';
    }
    function sourceList(kind, title, addLabel, note) {
      var list = st.data[kind];
      return '<section class="cfg"><h2 class="row-title">' + title + '</h2><p class="count">' + note + '</p>' +
        (list.length ? '<div class="fx-list">' + list.map(function (x) {
          var k = 'fx:' + kind + ':' + x.id + ':';
          var stx = (st.status[kind] || {})[x.id];
          var cuts = kind === 'm3u' && stx && stx.url === x.url && stx.cutList && stx.cutList.length ? stx.cutList : null;
          return '<div class="fx-item"><div class="fx-main"><b>' + esc(x.name) + '</b><small>' + esc(x.url) + '</small>' + sourceStatus(kind, x) +
            (cuts && st.openCuts[kind + ':' + x.id] ? cutListHtml(cuts) : '') + '</div>' +
            '<div class="btn-row" data-memory>' +
            (cuts ? '<button class="btn f" data-key="' + k + 'cuts" data-act="cuts" data-cuts="' + kind + ':' + esc(x.id) + '">' + (st.openCuts[kind + ':' + x.id] ? 'Esconder cortados' : 'Ver cortados (' + cuts.length + ')') + '</button>' : '') +
            '<button class="btn f" data-key="' + k + 'edit" data-act="edit" data-kind="' + kind + '" data-id="' + esc(x.id) + '">Editar</button>' +
            '<button class="btn f" data-key="' + k + 'pause" data-act="pause" data-kind="' + kind + '" data-id="' + esc(x.id) + '">' + (x.active === false ? 'Reativar' : 'Pausar') + '</button>' +
            '<button class="btn danger f" data-key="' + k + 'del" data-act="del" data-kind="' + kind + '" data-id="' + esc(x.id) + '">Apagar</button></div></div>';
        }).join('') + '</div>' : '<p class="count">Nenhuma cadastrada.</p>') +
        '<div class="btn-row" data-memory><button class="btn f" data-key="fx:add-' + kind + '" data-act="add" data-kind="' + kind + '">' + addLabel + '</button></div></section>';
    }
    function cutListHtml(list) {
      var max = 300;
      return '<ul class="fx-cuts">' + list.slice(0, max).map(function (c) {
        return '<li>' + esc(c.name) + (c.country ? ' <small class="fx-c">' + esc(c.country) + '</small>' : '') + ' — <span>' + esc(CUT_REASON[c.reason] || c.reason) + '</span></li>';
      }).join('') + '</ul>' + (list.length > max ? '<p class="count">Mostrando ' + max + ' de ' + list.length + '.</p>' : '');
    }
    function iptvCuts() {
      var list = (st.status.iptvCut || []).slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'pt-BR'); });
      if (!list.length) return '';
      var open = st.openCuts.iptv;
      return '<section class="cfg"><h2 class="row-title">Lista principal (iptv-org)</h2>' +
        '<p class="count">' + plural(list.length, 'canal cortado', 'canais cortados') + ' pelos filtros de TV paga e de bloqueio.</p>' +
        (open ? cutListHtml(list) : '') +
        '<div class="btn-row" data-memory><button class="btn f" data-key="fx:iptv:cuts" data-act="cuts" data-cuts="iptv">' + (open ? 'Esconder cortados' : 'Ver cortados (' + list.length + ')') + '</button></div></section>';
    }
    function regionOk(f) { return st.region === 'todos' || f.country === 'BR' || f.pt; }
    function failures() {
      var adj = st.data.channels;
      var list = (st.status.falhas || []).filter(function (f) { return !(adj[f.id] && adj[f.id].show); });
      var shown = list.filter(regionOk);
      var max = 150;
      var rows = shown.slice(0, max).map(function (f) {
        var k = 'fx:ch:' + f.id + ':', a = adj[f.id] || {};
        return '<div class="fx-item"><div class="fx-main"><b>' + esc(f.name) + '</b>' + (f.country ? ' <small class="fx-c">' + esc(f.country) + '</small>' : '') +
          '<span class="fx-st bad">' + esc(REASON[f.reason] || 'não funcionou') + (f.at ? ' · ' + esc(fmtAgo(Date.parse(f.at))) : '') + '</span><small>' + esc(f.url) + '</small>' +
          (a.url ? adminLinkHtml(st.status, f.id, a.url) : '') + '</div>' +
          '<div class="btn-row" data-memory>' +
          (f.inCatalog ? '<button class="btn f" data-key="' + k + 'show" data-act="show" data-id="' + esc(f.id) + '" data-name="' + esc(f.name) + '">Mostrar mesmo assim</button>' : '') +
          '<button class="btn f" data-key="' + k + 'url" data-act="churl" data-id="' + esc(f.id) + '" data-name="' + esc(f.name) + '">Trocar link</button>' +
          (a.url ? '<button class="btn f" data-key="' + k + 'unurl" data-act="unurl" data-id="' + esc(f.id) + '" data-name="' + esc(f.name) + '">Desfazer troca</button>' : '') +
          '</div></div>';
      }).join('');
      return '<section class="cfg"><h2 class="row-title">Canais com problema</h2>' +
        '<p class="count">Ficam escondidos para a família. ' + plural(shown.length, 'canal', 'canais') + (shown.length > max ? ' (mostrando ' + max + ')' : '') + '.</p>' +
        '<div class="chips" data-memory><button class="chip toggle f' + (st.region === 'pt' ? ' on' : '') + '" data-key="fx:reg:pt" data-act="region" data-region="pt">Brasil e em português</button>' +
        '<button class="chip toggle f' + (st.region === 'todos' ? ' on' : '') + '" data-key="fx:reg:todos" data-act="region" data-region="todos">Todos os países</button></div>' +
        (rows ? '<div class="fx-list">' + rows + '</div>' : '<p class="count">Nenhum canal com problema aqui.</p>') + '</section>';
    }
    function adjustments() {
      var adj = st.data.channels, errs = st.status.channelErrors || {};
      var ids = Object.keys(adj).filter(function (id) { return adj[id].show || adj[id].url; });
      if (!ids.length) return '';
      return '<section class="cfg"><h2 class="row-title">Canais ajustados por você</h2><div class="fx-list">' + ids.map(function (id) {
        var a = adj[id], ch = idx.live[id], name = ch ? ch.name : id, k = 'fx:ch:' + id + ':';
        return '<div class="fx-item"><div class="fx-main"><b>' + esc(name) + '</b>' +
          (a.show ? '<span class="fx-st ok">Aparece para todos mesmo sem passar no teste</span>' : '') +
          (a.url ? adminLinkHtml(st.status, id, a.url) : '') + (errs[id] ? '<span class="fx-st bad">' + esc(errs[id]) + '</span>' : '') + '</div>' +
          '<div class="btn-row" data-memory>' +
          (a.show ? '<button class="btn f" data-key="' + k + 'show" data-act="show" data-id="' + esc(id) + '" data-name="' + esc(name) + '">Voltar a ocultar</button>' : '') +
          (a.url ? '<button class="btn f" data-key="' + k + 'unurl" data-act="unurl" data-id="' + esc(id) + '" data-name="' + esc(name) + '">Desfazer troca de link</button>' : '') +
          '</div></div>';
      }).join('') + '</div></section>';
    }
    function formHtml() {
      var f = st.form;
      var heads = { m3u: f.id ? 'Editar lista' : 'Nova lista de canais', epg: f.id ? 'Editar guia' : 'Novo guia de programação', channel: 'Trocar o link de ' + f.name };
      return '<section class="cfg fx-form"><h2 class="row-title">' + esc(heads[f.kind]) + '</h2>' +
        (f.kind !== 'channel' ? '<label class="field"><span>Nome</span><input class="text-input f" id="fx-name" data-key="fx:name" maxlength="40" autocomplete="off" value="' + esc(f.name) + '"></label>' : '') +
        '<label class="field"><span>Link</span><input class="text-input f" id="fx-url" data-key="fx:url" autocomplete="off" spellcheck="false" value="' + esc(f.url) + '" placeholder="https://…"></label>' +
        (f.kind === 'channel' ? '<small>O link novo é testado na próxima atualização, como os outros.</small>' : '') +
        (f.error ? '<p class="fx-err">' + esc(f.error) + '</p>' : '') +
        '<div class="btn-row" data-memory><button class="btn primary f" data-key="fx:form-save" data-act="form-save">Salvar</button>' +
        '<button class="btn f" data-key="fx:form-cancel" data-act="form-cancel">Cancelar</button></div></section>';
    }

    function draw(focusKey) {
      var html = '<div class="page-head"><h1 class="page-title">Fontes</h1></div><div class="scroller v form">';
      if (st.phase === 'token') {
        html += '<section class="cfg"><h2 class="row-title">Entrar como administrador</h2>' +
          '<p class="count">Cole aqui a chave do GitHub (token de acesso granular, só do repositório familiatv, com Contents e Actions em leitura e escrita). Ela fica guardada só neste aparelho.</p>' +
          (st.error ? '<p class="fx-err">' + esc(st.error) + '</p>' : '') +
          '<label class="field"><span>Chave do GitHub</span><input class="text-input f" id="fx-token" data-key="fx:token" type="password" autocomplete="off" spellcheck="false"></label>' +
          '<div class="btn-row" data-memory><button class="btn primary f" data-key="fx:token-save" data-act="token-save">Entrar</button>' +
          (ghToken() ? '<button class="btn f" data-key="fx:token-forget" data-act="token-forget">Esquecer a chave</button>' : '') + '</div></section>';
      } else if (st.phase === 'broken') {
        html += '<section class="cfg"><h2 class="row-title">O arquivo fontes.json está com erro</h2>' +
          '<p class="fx-err">O arquivo fontes.json está com erro de escrita (provavelmente foi editado à mão no GitHub). Corrija o arquivo no GitHub ou volte à versão anterior no histórico dele. Enquanto isso, nada é salvo por aqui, para não apagar as fontes.</p>' +
          '<div class="btn-row" data-memory><button class="btn primary f" data-key="fx:retry" data-act="retry">Tentar de novo</button>' +
          '<button class="btn f" data-key="fx:token-forget" data-act="token-forget">Esquecer a chave neste aparelho</button></div></section>';
      } else if (st.phase === 'loading') {
        html += '<p class="count">Carregando as fontes…</p>';
      } else {
        if (st.form) html += formHtml();
        html += sourceList('m3u', 'Listas de canais (M3U)', '+ Adicionar lista', 'Os canais passam pelos filtros: TV por assinatura e a lista de bloqueio ficam de fora; adulto grátis vai para a categoria Adulto, que só aparece nos perfis liberados.') +
          sourceList('epg', 'Guias de programação (XMLTV)', '+ Adicionar guia', 'Link .xml ou .xml.gz. Completam os canais que o guia do iptv-org não cobre.') +
          iptvCuts() +
          failures() + adjustments() +
          '<section class="cfg"><h2 class="row-title">Atualização</h2><p class="count">' + (st.status.generatedAt ? 'Último registro do robô: ' + esc(new Date(st.status.generatedAt).toLocaleString('pt-BR')) + '. ' : '') +
          'Salvar uma mudança já atualiza para todos. Use o botão para rodar de novo sem mudar nada.</p>' +
          '<div class="btn-row" data-memory><button class="btn f" data-key="fx:run" data-act="run">Atualizar agora</button>' +
          '<button class="btn f" data-key="fx:token-forget" data-act="token-forget">Esquecer a chave neste aparelho</button></div></section>';
      }
      v.el.innerHTML = html + '</div>';
      if (focusKey) refocus(v, focusKey);
      else if (st.form) refocus(v, st.form.kind === 'channel' ? 'fx:url' : 'fx:name');
    }

    function findSrc(kind, id) { return st.data[kind].filter(function (x) { return x.id === id; })[0]; }
    v.el.addEventListener('input', function (e) {
      if (!st.form) return;
      if (e.target.id === 'fx-name') st.form.name = e.target.value;
      if (e.target.id === 'fx-url') st.form.url = e.target.value;
    });
    v.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var act = b.getAttribute('data-act'), kind = b.getAttribute('data-kind'), id = b.getAttribute('data-id'), name = b.getAttribute('data-name');
      if (act === 'retry') { load(); return; }
      if (act === 'token-save') {
        var t = ($('#fx-token', v.el).value || '').trim();
        if (!t) { toast('Cole a chave primeiro'); return; }
        store.set('ftv.ghToken', t); st.error = ''; load();
      } else if (act === 'token-forget') {
        store.del('ftv.ghToken'); st.phase = 'token'; st.error = ''; draw('fx:token');
      } else if (act === 'add') {
        st.form = { kind: kind, id: null, name: '', url: '' }; draw();
      } else if (act === 'edit') {
        var x = findSrc(kind, id); st.form = { kind: kind, id: id, name: x.name, url: x.url }; draw();
      } else if (act === 'churl') {
        var cur = (st.data.channels[id] || {}).url || '';
        st.form = { kind: 'channel', id: id, name: name, url: cur }; draw();
      } else if (act === 'form-cancel') {
        var back = st.form.id ? (st.form.kind === 'channel' ? 'fx:ch:' + st.form.id + ':url' : 'fx:' + st.form.kind + ':' + st.form.id + ':edit') : 'fx:add-' + st.form.kind;
        st.form = null; draw(back);
      } else if (act === 'form-save') {
        var f = st.form, nm = String(f.name || '').trim(), url = String(f.url || '').trim();
        if (f.kind !== 'channel' && !nm) { f.error = 'Escreva um nome.'; draw('fx:name'); return; }
        if (!isLink(url)) { f.error = 'O link precisa começar com http:// ou https://'; draw('fx:url'); return; }
        var now = new Date().toISOString();
        if (f.kind === 'channel') {
          save('Fontes: troca o link de ' + f.name, function (d) { d.channels[f.id] = Object.assign({}, d.channels[f.id], { url: url }); }, 'fx:ch:' + f.id + ':url');
        } else if (f.id) {
          save('Fontes: edita ' + nm, function (d) { d[f.kind].forEach(function (x) { if (x.id === f.id) { x.name = nm; x.url = url; x.updated = now; } }); }, 'fx:' + f.kind + ':' + f.id + ':edit');
        } else {
          var nid = sourceId(nm, st.data[f.kind]);
          save('Fontes: adiciona ' + nm, function (d) { d[f.kind].push({ id: sourceId(nm, d[f.kind]), name: nm, url: url, active: true, added: now.slice(0, 10), updated: now }); }, 'fx:' + f.kind + ':' + nid + ':edit');
        }
      } else if (act === 'pause') {
        var src = findSrc(kind, id), on = src.active === false;
        save('Fontes: ' + (on ? 'reativa ' : 'pausa ') + src.name, function (d) { d[kind].forEach(function (x) { if (x.id === id) { x.active = on; x.updated = new Date().toISOString(); } }); }, b.getAttribute('data-key'));
      } else if (act === 'del') {
        if (b.getAttribute('data-confirm') !== '1') { b.setAttribute('data-confirm', '1'); b.textContent = 'Aperte de novo para apagar'; return; }
        var gone = findSrc(kind, id);
        save('Fontes: apaga ' + gone.name, function (d) { d[kind] = d[kind].filter(function (x) { return x.id !== id; }); }, 'fx:add-' + kind);
      } else if (act === 'show') {
        var showing = !!(st.data.channels[id] && st.data.channels[id].show);
        save('Fontes: ' + (showing ? 'volta a ocultar ' : 'mostra mesmo assim ') + name, function (d) {
          var a = Object.assign({}, d.channels[id]);
          if (showing) delete a.show; else a.show = true;
          if (a.show || a.url) d.channels[id] = a; else delete d.channels[id];
        }, 'fx:ch:' + id + ':show');
      } else if (act === 'unurl') {
        save('Fontes: desfaz a troca de link de ' + name, function (d) {
          var a = Object.assign({}, d.channels[id]); delete a.url;
          if (a.show) d.channels[id] = a; else delete d.channels[id];
        }, 'fx:ch:' + id + ':url');
      } else if (act === 'cuts') {
        var ck = b.getAttribute('data-cuts'); st.openCuts[ck] = !st.openCuts[ck]; draw(b.getAttribute('data-key'));
      } else if (act === 'region') {
        st.region = b.getAttribute('data-region'); draw('fx:reg:' + st.region);
      } else if (act === 'run') {
        gh('POST', '/actions/workflows/catalogo.yml/dispatches', { ref: 'main' }).then(function (r) {
          toast(r.status === 204 ? 'Atualização pedida. Em alguns minutos o catálogo de todos muda.' : ghErrorText(r.status));
        });
      }
    });
    if (st.phase === 'loading') load(); else draw('fx:token');
  }

  // ====================================================================
  // navegação pelo controle
  // ====================================================================
  function visible(x) { return x.offsetWidth > 0 || x.offsetHeight > 0; }
  function scopeEls() {
    if (!$('#modal').hidden) return $$('.f', $('#modal')).filter(visible);
    if (P.open) return P.menuOpen ? $$('.f', $('#pmenu')) : [];
    var list = document.body.classList.contains('no-menu') ? [] : $$('#tabs .f');
    if (current) list = list.concat($$('.f', current.el));
    return list.filter(visible);
  }
  function focusEl(t, instant) {
    if (!t) return;
    t.focus({ preventScroll: true });
    try { t.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: instant || reduceMotion ? 'auto' : 'smooth' }); } catch (e) { t.scrollIntoView(false); }
    var mem = t.closest('[data-memory]');
    if (mem) mem._last = t;
    if (current && current.el.contains(t)) current.lastKey = t.getAttribute('data-key');
  }
  function move(dir) {
    var list = scopeEls();
    if (!list.length) return;
    var cur = document.activeElement;
    if (!cur || list.indexOf(cur) === -1) { focusEl(list[0]); return; }
    var r = cur.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var horizontal = dir === 'left' || dir === 'right';
    var best = null, bestScore = Infinity;
    list.forEach(function (x) {
      if (x === cur) return;
      var b = x.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2, primary, secondary;
      if (dir === 'right') { if (b.left < r.right - r.width * 0.5) return; primary = b.left - r.right; secondary = Math.abs(by - cy); }
      else if (dir === 'left') { if (b.right > r.left + r.width * 0.5) return; primary = r.left - b.right; secondary = Math.abs(by - cy); }
      else if (dir === 'down') { if (b.top < r.bottom - r.height * 0.5) return; primary = b.top - r.bottom; secondary = Math.abs(bx - cx); }
      else { if (b.bottom > r.top + r.height * 0.5) return; primary = r.top - b.bottom; secondary = Math.abs(bx - cx); }
      primary = Math.max(0, primary);
      if (horizontal && Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) <= 0) secondary += 5000;
      var score = primary + secondary * (horizontal ? 2 : 1.2);
      if (score < bestScore) { bestScore = score; best = x; }
    });
    if (!best) return;
    var memTo = best.closest('[data-memory]'), memFrom = cur.closest('[data-memory]');
    // entrar no menu ou numa fileira: volta ao último item visitado nela
    if (memTo && memTo !== memFrom && memTo._last && memTo.contains(memTo._last) && visible(memTo._last) && (!horizontal || memTo.id === 'tabs')) best = memTo._last;
    // linha de botões vista pela primeira vez: começa pelo botão principal
    else if (memTo && memTo !== memFrom && !horizontal && memTo.classList.contains('btn-row')) best = $('.f', memTo) || best;
    focusEl(best);
  }

  function keyName(e) {
    var k = e.key, c = e.keyCode;
    var inInput = document.activeElement && document.activeElement.tagName === 'INPUT';
    if (k === 'ArrowUp' || c === 38) return 'up';
    if (k === 'ArrowDown' || c === 40) return 'down';
    if (k === 'ArrowLeft' || c === 37) return 'left';
    if (k === 'ArrowRight' || c === 39) return 'right';
    if (k === 'Enter' || c === 13 || c === 23) return 'ok';
    if (k === 'Escape' || k === 'GoBack' || k === 'BrowserBack' || c === 27 || c === 10009 || c === 461 || c === 4) return 'back';
    if (k === 'Backspace' || c === 8) return inInput ? null : 'back';
    if (!inInput && /^[0-9]$/.test(k)) return 'n' + k;
    if (k === 'MediaPlayPause' || c === 179 || (k === ' ' && !inInput)) return 'playpause';
    if (k === 'MediaPlay' || c === 415) return 'play';
    if (k === 'MediaPause' || c === 19) return 'pause';
    if (k === 'MediaFastForward' || c === 417 || c === 228) return 'ff';
    if (k === 'MediaRewind' || c === 412 || c === 227) return 'rw';
    if (k === 'ChannelUp' || k === 'PageUp' || c === 427 || c === 33) return 'chup';
    if (k === 'ChannelDown' || k === 'PageDown' || c === 428 || c === 34) return 'chdown';
    return null;
  }

  var ROOTS = ['#/inicio', '#/aovivo', '#/guia', '#/filmes', '#/series', '#/favoritos', '#/historico', '#/buscar', '#/config'];
  function goBack() {
    var h = location.hash || '#/inicio';
    if (h === '#/inicio' || h === '#/perfis') return;
    if (ROOTS.indexOf(h) !== -1) { location.hash = '#/inicio'; return; }
    if (history.length > 1) history.back(); else location.hash = '#/inicio';
  }

  document.addEventListener('keydown', function (e) {
    var k = keyName(e);
    if (!k) return;
    if (!$('#modal').hidden) { e.preventDefault(); modalKey(k); return; }
    if (P.open && !P.menuOpen) { e.preventDefault(); playerKey(k); return; }
    var active = document.activeElement, inInput = active && active.tagName === 'INPUT';
    if (inInput && (k === 'left' || k === 'right')) {
      var atStart = active.selectionStart === 0 && active.selectionEnd === 0, atEnd = active.selectionStart === active.value.length;
      if ((k === 'left' && !atStart) || (k === 'right' && !atEnd)) return;
    }
    if (inInput && k === 'ok') return;
    if (k === 'up' || k === 'down' || k === 'left' || k === 'right') { e.preventDefault(); move(k); return; }
    if (k === 'ok') { if (active && active.classList.contains('f')) { e.preventDefault(); active.click(); } return; }
    if (k === 'back') { e.preventDefault(); if (P.menuOpen) { closeMenu(); return; } goBack(); }
  });

  document.addEventListener('click', function (e) {
    if (e.target.closest('#modal')) return;
    var t = e.target.closest('[data-live]');
    if (t) {
      var ctx = t.getAttribute('data-ctx');
      P.liveList = liveContexts[ctx] || channels().map(function (c) { return c.id; });
      location.hash = '#/play/live/' + encodeURIComponent(t.getAttribute('data-live'));
      return;
    }
    var g = e.target.closest('[data-go]');
    if (g) { location.hash = g.getAttribute('data-go'); return; }
    var a = e.target.closest('[data-action]');
    if (!a) return;
    var act = a.getAttribute('data-action');
    if (act === 'back') goBack();
    else if (act === 'reload') location.reload();
    else if (act === 'fav') {
      var added = toggleFav(a.getAttribute('data-fav'));
      a.textContent = added ? '✓ Nos favoritos' : 'Adicionar aos favoritos';
      toast(added ? 'Adicionado aos favoritos' : 'Removido dos favoritos');
      invalidate('#/favoritos'); invalidate('#/inicio');
    }
  });

  // ====================================================================
  // PIN: janela com teclado numérico
  // ====================================================================
  var M = null; // janela aberta: { onKey, resolve }
  function openModal(html, onKey, onClick) {
    var m = $('#modal');
    m.innerHTML = '<div class="modal-box">' + html + '</div>';
    m.hidden = false;
    M = { onKey: onKey, prev: document.activeElement };
    m.onclick = onClick;
    focusEl($('.f', m), true);
  }
  function closeModal() {
    var m = $('#modal');
    m.hidden = true; m.innerHTML = ''; m.onclick = null;
    var prev = M && M.prev;
    M = null;
    if (prev && document.body.contains(prev) && !P.open) focusEl(prev, true);
  }
  function modalKey(k) {
    if (M && M.onKey && M.onKey(k)) return;
    if (k === 'up' || k === 'down' || k === 'left' || k === 'right') move(k);
    else if (k === 'ok') { var a = document.activeElement; if (a && a.classList.contains('f')) a.click(); }
  }
  /** Pede 4 dígitos. Resolve com o texto digitado, ou null se a pessoa voltar. */
  function pinPad(heading, note) {
    return new Promise(function (resolve) {
      var digits = '';
      var pad = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) { return '<button class="key f" data-key="k' + n + '" data-d="' + n + '">' + n + '</button>'; }).join('') +
        '<button class="key small f" data-key="kdel" data-d="del">Apagar</button><button class="key f" data-key="k0" data-d="0">0</button><button class="key small f" data-key="kno" data-d="no">Voltar</button>';
      openModal('<h2>' + esc(heading) + '</h2><p class="pin-note" id="pin-note">' + esc(note || 'Use as setas e OK, ou os números do controle.') + '</p>' +
        '<div class="pin-dots" id="pin-dots"><i></i><i></i><i></i><i></i></div><div class="keypad">' + pad + '</div>', function (k) {
        if (k.charAt(0) === 'n' && k.length === 2) { press(k.charAt(1)); return true; }
        if (k === 'back') { finish(null); return true; }
        return false;
      }, function (e) { var b = e.target.closest('[data-d]'); if (b) press(b.getAttribute('data-d')); });
      function paint() { $$('#pin-dots i').forEach(function (d, i) { d.className = i < digits.length ? 'on' : ''; }); }
      function press(d) {
        if (d === 'no') return finish(null);
        if (d === 'del') { digits = digits.slice(0, -1); paint(); return; }
        if (digits.length < 4) digits += d;
        paint();
        if (digits.length === 4) setTimeout(function () { finish(digits); }, 150);
      }
      function finish(val) { closeModal(); resolve(val); }
    });
  }
  /** Confere o PIN da casa. Três tentativas por janela. */
  function askPin(heading) {
    if (!hasPin()) return Promise.resolve(true);
    var tries = 0;
    var attempt = function (note) {
      return pinPad(heading || 'Digite o PIN da casa', note).then(function (v) {
        if (v === null) return false;
        if (pinHash(v) === store.get('ftv.pin', '')) { unlockedUntil = Date.now() + 5 * 60000; return true; }
        tries++;
        if (tries >= 3) { toast('PIN errado'); return false; }
        return attempt('PIN errado. Tente de novo.');
      });
    };
    return attempt();
  }
  /** Cria ou troca o PIN (pede o atual antes, se houver). */
  function createPin(heading) {
    var start = hasPin() ? askPin('Digite o PIN atual') : Promise.resolve(true);
    return start.then(function (ok) {
      if (!ok) return false;
      return pinPad(heading || 'Escolha um PIN de 4 números', 'Não use datas fáceis, como o ano de nascimento.').then(function (a) {
        if (a === null) return false;
        return pinPad('Digite o mesmo PIN de novo').then(function (b) {
          if (b === null) return false;
          if (a !== b) { toast('Os PINs não batem. Tente de novo.'); return false; }
          store.set('ftv.pin', pinHash(a));
          unlockedUntil = Date.now() + 5 * 60000;
          toast('PIN salvo');
          return true;
        });
      });
    });
  }
  var unlockedUntil = 0;
  function gate() { return hasPin() && Date.now() > unlockedUntil ? askPin('Digite o PIN para continuar') : Promise.resolve(true); }

  // ====================================================================
  // player
  // ====================================================================
  var P = { open: false, menuOpen: false, kind: null, item: null, hls: null, cues: [], cueIdx: 0, liveList: null, liveIndex: 0, streamIndex: 0, streams: [], useLow: false };
  var video = $('#video'), yt = $('#yt'), playerEl = $('#player');
  var osdTimer, saveTimer, seekStreak = 0, seekStreakTimer;

  function showOsd(stay) {
    playerEl.classList.add('osd-on');
    clearTimeout(osdTimer);
    if (!stay && !(P.kind !== 'live' && video.paused)) osdTimer = setTimeout(function () { playerEl.classList.remove('osd-on'); }, 4500);
  }
  function setMsg(h, text) {
    var m = $('#pmsg');
    if (!h) { m.hidden = true; return; }
    m.innerHTML = '<strong>' + esc(h) + '</strong><span>' + esc(text || '') + '</span>';
    m.hidden = false;
  }
  function destroyHls() { if (P.hls) { try { P.hls.destroy(); } catch (e) { /* ok */ } P.hls = null; } }
  function stopYt() { yt.hidden = true; if (yt.getAttribute('src')) yt.setAttribute('src', 'about:blank'); }

  function attach(url, isLive, onFatal) {
    destroyHls(); stopYt();
    video.hidden = false;
    video.removeAttribute('src'); video.load();
    var m3u8 = /\.m3u8(\?|$)/i.test(url) || isLive;
    if (m3u8 && window.Hls && window.Hls.isSupported()) {
      var hls = new window.Hls({ maxBufferLength: 20, backBufferLength: 30, enableWorker: true });
      P.hls = hls;
      hls.on(window.Hls.Events.ERROR, function (ev, data) {
        if (!data.fatal) return;
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
        onFatal();
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    } else video.src = url;
    var pr = video.play();
    if (pr && pr.catch) pr.catch(function () { setMsg('Pronto para tocar', 'Aperte OK para começar.'); });
  }
  function attachYoutube(url) {
    destroyHls();
    video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true;
    yt.src = url + (url.indexOf('?') === -1 ? '?' : '&') + 'autoplay=1&rel=0&modestbranding=1&playsinline=1';
    yt.hidden = false;
    yt.blur();
  }

  /** Tela cheia do app inteiro (o navegador só deixa logo depois de um clique ou tecla). */
  function enterFullscreen() {
    if (prefs.fullscreen === false) return;
    var d = document, el = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) return;
    var fn = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!fn) return;
    try { var r = fn.call(el); if (r && r.catch) r.catch(function () { /* recusado: segue na janela */ }); } catch (e) { /* sem suporte */ }
  }
  function openPlayer(kind, id, fromStart) {
    enterFullscreen();
    if (P.open) stopPlayback(true);
    P.open = true; P.kind = kind; P.cues = []; P.cueIdx = 0; P.menuOpen = false; P.useLow = prefs.vodQuality === 'low';
    playerEl.hidden = false;
    playerEl.classList.toggle('is-live', kind === 'live');
    $('#pmenu').hidden = true;
    $('#subtitle').textContent = '';
    $('#subtitle').style.setProperty('--sub-scale', prefs.subScale);
    $('#osd-next').textContent = '';
    setMsg(null);
    video.onerror = null;
    if (kind === 'live') return playLive(id);

    var resolve = kind === 'remote' ? loadRemote(id) : Promise.resolve(kind === 'ep' ? (idx.ep[id] && idx.ep[id].ep) : idx.movie[id]);
    resolve.then(function (item) {
      if (!P.open) return;
      if (!item || !item.video) { setMsg('Vídeo indisponível', 'Volte e escolha outro título.'); return; }
      var ctx = idx.ep[id];
      if ((kind === 'movie' && !titleOk(item)) || (ctx && !titleOk(ctx.series))) { setMsg('Não liberado para este perfil', 'Volte e escolha outro título.'); return; }
      P.item = item;
      addHistory(kind, item.id);
      $('#osd-logo').hidden = true;
      $('#osd-title').textContent = ctx ? title(ctx.series) : title(item);
      $('#osd-sub').textContent = ctx ? epLabel(item, ctx.index) + '   ' + item.title : (item.year || '');
      $('#osd-hint').innerHTML = '<kbd>OK</kbd>pausar<kbd>← →</kbd>voltar/avançar<kbd>↑</kbd>legenda, qualidade<kbd>Voltar</kbd>sair';
      video.onerror = function () { if (!P.hls) setMsg('Não deu para carregar o vídeo', 'O servidor não respondeu. Tente a qualidade econômica (↑) ou volte mais tarde.'); };
      startVod(item, fromStart ? 0 : null);
      loadSubs(item);
      showOsd();
      clearInterval(saveTimer);
      saveTimer = setInterval(saveProgress, 5000);
    }).catch(function () { setMsg('Não deu para abrir', 'O Internet Archive não respondeu.'); });
  }
  function startVod(item, at) {
    var url = P.useLow && item.videoLow ? item.videoLow : item.video;
    attach(url, false, function () { setMsg('Não deu para carregar o vídeo', 'Tente de novo mais tarde.'); });
    var p = D.progress[item.id];
    var t = at != null ? at : (inProgress(item.id) ? p.t - 3 : 0);
    if (t > 0) video.addEventListener('loadedmetadata', function once() { video.removeEventListener('loadedmetadata', once); video.currentTime = t; });
  }
  function loadSubs(item) {
    P.cues = [];
    if (!isPt(item)) return;
    fetch(item.sub.url || ('catalog/' + item.sub.pt)).then(function (r) { if (!r.ok) throw 0; return r.arrayBuffer(); })
      .then(function (buf) { if (P.item === item) { P.cues = parseSubs(decodeBytes(buf)); P.cueIdx = 0; } })
      .catch(function () { toast('A legenda não carregou'); });
  }
  function tickSubs() {
    var box = $('#subtitle');
    if (!P.open || !prefs.subs || !P.cues.length || P.kind === 'live') { if (box.textContent) box.textContent = ''; return; }
    var off = (P.item && prefs.subDelay[P.item.id]) || 0, t = video.currentTime - off, cues = P.cues, i = P.cueIdx;
    if (i >= cues.length || cues[i].start > t) i = 0;
    while (i < cues.length && cues[i].end < t) i++;
    P.cueIdx = i;
    var text = (i < cues.length && cues[i].start <= t && t <= cues[i].end) ? cues[i].text : '';
    if (box.textContent !== text) box.textContent = text;
  }
  function saveProgress() {
    if (!P.open || P.kind === 'live' || !P.item || !D || !video.duration || isNaN(video.duration)) return;
    var item = P.item, t = video.currentTime, d = video.duration;
    if (t < 5) return;
    var ctx = idx.ep[item.id];
    if (t > d - 90) { delete D.progress[item.id]; D.watched[item.id] = 1; }
    else D.progress[item.id] = {
      t: t, d: d, at: Date.now(), kind: P.kind, poster: ctx ? art(ctx.series) : art(item),
      title: ctx ? title(ctx.series) + ', ' + epLabel(item, ctx.index) : title(item)
    };
    saveData();
  }

  // ---------- ao vivo ----------
  function playLive(id) {
    var list = P.liveList && P.liveList.length ? P.liveList : channels().map(function (c) { return c.id; });
    P.liveList = list;
    P.liveIndex = Math.max(0, list.indexOf(id));
    tuneChannel(id, 0);
  }
  function liveInfo(ch) {
    var nn = nowNext(ch.id);
    var sub = (P.liveIndex + 1) + ' de ' + P.liveList.length + (ch.quality ? '   ' + ch.quality : '');
    if (nn && nn.now) sub = 'Agora: ' + nn.now.t + ' (até ' + fmtHour(nn.now.e) + ')';
    $('#osd-sub').textContent = sub;
    $('#osd-next').textContent = nn && nn.next ? 'Depois, às ' + fmtHour(nn.next.s) + ': ' + nn.next.t : '';
  }
  function tuneChannel(id, streamIndex) {
    var ch = idx.live[id];
    if (!ch || !liveOk(ch)) { setMsg('Canal indisponível', 'Use ↑ ↓ para trocar de canal.'); return; }
    P.item = ch; P.streamIndex = streamIndex;
    var streams = ch.streams.filter(function (s) { return s.web || prefs.showAppOnly; });
    P.streams = streams;
    var logo = $('#osd-logo');
    if (ch.logo) { logo.src = ch.logo; logo.hidden = false; logo.onerror = function () { logo.hidden = true; }; } else logo.hidden = true;
    $('#osd-title').textContent = ch.name;
    liveInfo(ch);
    $('#osd-time').innerHTML = '<span class="badge live"><span class="dot"></span>Ao vivo</span>';
    $('#osd-hint').innerHTML = '<kbd>↑ ↓</kbd>trocar de canal<kbd>OK</kbd>informações<kbd>→</kbd>opções<kbd>Voltar</kbd>sair';
    showOsd();
    if (!streams.length) { setMsg('Este canal só abre no app instalado', 'Use ↑ ↓ para trocar de canal.'); return; }
    setMsg(null);
    addHistory('live', id);
    var s = streams[streamIndex];
    var tryNext = function () {
      if (P.item !== ch) return;
      if (streamIndex + 1 < streams.length) tuneChannel(id, streamIndex + 1);
      else setMsg('Este canal não respondeu agora', 'Pode estar fora do ar. Use ↑ ↓ para trocar de canal.');
    };
    if (s.type === 'youtube') { attachYoutube(s.url); return; }
    video.onerror = function () { if (!P.hls) tryNext(); };
    attach(s.url, true, tryNext);
  }
  function zap(delta) {
    if (!P.liveList || !P.liveList.length) return;
    P.liveIndex = (P.liveIndex + delta + P.liveList.length) % P.liveList.length;
    var id = P.liveList[P.liveIndex];
    history.replaceState(null, '', '#/play/live/' + encodeURIComponent(id));
    tuneChannel(id, 0);
  }

  function seek(dir) {
    if (!video.duration || isNaN(video.duration)) return;
    seekStreak++;
    clearTimeout(seekStreakTimer);
    seekStreakTimer = setTimeout(function () { seekStreak = 0; }, 700);
    var step = seekStreak > 12 ? 60 : seekStreak > 6 ? 30 : 10;
    video.currentTime = Math.max(0, Math.min(video.duration - 1, video.currentTime + dir * step));
    updateOsdTime(); showOsd();
  }
  function updateOsdTime() {
    if (P.kind === 'live' || !video.duration || isNaN(video.duration)) return;
    $('#osd-time').textContent = fmtClock(video.currentTime) + ' / ' + fmtClock(video.duration);
    $('#osd-fill').style.width = (video.currentTime / video.duration * 100).toFixed(2) + '%';
  }
  video.addEventListener('timeupdate', updateOsdTime);
  video.addEventListener('pause', function () { if (P.open) { showOsd(true); saveProgress(); } });
  video.addEventListener('play', function () { setMsg(null); showOsd(); });
  video.addEventListener('ended', function () {
    if (P.kind === 'live') return;
    saveProgress();
    var ctx = P.item && idx.ep[P.item.id];
    if (ctx && ctx.index + 1 < ctx.series.episodes.length) {
      var nx = ctx.series.episodes[ctx.index + 1];
      toast('Próximo episódio: ' + epLabel(nx, ctx.index + 1));
      location.replace('#/play/ep/' + encodeURIComponent(nx.id) + '/inicio');
    } else goBack();
  });

  function playerKey(k) {
    if (k === 'back') { goBack(); return; }
    if (P.kind === 'live') {
      if (k === 'up' || k === 'chup') zap(-1);
      else if (k === 'down' || k === 'chdown') zap(1);
      else if (k === 'right') openMenu();
      else { if (P.item) liveInfo(P.item); showOsd(); }
      return;
    }
    if (k === 'ok' || k === 'playpause') { if (video.paused) { var pr = video.play(); if (pr && pr.catch) pr.catch(function () {}); } else video.pause(); showOsd(); }
    else if (k === 'play') video.play();
    else if (k === 'pause') video.pause();
    else if (k === 'left' || k === 'rw') seek(-1);
    else if (k === 'right' || k === 'ff') seek(1);
    else if (k === 'up' || k === 'down') openMenu();
  }

  // ---------- menu do player ----------
  function openMenu() {
    if (!P.item) return;
    P.menuOpen = true;
    $('#pmenu').hidden = false;
    renderMenuP(P.kind === 'live' ? 'pm-quality' : 'pm-subs');
    showOsd(true);
  }
  function closeMenu() { P.menuOpen = false; $('#pmenu').hidden = true; showOsd(); }
  function qualityLabel() {
    if (P.hls && P.hls.levels && P.hls.levels.length > 1) {
      var l = P.hls.manualLevel;
      return l === -1 || l == null ? 'Automática' : (P.hls.levels[l].height ? P.hls.levels[l].height + 'p' : 'Nível ' + (l + 1));
    }
    if (P.kind !== 'live' && P.item && P.item.videoLow) return P.useLow ? 'Econômica' : 'Alta';
    return null;
  }
  function renderMenuP(focusKey) {
    var live = P.kind === 'live', html = '<h3>Opções</h3>';
    if (!live) {
      var has = P.cues.length > 0, off = prefs.subDelay[P.item.id] || 0;
      var sizes = { 0.8: 'Pequena', 1: 'Média', 1.3: 'Grande', 1.6: 'Enorme' };
      html += '<button class="pm-item f" data-key="pm-subs" data-pm="subs">Legenda <b>' + (has ? (prefs.subs ? 'Ligada' : 'Desligada') : 'Sem legenda PT') + '</b></button>';
      if (has) html += '<button class="pm-item f" data-key="pm-earlier" data-pm="earlier">Legenda mais cedo <b>−0,5 s</b></button>' +
        '<button class="pm-item f" data-key="pm-later" data-pm="later">Legenda mais tarde <b>+0,5 s</b></button>' +
        '<button class="pm-item f" data-key="pm-reset" data-pm="reset">Sincronia atual <b>' + fmtOffset(off) + '</b></button>' +
        '<button class="pm-item f" data-key="pm-size" data-pm="size">Tamanho da letra <b>' + (sizes[prefs.subScale] || 'Média') + '</b></button>';
    }
    var q = qualityLabel();
    if (q) html += '<button class="pm-item f" data-key="pm-quality" data-pm="quality">Qualidade <b>' + q + '</b></button>';
    if (live) {
      var fk = 'live:' + P.item.id;
      html += '<button class="pm-item f" data-key="pm-fav" data-pm="fav">' + (isFav(fk) ? 'Tirar dos favoritos' : 'Favoritar este canal') + '</button>';
    } else html += '<button class="pm-item f" data-key="pm-start" data-pm="start">Voltar ao começo</button>';
    html += '<button class="pm-item f" data-key="pm-close" data-pm="close">Fechar opções</button>' +
      '<p class="pm-note">' + (!live && P.cues.length ? 'Se a legenda aparece antes da fala, escolha "mais tarde". O ajuste fica salvo para este título.' : '') + '</p>';
    $('#pmenu').innerHTML = html;
    focusEl($('[data-key="' + focusKey + '"]', $('#pmenu')) || $('.pm-item', $('#pmenu')), true);
  }
  $('#pmenu').addEventListener('click', function (e) {
    var b = e.target.closest('[data-pm]');
    if (!b) return;
    var a = b.getAttribute('data-pm'), id = P.item.id;
    if (a === 'subs') { if (P.cues.length) { prefs.subs = !prefs.subs; savePrefs(); } }
    else if (a === 'earlier' || a === 'later') { prefs.subDelay[id] = Math.round(((prefs.subDelay[id] || 0) + (a === 'later' ? 0.5 : -0.5)) * 10) / 10; savePrefs(); P.cueIdx = 0; }
    else if (a === 'reset') { delete prefs.subDelay[id]; savePrefs(); P.cueIdx = 0; }
    else if (a === 'size') {
      var order = [0.8, 1, 1.3, 1.6];
      prefs.subScale = order[(order.indexOf(prefs.subScale) + 1) % order.length] || 1;
      $('#subtitle').style.setProperty('--sub-scale', prefs.subScale); savePrefs();
    } else if (a === 'quality') {
      if (P.hls && P.hls.levels && P.hls.levels.length > 1) {
        var n = P.hls.levels.length, curL = P.hls.manualLevel == null ? -1 : P.hls.manualLevel;
        P.hls.currentLevel = curL + 1 >= n ? -1 : curL + 1; // automática → nível 1 → … → automática
      } else if (P.item.videoLow) {
        var t = video.currentTime;
        P.useLow = !P.useLow;
        startVod(P.item, t);
      }
    } else if (a === 'fav') { toast(toggleFav('live:' + id) ? 'Canal nos favoritos' : 'Canal fora dos favoritos'); invalidate('#/favoritos'); invalidate('#/inicio'); }
    else if (a === 'start') { video.currentTime = 0; closeMenu(); return; }
    else if (a === 'close') { closeMenu(); return; }
    renderMenuP(b.getAttribute('data-key'));
  });

  playerEl.addEventListener('click', function (e) {
    if (P.menuOpen || e.target.closest('#pmenu')) return;
    if (P.kind === 'live') { showOsd(); return; }
    if (video.paused) video.play(); else video.pause();
  });
  playerEl.addEventListener('mousemove', function () { if (P.open) showOsd(); });

  function stopPlayback(keepOpen) {
    saveProgress();
    clearInterval(saveTimer);
    destroyHls(); stopYt();
    video.onerror = null;
    video.pause(); video.removeAttribute('src'); video.load(); video.hidden = false;
    P.cues = [];
    if (!keepOpen) {
      P.open = false; P.menuOpen = false; P.item = null;
      playerEl.hidden = true;
      playerEl.classList.remove('osd-on');
    }
  }
  setInterval(tickSubs, 100);
  window.addEventListener('pagehide', saveProgress);
  document.addEventListener('visibilitychange', function () { if (document.hidden) saveProgress(); });

  // ====================================================================
  // rotas
  // ====================================================================
  var routing = 0;
  function route() {
    var ticket = ++routing;
    var hash = location.hash || '#/inicio';
    var parts = hash.slice(2).split('/');
    var name = parts[0], arg = parts[1] ? decodeURIComponent(parts[1]) : '';
    if (!$('#modal').hidden) closeModal();

    if (!C) return;
    var free = name === 'perfis' || name === 'perfil';
    if (!me && !free) { location.replace('#/perfis'); return; }

    if (name === 'play') { openPlayer(arg, decodeURIComponent(parts[2] || ''), parts[3] === 'inicio'); return; }
    if (P.open) stopPlayback(false);

    document.body.classList.toggle('no-menu', free);
    markMenu(name);

    var show = function (build) { if (ticket === routing) mount(hash, build); };
    var guarded = function (build) {
      gate().then(function (ok) { if (ticket !== routing) return; if (ok) show(build); else goBackSafe(); });
    };
    switch (name) {
      case 'perfis': show(viewProfiles); break;
      case 'perfil':
        if (!profiles.length && arg === 'novo') show(function (v) { viewProfileForm(v, arg); });
        else guarded(function (v) { viewProfileForm(v, arg); });
        break;
      case 'config': if (me.kids) { location.replace('#/inicio'); return; } guarded(viewConfig); break;
      case 'fontes': if (me.kids) { location.replace('#/inicio'); return; } guarded(viewFontes); break;
      case 'aovivo': show(function (v) { viewLive(v, arg); }); break;
      case 'guia': show(viewGuide); break;
      case 'filmes': show(function (v) { viewMovies(v, arg); }); break;
      case 'series': show(viewSeries); break;
      case 'favoritos': show(viewFavs); break;
      case 'historico': show(viewHistory); break;
      case 'buscar': show(viewSearch); break;
      case 'filme': show(function (v) { viewMovie(v, arg, false); }); break;
      case 'serie': show(function (v) { viewSerie(v, arg); }); break;
      case 'remoto': if (me.kids) { location.replace('#/inicio'); return; } show(function (v) { viewRemote(v, arg); }); break;
      default:
        if (hash !== '#/inicio') { location.replace('#/inicio'); return; }
        show(viewHome);
    }
  }
  function goBackSafe() { if (history.length > 1) history.back(); else location.replace('#/inicio'); }
  window.addEventListener('hashchange', route);

  function registerSw() {
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () { /* opcional */ });
  }
  function boot() {
    registerSw();
    Promise.all([loadCatalog(), loadEpg()]).then(function () {
      var cur = profileById(store.get('ftv.current', null));
      if (cur && !cur.locked) useProfile(cur);
      else if (!location.hash.match(/^#\/perfi/)) location.replace('#/perfis');
      route();
    }).catch(function () {
      document.body.classList.add('no-menu');
      $('#view').innerHTML = emptyState('O catálogo ainda não foi gerado',
        'O robô monta a lista de canais, filmes e séries uma vez por dia no GitHub. Para gerar agora: no repositório, abra a aba <b>Actions</b>, escolha <b>Atualizar catálogo</b> e clique em <b>Run workflow</b>. Leva uns 15 minutos.',
        { label: 'Tentar de novo', action: 'reload' });
      focusEl($('#view .f'), true);
    });
  }
  boot();
})();
