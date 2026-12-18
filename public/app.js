/* FamiliaTV — player de TV ao vivo da casa, para TV box (controle remoto), PC e celular.
 * O catálogo vem do servidor (só canais aprovados pelo administrador); o vídeo vai direto da origem para o aparelho.
 * JavaScript propositalmente conservador (sem ?., ??, =>, let/const) para funcionar em TV boxes com navegador antigo.
 * Mapa do arquivo: utilidades · servidor · dados · cartões · menu · telas · navegação · PIN · player · rotas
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
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtHour(unix) { var d = new Date(unix * 1000); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function fmtAgo(ms) {
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 2) return 'agora há pouco';
    if (m < 60) return 'há ' + m + ' min';
    var h = Math.round(m / 60);
    if (h < 24) return 'há ' + plural(h, 'hora', 'horas');
    return 'há ' + plural(Math.round(h / 24), 'dia', 'dias');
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
  // servidor: código da casa e catálogo
  // ====================================================================
  function deviceToken() { return store.get('ftv.device', null); }
  /** Lê a API com o token do aparelho. 401 = código da casa ausente ou trocado. */
  function api(path) {
    var token = deviceToken();
    if (!token) return Promise.reject({ auth: true });
    return fetch(path, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' }).then(function (r) {
      if (r.status === 401) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          store.del('ftv.device');
          throw { auth: true, message: d.error };
        });
      }
      if (!r.ok) throw { status: r.status };
      return r.json();
    });
  }
  function sendCode(code) {
    return fetch('api/device', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; }); });
  }

  // ====================================================================
  // dados: catálogo, guia, perfis
  // ====================================================================
  var C = null;
  var EPG = {};
  var idx = { live: {}, cat: {} };

  var prefs = Object.assign({ fullscreen: true }, store.get('ftv.prefs', {}));
  function savePrefs() { store.set('ftv.prefs', prefs); }

  var profiles = store.get('ftv.profiles', []);
  var me = null;     // perfil em uso
  var D = null;      // dados do perfil: favs, history, last
  var blocked = {};  // 'cat:12' → true
  var COLORS = ['#4C8DFF', '#4CC38A', '#FF7A59', '#B07CFF', '#33C3D6', '#F2618E'];

  function saveProfiles() { store.set('ftv.profiles', profiles); }
  function profileById(id) { return profiles.filter(function (p) { return p.id === id; })[0] || null; }
  function useProfile(p) {
    me = p;
    store.set('ftv.current', p.id);
    D = Object.assign({ favs: [], history: [], last: null }, store.get('ftv.p.' + p.id, {}));
    blocked = {};
    (p.blocked || []).forEach(function (b) { blocked[b] = true; });
    document.body.classList.toggle('is-kids', !!p.kids);
    renderMenu();
    clearViews();
  }
  function saveData() { if (me) store.set('ftv.p.' + me.id, D); }
  function hasPin() { return !!store.get('ftv.pin', null); }

  // o que o perfil pode ver
  function liveOk(ch) {
    if (ch.adult && !(me && me.adult)) return false;
    var cat = idx.cat[ch.cat];
    if (me && me.kids && !(cat && cat.kids)) return false;
    return !blocked['cat:' + ch.cat];
  }
  function channels() { return C.channels.filter(liveOk); }
  function catName(id) { var c = idx.cat[id]; return c ? c.name : 'Sem categoria'; }

  var regionNames = null, langNames = null;
  try { regionNames = new Intl.DisplayNames(['pt-BR'], { type: 'region' }); langNames = new Intl.DisplayNames(['pt-BR'], { type: 'language' }); } catch (e) { /* navegador antigo */ }
  function countryName(code) {
    if (/^[A-Za-z]{2}$/.test(code) && regionNames) { try { return regionNames.of(code.toUpperCase()); } catch (e) { /* segue */ } }
    return code;
  }
  function langName(code) {
    if (/^[A-Za-z]{2,3}$/.test(code) && langNames) { try { var n = langNames.of(code.toLowerCase()); if (n && n !== code) return n.charAt(0).toUpperCase() + n.slice(1); } catch (e) { /* segue */ } }
    return code;
  }

  function loadCatalog() {
    return api('api/catalog').then(function (data) {
      C = data;
      C.channels = C.channels || []; C.categories = C.categories || []; C.countries = C.countries || []; C.languages = C.languages || [];
      idx = { live: {}, cat: {} };
      C.channels.forEach(function (c) { idx.live[c.id] = c; });
      C.categories.forEach(function (c) { idx.cat[c.id] = c; });
    });
  }
  function loadEpg() {
    if (!C || !C.epg) { EPG = {}; return Promise.resolve(); }
    return api('api/epg').then(function (d) { EPG = d.programs || {}; }).catch(function (e) { if (e && e.auth) throw e; EPG = {}; });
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

  // histórico e favoritos
  function addHistory(id) {
    D.history = D.history.filter(function (h) { return h.id !== id; });
    D.history.unshift({ id: id, at: Date.now() });
    D.history = D.history.slice(0, 60);
    D.last = id;
    saveData();
  }
  function isFav(id) { return D.favs.indexOf(id) !== -1; }
  function toggleFav(id) {
    var i = D.favs.indexOf(id);
    if (i === -1) D.favs.unshift(id); else D.favs.splice(i, 1);
    saveData();
    return i === -1;
  }
  /** Perfis antigos guardavam 'live:<id>' e 'kind'. Converte uma vez. */
  function migrateData() {
    D.favs = D.favs.filter(function (k) { return typeof k === 'number' || /^\d+$/.test(k); }).map(Number);
    D.history = D.history.filter(function (h) { return h && !h.kind && typeof h.id === 'number'; });
  }

  // ====================================================================
  // cartões
  // ====================================================================
  function frameImg(src, alt) {
    if (!src) return '<div class="noimg">' + esc(alt) + '</div>';
    return '<img src="' + esc(src) + '" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="' + esc(alt) + '">';
  }
  document.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t.tagName === 'IMG' && t.hasAttribute('data-drop')) { t.parentNode.removeChild(t); return; }
    if (t && t.tagName === 'IMG' && t.hasAttribute('data-fallback')) {
      var d = document.createElement('div');
      d.className = 'noimg';
      d.textContent = t.getAttribute('data-fallback');
      t.parentNode.replaceChild(d, t);
    }
  }, true);

  function channelCard(ch, ctx, sub) {
    var nn = nowNext(ch.id);
    var line = sub || (nn && nn.now ? 'Agora: ' + nn.now.t : catName(ch.cat));
    var playing = P.open && P.item && P.item.id === ch.id;
    var last = !playing && D && D.last === ch.id;
    return '<div class="card channel f' + (playing ? ' is-playing' : '') + '" tabindex="0" data-key="live:' + ch.id + '" data-live="' + ch.id + '" data-ctx="' + esc(ctx || '') + '">' +
      '<div class="frame">' + frameImg(ch.logo, ch.name) +
      (playing ? '<span class="corner live-tag"><span class="dot"></span>Tocando</span>' : last ? '<span class="corner">Último</span>' : '') +
      (ch.health && HEALTH_SHORT[ch.health] ? '<span class="corner warn" title="' + esc(HEALTH_WARN[ch.health]) + '">⚠ ' + esc(HEALTH_SHORT[ch.health]) + '</span>' : '') +
      (isFav(ch.id) ? '<span class="fav-mark" title="Favorito">★</span>' : '') + '</div>' +
      '<div class="label">' + esc(ch.name) + '</div><div class="sublabel">' + esc(line) + '</div></div>';
  }
  function catCard(cat, n) {
    return '<div class="card cat f" tabindex="0" data-key="cat:' + cat.id + '" data-go="#/aovivo/' + encodeURIComponent('cat:' + cat.id) + '">' +
      '<div class="frame"><span class="cat-name">' + esc(cat.name) + '</span><span class="cat-n">' + plural(n, 'canal', 'canais') + '</span></div></div>';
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
    favoritos: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    historico: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    buscar: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    config: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
    perfis: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'
  };
  // [rota, nome curto, nome completo]
  var MENU = [
    ['inicio', 'Início', 'Início'], ['aovivo', 'Ao vivo', 'Canais ao vivo'], ['guia', 'Guia', 'Guia de programação'],
    ['favoritos', 'Favoritos', 'Favoritos'], ['historico', 'Histórico', 'Histórico'], ['buscar', 'Busca', 'Busca'],
    ['config', 'Ajustes', 'Configurações'], ['perfis', 'Perfis', 'Trocar perfil']
  ];
  function icon(name) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICON[name] + '</svg>';
  }
  function renderMenu() {
    if (!me) return;
    $('#tabs').innerHTML = MENU.filter(function (m) {
      if (m[0] === 'config' && me.kids) return false;
      if (m[0] === 'guia' && !(C && C.epg)) return false; // sem guia cadastrado, a aba some
      return true;
    }).map(function (m) {
      return '<a class="mi f" tabindex="0" data-key="m:' + m[0] + '" data-go="#/' + m[0] + '" title="' + m[2] + '">' + icon(m[0]) + '<span class="lbl">' + m[1] + '</span><span class="full">' + m[2] + '</span></a>';
    }).join('');
    $('#menu-avatar').outerHTML = '<div class="avatar sm" id="menu-avatar" style="background:' + esc(me.color) + '">' + esc(me.name.charAt(0).toUpperCase()) + '</div>';
    $('#menu-pname').textContent = me.name + (me.kids ? ' (infantil)' : '');
  }
  function markMenu(name) {
    var cur = name === 'perfil' ? 'config' : name;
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
    Object.keys(views).forEach(function (h) { views[h].el.parentNode.removeChild(views[h].el); });
    views = {}; viewOrder = []; current = null;
  }
  function invalidate(prefix) {
    Object.keys(views).forEach(function (h) {
      if (h.indexOf(prefix) === 0 && views[h] !== current) {
        views[h].el.parentNode.removeChild(views[h].el); delete views[h];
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
        if (views[old] && views[old] !== v) { views[old].el.parentNode.removeChild(views[old].el); delete views[old]; }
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

  // ---------- Código da casa ----------
  function viewCode(v, message) {
    var digits = '';
    function draw(note, bad) {
      var dots = '';
      for (var i = 0; i < 8; i++) dots += '<i class="' + (i < digits.length ? 'on' : '') + (i >= 6 ? ' opt' : '') + '"></i>';
      var pad = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) { return '<button class="key f" data-key="c' + n + '" data-d="' + n + '">' + n + '</button>'; }).join('') +
        '<button class="key small f" data-key="cdel" data-d="del">Apagar</button><button class="key f" data-key="c0" data-d="0">0</button>' +
        '<button class="key small primary f" data-key="cok" data-d="ok">Entrar</button>';
      v.el.innerHTML = '<div class="who code-screen"><div class="brand-big">FamiliaTV</div><h1 class="who-title">Código da casa</h1>' +
        '<p class="who-hint' + (bad ? ' bad' : '') + '">' + esc(note || 'Digite o código que o administrador da casa criou (6 a 8 números). É só uma vez neste aparelho.') + '</p>' +
        '<div class="pin-dots code-dots">' + dots + '</div><div class="keypad">' + pad + '</div></div>';
    }
    function press(d) {
      if (d === 'del') { digits = digits.slice(0, -1); draw(); refocus(v, 'cdel'); return; }
      if (d === 'ok') { submit(); return; }
      if (digits.length < 8) digits += d;
      draw(); refocus(v, 'c' + d);
    }
    function submit() {
      if (digits.length < 6) { draw('O código tem de 6 a 8 números.', true); refocus(v, 'cok'); return; }
      draw('Conferindo…');
      sendCode(digits).then(function (r) {
        if (r.ok && r.data.token) {
          store.set('ftv.device', r.data.token);
          toast('Aparelho liberado');
          start();
          return;
        }
        digits = '';
        draw(r.data.error || 'Não deu certo. Tente de novo.', true);
        refocus(v, 'c1');
      }).catch(function () { draw('Sem conexão com o servidor. Confira a internet e tente de novo.', true); refocus(v, 'cok'); });
    }
    draw(message, !!message);
    v.keys = function (k) {
      if (k.charAt(0) === 'n' && k.length === 2) { press(k.charAt(1)); return true; }
      return false;
    };
    v.el.addEventListener('click', function (e) { var b = e.target.closest('[data-d]'); if (b) press(b.getAttribute('data-d')); });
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
        migrateData();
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
        '<small>O perfil infantil mostra só as categorias que o administrador marcou como infantis. Para sair dele é preciso o PIN.' +
        (form.kids ? '' : ' Conteúdo adulto mostra os canais marcados como adultos e obriga o PIN para entrar no perfil.') + '</small></div>' +
        '<div class="field"><span>Esconder deste perfil</span>' + blockChips() + '</div>' +
        '<div class="btn-row" data-memory><button class="btn primary f" data-key="pf:save" data-act="save">Salvar perfil</button>' +
        (p && profiles.length > 1 ? '<button class="btn danger f" data-key="pf:del" data-act="del">Excluir perfil</button>' : '') +
        '<button class="btn f" data-key="pf:cancel" data-action="back">Cancelar</button></div></div>';
      v.el.innerHTML = html;
      if (focusKey) refocus(v, focusKey);
    }
    function blockChips() {
      if (!C.categories.length) return '<small>Ainda não há categorias no catálogo.</small>';
      return '<div class="subfield"><small>Categorias de canal</small><div class="chips" data-memory>' + C.categories.map(function (c) {
        var k = 'cat:' + c.id;
        return '<button class="chip toggle f' + (form.blocked.indexOf(k) !== -1 ? ' on' : '') + '" data-key="pf:b:' + esc(k) + '" data-block="' + esc(k) + '">' + esc(c.name) + '</button>';
      }).join('') + '</div></div>';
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
      } else if (act === 'locked') {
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
          if (!me || me.id === data.id) { useProfile(data); migrateData(); location.hash = '#/inicio'; return; }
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
    v.el.innerHTML = '<section class="hero" id="hero"><img class="hero-art is-logo" alt="" hidden><div class="hero-body">' +
      '<h1 class="hero-title"></h1><div class="hero-meta"></div><p class="hero-desc"></p><div class="btn-row hero-actions" data-memory></div></div></section>' +
      '<div class="scroller v" id="home-rows"></div>';
    function rows() {
      var all = channels();
      var html = '';
      var favs = D.favs.map(function (id) { return idx.live[id]; }).filter(function (c) { return c && liveOk(c); });
      setLiveContext('fav', favs);
      if (favs.length) html += row('Canais favoritos', favs.slice(0, 24).map(function (c) { return channelCard(c, 'fav'); }).join('') +
        (favs.length > 24 ? moreCard('#/favoritos', favs.length) : ''));
      var recent = D.history.map(function (h) { var c = idx.live[h.id]; return c && liveOk(c) ? { c: c, at: h.at } : null; }).filter(Boolean);
      setLiveContext('hist', recent.map(function (r) { return r.c; }));
      if (recent.length) html += row('Últimos assistidos', recent.slice(0, 20).map(function (r) { return channelCard(r.c, 'hist', fmtAgo(r.at)); }).join(''));
      var counts = {};
      all.forEach(function (c) { counts[c.cat] = (counts[c.cat] || 0) + 1; });
      var cats = C.categories.filter(function (k) { return counts[k.id]; });
      if (cats.length) html += row('Categorias', cats.map(function (k) { return catCard(k, counts[k.id]); }).join(''));
      setLiveContext('home', all);
      if (all.length) html += row('Ao vivo agora', all.slice(0, 24).map(function (c) { return channelCard(c, 'home'); }).join('') +
        (all.length > 24 ? moreCard('#/aovivo', all.length) : ''));
      $('#home-rows', v.el).innerHTML = html || emptyState('Nada por aqui ainda', me.kids
        ? 'Ainda não há canais liberados para o perfil infantil. Peça ao administrador para marcar uma categoria como infantil.'
        : 'O administrador ainda não aprovou nenhum canal. Quando aprovar, eles aparecem aqui para todos os aparelhos da casa.');
      hero();
    }
    function hero() {
      var last = D.last && idx.live[D.last] && liveOk(idx.live[D.last]) ? idx.live[D.last] : null;
      var root = $('#hero', v.el), im = $('.hero-art', root), acts = $('.hero-actions', root);
      if (last) {
        $('.hero-title', root).textContent = last.name;
        var nn = nowNext(last.id);
        $('.hero-meta', root).innerHTML = '<span class="badge live"><span class="dot"></span>Ao vivo</span><span>' + esc(catName(last.cat)) + '</span>';
        $('.hero-desc', root).textContent = nn && nn.now ? 'Agora: ' + nn.now.t + (nn.next ? '. Depois: ' + nn.next.t + ', às ' + fmtHour(nn.next.s) : '') : 'Continue de onde parou.';
        if (last.logo) { im.src = last.logo; im.hidden = false; im.onerror = function () { im.hidden = true; }; } else im.hidden = true;
        acts.innerHTML = '<button class="btn primary f" data-key="h:cont" data-live="' + last.id + '" data-ctx="hist">▶ Continuar assistindo</button>' +
          '<button class="btn f" data-key="h:live" data-go="#/aovivo">Ao vivo</button><button class="btn f" data-key="h:search" data-go="#/buscar">Buscar canal</button>' +
          (C.epg ? '<button class="btn f" data-key="h:guide" data-go="#/guia">Guia</button>' : '');
      } else {
        $('.hero-title', root).textContent = 'Olá, ' + me.name;
        $('.hero-meta', root).innerHTML = '<span>' + plural(channels().length, 'canal disponível', 'canais disponíveis') + '</span>';
        $('.hero-desc', root).textContent = 'Escolha um canal abaixo ou procure pelo nome.';
        im.hidden = true;
        acts.innerHTML = '<button class="btn primary f" data-key="h:live" data-go="#/aovivo">Ver canais ao vivo</button><button class="btn f" data-key="h:search" data-go="#/buscar">Buscar canal</button>' +
          (C.epg ? '<button class="btn f" data-key="h:guide" data-go="#/guia">Guia</button>' : '');
      }
    }
    rows();
    v.refresh = rows;
  }

  // ---------- Canais ao vivo ----------
  function viewLive(v, arg) {
    var sel = { cat: 'todos', country: 'todos', lang: 'todos', fav: arg === 'fav' };
    if (arg && arg.indexOf('cat:') === 0) sel.cat = +arg.slice(4);
    var MAX = 400;
    v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Canais ao vivo</h1>' +
      '<input class="text-input f lv-q" id="lv-q" data-key="lv:q" type="search" autocomplete="off" spellcheck="false" placeholder="Procurar canal ou programa que está passando">' +
      '<div id="lv-chips"></div><div class="count" id="lv-count"></div></div>' +
      '<div class="scroller v"><div class="grid" data-memory id="lv-grid"></div></div>';
    function query() { var i = $('#lv-q', v.el); return i ? norm(i.value) : ''; }
    function matches(ch, q) {
      if (norm(ch.name).indexOf(q) !== -1) return true;
      var nn = nowNext(ch.id);
      return !!(nn && nn.now && norm(nn.now.t).indexOf(q) !== -1);
    }
    function base() {
      var q = query();
      return channels().filter(function (ch) {
        if (sel.fav && !isFav(ch.id)) return false;
        if (q.length >= 2 && !matches(ch, q)) return false;
        if (sel.country !== 'todos' && ch.country !== sel.country) return false;
        if (sel.lang !== 'todos' && ch.lang !== sel.lang) return false;
        return true;
      });
    }
    function chips() {
      var list = base();
      var cats = C.categories.filter(function (c) { return list.some(function (ch) { return ch.cat === c.id; }); });
      var html = '<div class="chips" data-memory>' +
        '<button class="chip toggle f' + (sel.fav ? ' on' : '') + '" data-key="lv:fav" data-act="fav">Só favoritos</button>' +
        (C.countries.length > 1 ? '<button class="chip on f" data-key="lv:country" data-act="country">País: ' + esc(sel.country === 'todos' ? 'todos' : countryName(sel.country)) + ' ▾</button>' : '') +
        (C.languages.length > 1 ? '<button class="chip on f" data-key="lv:lang" data-act="lang">Idioma: ' + esc(sel.lang === 'todos' ? 'todos' : langName(sel.lang)) + ' ▾</button>' : '') +
        '</div><div class="chips" data-memory>' + chip('cat', 'todos', 'Todas as categorias') + cats.map(function (c) { return chip('cat', c.id, c.name); }).join('') + '</div>';
      $('#lv-chips', v.el).innerHTML = html;
    }
    function chip(group, val, label) {
      return '<button class="chip f' + (sel[group] === val ? ' on' : '') + '" data-key="lv:' + group + ':' + esc(val) + '" data-sel="' + group + '" data-val="' + esc(val) + '">' + esc(label) + '</button>';
    }
    function grid() {
      var list = base().filter(function (ch) { return sel.cat === 'todos' || ch.cat === sel.cat; });
      setLiveContext('aovivo', list);
      var shown = list.slice(0, MAX);
      $('#lv-count', v.el).textContent = plural(list.length, 'canal', 'canais') + (list.length > MAX ? '. Mostrando os ' + MAX + ' primeiros: escolha uma categoria ou use a busca.' : '');
      $('#lv-grid', v.el).innerHTML = shown.length ? shown.map(function (c) { return channelCard(c, 'aovivo'); }).join('') :
        emptyState('Nenhum canal com esses filtros', sel.fav ? 'Você ainda não tem favoritos aqui. No canal, aperte → e escolha Favoritar.' : 'Escolha outra categoria ou limpe a busca.');
    }
    function pick(kind) {
      var key = kind === 'country' ? 'country' : 'lang', field = kind === 'country' ? 'countries' : 'languages';
      var name = kind === 'country' ? countryName : langName;
      var html = '<h2>' + (kind === 'country' ? 'Escolha o país' : 'Escolha o idioma') + '</h2><div class="country-list">' +
        '<button class="chip f' + (sel[key] === 'todos' ? ' on' : '') + '" data-key="cp:todos" data-cp="todos">Todos</button>' +
        C[field].map(function (c) { return '<button class="chip f' + (sel[key] === c.code ? ' on' : '') + '" data-key="cp:' + esc(c.code) + '" data-cp="' + esc(c.code) + '">' + esc(name(c.code)) + ' (' + c.n + ')</button>'; }).join('') +
        '</div><div class="btn-row"><button class="btn f" data-key="cp:close" data-cp="">Fechar</button></div>';
      openModal(html, function (k) { if (k === 'back') { closeModal(); return true; } return false; }, function (e) {
        var b = e.target.closest('[data-cp]');
        if (!b) return;
        var code = b.getAttribute('data-cp');
        closeModal();
        if (code) { sel[key] = code; sel.cat = 'todos'; chips(); grid(); refocus(v, 'lv:' + key); }
      });
      var cur = $('[data-key="cp:' + cssEsc(sel[key]) + '"]', $('#modal'));
      if (cur) focusEl(cur, true);
    }
    chips(); grid();
    v.refresh = grid;
    var qTimer;
    $('#lv-q', v.el).addEventListener('input', function () { clearTimeout(qTimer); qTimer = setTimeout(function () { chips(); grid(); }, 150); });
    v.el.addEventListener('click', function (e) {
      var a = e.target.closest('[data-act]');
      if (a) {
        var act = a.getAttribute('data-act');
        if (act === 'country' || act === 'lang') { pick(act); return; }
        if (act === 'fav') { sel.fav = !sel.fav; sel.cat = 'todos'; chips(); grid(); refocus(v, 'lv:fav'); return; }
      }
      var b = e.target.closest('[data-sel]');
      if (!b) return;
      var val = b.getAttribute('data-val');
      sel[b.getAttribute('data-sel')] = val === 'todos' ? 'todos' : +val;
      chips(); grid(); refocus(v, b.getAttribute('data-key'));
    });
  }

  // ---------- Guia de programação (grade do dia) ----------
  var GD_REM_PER_MIN = 0.2; // 30 min = 6rem
  function viewGuide(v) {
    var sel = { f: 'todos' };
    var now = Math.floor(Date.now() / 1000);
    var start = Math.floor((now - 1800) / 1800) * 1800, end = start + 12 * 3600;
    var x = function (t) { return (Math.max(t, start) - start) / 60 * GD_REM_PER_MIN; };
    function rows() {
      return channels().filter(function (ch) {
        var p = EPG[ch.id];
        if (!p || !p.length) return false;
        if (sel.f === 'fav') return isFav(ch.id);
        if (sel.f !== 'todos') return ch.cat === +sel.f;
        return true;
      });
    }
    function chip(val, label) { return '<button class="chip f' + (String(sel.f) === String(val) ? ' on' : '') + '" data-key="gd:c:' + val + '" data-gc="' + val + '">' + esc(label) + '</button>'; }
    function draw() {
      now = Math.floor(Date.now() / 1000);
      var list = rows(), width = x(end), times = '', t, firstNow = null;
      for (t = start; t < end; t += 1800) times += '<span class="gd-time" style="left:' + x(t) + 'rem">' + fmtHour(t) + '</span>';
      var withGuide = channels().filter(function (ch) { return EPG[ch.id] && EPG[ch.id].length; });
      var cats = C.categories.filter(function (k) { return withGuide.some(function (ch) { return ch.cat === k.id; }); });
      var body = list.map(function (ch) {
        var blocks = EPG[ch.id].map(function (p, i) {
          if (p.e <= start || p.s >= end) return '';
          var isNow = p.s <= now && p.e > now, past = p.e <= now;
          var key = 'gd:' + ch.id + ':' + i;
          if (isNow && !firstNow) firstNow = key;
          var w = Math.max(x(p.e) - x(p.s), 1.2);
          return '<button class="gd-prog f' + (isNow ? ' is-now' : past ? ' is-past' : '') + '" data-key="' + esc(key) + '" data-ch="' + ch.id + '" data-i="' + i + '" style="left:' + x(p.s) + 'rem;width:' + w + 'rem">' +
            '<b>' + esc(p.t) + '</b><small>' + fmtHour(p.s) + ' – ' + fmtHour(p.e) + '</small></button>';
        }).join('');
        return '<div class="gd-row"><div class="gd-name">' + (ch.logo ? '<img src="' + esc(ch.logo) + '" alt="" loading="lazy" referrerpolicy="no-referrer" data-drop="1">' : '') + '<span>' + esc(ch.name) + '</span></div>' +
          '<div class="gd-track" style="width:' + width + 'rem">' + blocks + '</div></div>';
      }).join('');
      v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Guia de programação</h1>' +
        '<div class="chips" data-memory>' + chip('todos', 'Todos') + chip('fav', 'Favoritos') + cats.map(function (k) { return chip(k.id, k.name); }).join('') + '</div>' +
        '<p class="count">' + plural(list.length, 'canal', 'canais') + ' com guia · das ' + fmtHour(start) + ' às ' + fmtHour(end) + '. OK num programa no ar abre o canal; nos outros, mostra os detalhes.</p></div>' +
        (list.length ? '<div class="gd-scroll" id="gd-scroll"><div class="gd-inner">' +
          '<div class="gd-head"><div class="gd-name"></div><div class="gd-times" style="width:' + width + 'rem">' + times + '</div></div>' + body +
          '<div class="gd-now" style="left:calc(var(--gd-names) + ' + x(now) + 'rem)"></div></div></div>'
          : emptyState('Nenhum canal com guia aqui', 'Escolha outra opção acima. O guia cobre os canais ligados a um guia de programação.'));
      v.lastKey = firstNow || v.lastKey;
      var sc = $('#gd-scroll', v.el);
      if (sc) {
        var remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        sc.scrollLeft = Math.max(0, (x(now) - 6) * remPx);
      }
    }
    function details(ch, p) {
      var html = '<h2>' + esc(p.t) + '</h2><p class="pin-note">' + esc(ch.name) + ' · ' + fmtHour(p.s) + ' às ' + fmtHour(p.e) + '</p>' +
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
      location.hash = '#/play/' + ch.id;
    }
    draw();
    v.refresh = function () { var k = v.lastKey; draw(); if (k) v.lastKey = k; };
    v.el.addEventListener('click', function (e) {
      var c = e.target.closest('[data-gc]');
      if (c) { sel.f = c.getAttribute('data-gc'); v.lastKey = null; draw(); refocus(v, 'gd:c:' + sel.f); return; }
      var b = e.target.closest('.gd-prog');
      if (!b) return;
      var ch = idx.live[b.getAttribute('data-ch')], p = ch && EPG[ch.id][+b.getAttribute('data-i')];
      if (!p) return;
      var t = Math.floor(Date.now() / 1000);
      if (p.s <= t && p.e > t) watch(ch); else details(ch, p);
    });
  }

  // ---------- Favoritos ----------
  function viewFavs(v) {
    function draw() {
      var list = D.favs.map(function (id) { return idx.live[id]; }).filter(function (c) { return c && liveOk(c); });
      setLiveContext('fav', list);
      v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Favoritos</h1></div><div class="scroller v">' +
        (list.length ? '<div class="grid" data-memory>' + list.map(function (c) { return channelCard(c, 'fav'); }).join('') + '</div>'
          : emptyState('Nenhum favorito ainda', 'Abra um canal, aperte → no controle e escolha "Favoritar este canal".')) + '</div>';
    }
    draw();
    v.refresh = draw;
  }

  // ---------- Histórico ----------
  function viewHistory(v) {
    function draw() {
      var list = D.history.map(function (h) { var c = idx.live[h.id]; return c && liveOk(c) ? { c: c, at: h.at } : null; }).filter(Boolean);
      setLiveContext('hist', list.map(function (r) { return r.c; }));
      v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Histórico</h1></div><div class="scroller v">' +
        (list.length ? '<div class="grid" data-memory>' + list.map(function (r) { return channelCard(r.c, 'hist', fmtAgo(r.at)); }).join('') + '</div>' +
          '<div class="btn-row"><button class="btn f" data-key="hist:clear" data-act="clear">Limpar histórico deste perfil</button></div>'
          : emptyState('Nada assistido ainda', 'Os canais que você abrir aparecem aqui, do mais recente ao mais antigo.')) + '</div>';
    }
    draw();
    v.refresh = draw;
    v.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act="clear"]');
      if (!b) return;
      if (b.getAttribute('data-confirm') !== '1') { b.setAttribute('data-confirm', '1'); b.textContent = 'Aperte de novo para limpar'; return; }
      D.history = []; D.last = null; saveData(); draw(); invalidate('#/inicio'); toast('Histórico limpo'); focusEl($('#tabs .is-current'), true);
    });
  }

  // ---------- Busca ----------
  function viewSearch(v) {
    v.el.innerHTML = '<div class="page-head"><h1 class="page-title">Busca</h1><div class="search-box">' +
      '<input class="text-input f" id="sq" data-key="sq" type="search" autocomplete="off" spellcheck="false" placeholder="Nome do canal ou do programa"></div></div>' +
      '<div class="scroller v" id="sres"></div>';
    var input = $('#sq', v.el), timer;
    function run() {
      var q = norm(input.value);
      var box = $('#sres', v.el);
      if (q.length < 2) { box.innerHTML = '<p class="count">Digite pelo menos 2 letras. Dá para buscar pelo nome do canal ou pelo que está passando agora.</p>'; return; }
      var words = q.split(' ');
      var hit = function (t) { var n = norm(t); return words.every(function (w) { return n.indexOf(w) !== -1; }); };
      var byName = channels().filter(function (c) { return hit(c.name); });
      var byShow = channels().filter(function (c) { var nn = nowNext(c.id); return !hit(c.name) && nn && nn.now && hit(nn.now.t); });
      setLiveContext('busca', byName.concat(byShow));
      var html = row('Canais', byName.slice(0, 60).map(function (c) { return channelCard(c, 'busca'); }).join('')) +
        row('Passando agora', byShow.slice(0, 40).map(function (c) { return channelCard(c, 'busca'); }).join(''));
      box.innerHTML = html || emptyState('Nada encontrado', 'Confira a grafia ou tente só uma parte do nome.');
    }
    run();
    input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(run, 200); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { clearTimeout(timer); run(); var f = $('#sres .f', v.el); if (f) focusEl(f); } });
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
        '<p class="count">Em cada perfil dá para esconder categorias de canal. Os perfis, favoritos e histórico ficam só neste aparelho.</p></section>' +
        '<section class="cfg"><h2 class="row-title">Reprodução</h2><div class="chips" data-memory>' +
        '<button class="chip toggle f' + (prefs.fullscreen !== false ? ' on' : '') + '" data-key="cfg:fs" data-act="fs">Abrir o player em tela cheia</button></div></section>' +
        '<section class="cfg"><h2 class="row-title">Catálogo</h2><p class="count">' +
        (C.generatedAt ? 'Atualizado em ' + esc(new Date(C.generatedAt).toLocaleString('pt-BR')) + ': ' : '') + plural(C.channels.length, 'canal aprovado', 'canais aprovados') + ' pelo administrador.</p>' +
        '<div class="btn-row" data-memory><button class="btn f" data-key="cfg:reload" data-act="reload">Buscar atualizações agora</button>' +
        '<button class="btn f" data-key="cfg:admin" data-act="admin">Área do administrador</button></div></section>' +
        '<section class="cfg"><h2 class="row-title">Este aparelho</h2><p class="count">Liberado com o código da casa. Se o administrador trocar o código, este aparelho pede o novo.</p>' +
        '<div class="btn-row" data-memory><button class="btn f" data-key="cfg:unlink" data-act="unlink">Desconectar este aparelho</button>' +
        '<button class="btn danger f" data-key="cfg:wipe" data-act="wipe">Apagar dados deste aparelho</button></div></section></div>';
      v.el.innerHTML = html;
      if (focusKey) refocus(v, focusKey);
    }
    draw();
    v.refresh = function () { draw(); };
    v.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var a = b.getAttribute('data-act');
      if (a === 'pin') createPin().then(function () { draw('cfg:pin'); });
      else if (a === 'nopin') {
        if (profiles.some(function (p) { return p.kids; })) { toast('Há perfil infantil: o PIN precisa continuar'); return; }
        store.del('ftv.pin'); profiles.forEach(function (p) { p.locked = false; p.adult = false; }); saveProfiles(); toast('PIN removido'); draw('cfg:pin');
      } else if (a === 'fs') { prefs.fullscreen = prefs.fullscreen === false; savePrefs(); draw('cfg:fs'); }
      else if (a === 'reload') { toast('Buscando…'); reloadData(true); }
      else if (a === 'admin') { location.href = 'admin/'; }
      else if (a === 'unlink') {
        if (b.getAttribute('data-confirm') !== '1') { b.setAttribute('data-confirm', '1'); b.textContent = 'Aperte de novo: vai pedir o código da casa'; return; }
        store.del('ftv.device'); location.replace(location.pathname + '#/codigo'); location.reload();
      } else if (a === 'wipe') {
        if (b.getAttribute('data-confirm') !== '1') { b.setAttribute('data-confirm', '1'); b.textContent = 'Aperte de novo: apaga perfis, PIN, favoritos, histórico e o código'; return; }
        Object.keys(localStorage).forEach(function (k) { if (k.indexOf('ftv.') === 0) store.del(k); });
        location.replace(location.pathname + '#/perfis');
        location.reload();
      }
    });
  }

  // ====================================================================
  // navegação pelo controle
  // ====================================================================
  function visible(x) { return x.offsetWidth > 0 || x.offsetHeight > 0; }
  function scopeEls() {
    if (!$('#modal').hidden) return $$('.f', $('#modal')).filter(visible);
    if (P.open) return P.panel ? $$('.f', $('#pmenu')).filter(visible) : $$('.f', $('#osd-btns')).filter(visible);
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
    if (memTo && memTo !== memFrom && memTo._last && memTo.contains(memTo._last) && visible(memTo._last) && (!horizontal || memTo.id === 'tabs')) best = memTo._last;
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
    if (k === 'ChannelUp' || k === 'PageUp' || c === 427 || c === 33) return 'chup';
    if (k === 'ChannelDown' || k === 'PageDown' || c === 428 || c === 34) return 'chdown';
    if (k === 'MediaPlayPause' || c === 179 || (k === ' ' && !inInput)) return 'playpause';
    return null;
  }

  var ROOTS = ['#/inicio', '#/aovivo', '#/guia', '#/favoritos', '#/historico', '#/buscar', '#/config'];
  function goBack() {
    var h = location.hash || '#/inicio';
    if (h === '#/inicio' || h === '#/perfis' || h === '#/codigo') return;
    if (ROOTS.indexOf(h) !== -1) { location.hash = '#/inicio'; return; }
    if (history.length > 1) history.back(); else location.hash = '#/inicio';
  }

  document.addEventListener('keydown', function (e) {
    var k = keyName(e);
    if (!k) return;
    if (!$('#modal').hidden) { e.preventDefault(); modalKey(k); return; }
    if (P.open) { e.preventDefault(); playerKey(k); return; }
    if (current && current.keys && current.keys(k)) { e.preventDefault(); return; }
    var active = document.activeElement, inInput = active && active.tagName === 'INPUT';
    if (inInput && (k === 'left' || k === 'right')) {
      var atStart = active.selectionStart === 0 && active.selectionEnd === 0, atEnd = active.selectionStart === active.value.length;
      if ((k === 'left' && !atStart) || (k === 'right' && !atEnd)) return;
    }
    if (inInput && k === 'ok') return;
    if (k === 'up' || k === 'down' || k === 'left' || k === 'right') { e.preventDefault(); move(k); return; }
    if (k === 'ok') { if (active && active.classList.contains('f')) { e.preventDefault(); active.click(); } return; }
    if (k === 'back') { e.preventDefault(); goBack(); }
  });

  document.addEventListener('click', function (e) {
    if (e.target.closest('#modal') || e.target.closest('#player')) return;
    var t = e.target.closest('[data-live]');
    if (t) {
      var ctx = t.getAttribute('data-ctx');
      P.liveList = liveContexts[ctx] || channels().map(function (c) { return c.id; });
      location.hash = '#/play/' + t.getAttribute('data-live');
      return;
    }
    var g = e.target.closest('[data-go]');
    if (g) { location.hash = g.getAttribute('data-go'); return; }
    var a = e.target.closest('[data-action]');
    if (!a) return;
    var act = a.getAttribute('data-action');
    if (act === 'back') goBack();
    else if (act === 'reload') location.reload();
  });

  // ====================================================================
  // janelas e PIN
  // ====================================================================
  var M = null;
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
      openModal('<h2>' + esc(heading) + '</h2><p class="pin-note">' + esc(note || 'Use as setas e OK, ou os números do controle.') + '</p>' +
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
  function createPin(heading) {
    var begin = hasPin() ? askPin('Digite o PIN atual') : Promise.resolve(true);
    return begin.then(function (ok) {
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
  // player (só ao vivo)
  // ====================================================================
  var RETRY_DELAYS = [2000, 4000, 8000];
  var STALL_MS = 15000;
  var P = { open: false, panel: null, item: null, hls: null, liveList: null, liveIndex: 0, streamIndex: 0, retries: 0, timer: null, stallTimer: null, mediaFixes: 0 };
  var video = $('#video'), yt = $('#yt'), playerEl = $('#player');
  var osdTimer;

  function showOsd(stay) {
    playerEl.classList.add('osd-on');
    clearTimeout(osdTimer);
    if (!stay) osdTimer = setTimeout(function () { if (!P.panel) playerEl.classList.remove('osd-on'); }, 4500);
  }
  function setMsg(h, text) {
    var m = $('#pmsg');
    if (!h) { m.hidden = true; return; }
    m.innerHTML = '<strong>' + esc(h) + '</strong><span>' + esc(text || '') + '</span>';
    m.hidden = false;
  }
  function clearTimers() { clearTimeout(P.timer); clearTimeout(P.stallTimer); P.timer = null; P.stallTimer = null; }
  function destroyHls() { if (P.hls) { try { P.hls.destroy(); } catch (e) { /* ok */ } P.hls = null; } }
  function stopYt() { yt.hidden = true; if (yt.getAttribute('src')) yt.setAttribute('src', 'about:blank'); }
  function resetVideo() { video.onerror = null; try { video.pause(); } catch (e) { /* ok */ } video.removeAttribute('src'); try { video.load(); } catch (e) { /* ok */ } }

  function youtubeEmbed(url) {
    var m = String(url).match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/live\/|youtube\.com\/embed\/)([\w-]{6,})/);
    return m ? 'https://www.youtube.com/embed/' + m[1] : null;
  }
  function isHls(url) { return /\.m3u8?(\?|$)/i.test(url) || /\/hls\//i.test(url) || /mpegurl/i.test(url); }
  function nativeHls() { return !!(video.canPlayType && video.canPlayType('application/vnd.apple.mpegurl')); }

  /** Liga o vídeo ao link. onFail(reason) é chamado quando o link não toca ou cai de vez. */
  function attach(url, onFail) {
    destroyHls(); stopYt(); resetVideo(); clearTimers();
    video.hidden = false;
    var useHlsJs = isHls(url) && window.Hls && window.Hls.isSupported();
    if (useHlsJs) {
      var hls = new window.Hls({ maxBufferLength: 20, backBufferLength: 30, enableWorker: true, manifestLoadingMaxRetry: 2, levelLoadingMaxRetry: 2, fragLoadingMaxRetry: 3 });
      P.hls = hls;
      hls.on(window.Hls.Events.ERROR, function (ev, data) {
        if (!data.fatal) return;
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && P.mediaFixes < 2) {
          P.mediaFixes++;
          if (P.mediaFixes === 1) hls.recoverMediaError(); else { hls.swapAudioCodec(); hls.recoverMediaError(); }
          return;
        }
        var reason = 'media';
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
          var code = data.response && data.response.code;
          if (/TIMEOUT/i.test(String(data.details || ''))) reason = 'timeout';
          else if (code >= 500) reason = 'http5xx';
          else if (code) reason = 'http' + code;
          else reason = 'network';
        }
        onFail(reason);
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    } else {
      if (isHls(url) && !nativeHls()) { onFail('nohls'); return; }
      video.onerror = function () { onFail('network'); };
      video.src = url;
    }
    var pr = video.play();
    if (pr && pr.catch) pr.catch(function (err) { if (err && err.name === 'NotAllowedError') setMsg('Pronto para tocar', 'Aperte OK para começar.'); });
  }
  video.addEventListener('waiting', function () {
    if (!P.open || P.stallTimer) return;
    P.stallTimer = setTimeout(function () { P.stallTimer = null; if (P.open && P.onStall) P.onStall(); }, STALL_MS);
  });
  video.addEventListener('playing', function () {
    clearTimeout(P.stallTimer); P.stallTimer = null;
    P.retries = 0; P.mediaFixes = 0;
    setMsg(null);
  });

  // Saúde vinda do teste do servidor: texto curto do aviso antes de tocar.
  var HEALTH_SHORT = { http: 'só http', login: 'pede login', forbidden: 'recusado', expired: 'link vencido', notfound: 'fora do ar', down: 'instável', cors: 'bloqueado', timeout: 'lento', format: 'formato' };
  var HEALTH_WARN = {
    http: 'no último teste, o link não tinha segurança (http)',
    login: 'no último teste, o provedor pediu login',
    forbidden: 'no último teste, o provedor recusou o acesso',
    expired: 'no último teste, o link já tinha vencido',
    notfound: 'no último teste, o link não existia',
    down: 'no último teste, o servidor do canal deu erro',
    cors: 'no último teste, o servidor não deixou o app tocar',
    timeout: 'no último teste, o servidor demorou demais',
    format: 'no último teste, o link não levava a um vídeo'
  };
  /** Motivo técnico → motivo da mensagem. Um "network" sem detalhe usa o diagnóstico do servidor, se houver. */
  function failReason(reason, ch) {
    if (reason === 'http401') return 'login';
    if (reason === 'http403') return 'forbidden';
    if (reason === 'http404') return 'notfound';
    if (reason === 'http410') return 'expired';
    if (reason === 'http5xx') return 'down';
    if (reason === 'network' && ch && ch.health && HEALTH_WARN[ch.health]) return ch.health === 'http' ? 'mixed' : ch.health;
    return reason;
  }
  function failText(reason, stream) {
    var extra = stream && (stream.ua || stream.ref) ? ' Ele também pede um cabeçalho especial que o navegador não envia.' : '';
    if (reason === 'mixed') return ['Canal só em http', 'O link deste canal não tem segurança (http), e o navegador não toca vídeo assim dentro do app. Só funciona se o administrador achar um link https.'];
    if (reason === 'nohls') return ['Formato não suportado aqui', 'Este navegador não toca HLS (.m3u8). Tente outro navegador na TV box, como o TV Bro.'];
    if (reason === 'login') return ['Este canal pede login', 'O provedor exige uma conta para assistir, e o FamiliaTV não faz esse login.'];
    if (reason === 'forbidden') return ['Acesso recusado pelo provedor', 'O canal não liberou este aparelho. Pode ser bloqueio por região ou o canal só toca no site dele.' + extra];
    if (reason === 'expired') return ['Link expirado', 'O endereço deste canal venceu. O administrador precisa atualizar a lista para pegar o link novo.'];
    if (reason === 'notfound') return ['Canal fora do ar', 'O link do canal não existe mais. Avise o administrador.'];
    if (reason === 'down') return ['Servidor do canal com problema', 'O servidor do canal está com erro agora. Tente de novo mais tarde.'];
    if (reason === 'timeout') return ['O canal não respondeu', 'O servidor do canal demorou demais para responder.'];
    if (reason === 'cors') return ['Canal bloqueado para apps', 'O servidor do canal não deixa outros sites tocarem o vídeo. Ele só funciona no site ou no app do próprio canal.'];
    if (reason === 'format') return ['Formato não suportado', 'O link não leva a um vídeo que o navegador consiga tocar.'];
    if (reason === 'media') return ['Não deu para decodificar o vídeo', 'O formato deste canal não é compatível com este navegador.'];
    return ['Este canal não respondeu', 'Pode estar fora do ar ou bloqueado para outros sites.' + extra];
  }

  function enterFullscreen() {
    if (prefs.fullscreen === false) return;
    var d = document, el = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) return;
    var fn = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!fn) return;
    try { var r = fn.call(el); if (r && r.catch) r.catch(function () { /* recusado */ }); } catch (e) { /* sem suporte */ }
  }
  function toggleFullscreen() {
    var d = document;
    if (d.fullscreenElement || d.webkitFullscreenElement) { var ex = d.exitFullscreen || d.webkitExitFullscreen; if (ex) ex.call(d); }
    else { var el = d.documentElement, fn = el.requestFullscreen || el.webkitRequestFullscreen; if (fn) try { fn.call(el); } catch (e) { /* ok */ } }
  }

  function openPlayer(id) {
    enterFullscreen();
    P.open = true; P.panel = null;
    playerEl.hidden = false;
    $('#pmenu').hidden = true;
    setMsg(null);
    var list = P.liveList && P.liveList.length ? P.liveList : channels().map(function (c) { return c.id; });
    if (list.indexOf(id) === -1) list = [id].concat(list);
    P.liveList = list;
    P.liveIndex = Math.max(0, list.indexOf(id));
    tune(id, 0);
  }
  function liveInfo(ch) {
    var nn = nowNext(ch.id);
    var sub = (P.liveIndex + 1) + ' de ' + P.liveList.length + '   ' + catName(ch.cat);
    if (nn && nn.now) sub = 'Agora: ' + nn.now.t + ' (até ' + fmtHour(nn.now.e) + ')';
    $('#osd-sub').textContent = sub;
    $('#osd-next').textContent = nn && nn.next ? 'Depois, às ' + fmtHour(nn.next.s) + ': ' + nn.next.t : '';
    var fav = $('#ob-fav');
    if (fav) fav.textContent = isFav(ch.id) ? '★ Favorito' : '☆ Favoritar';
  }
  function tune(id, streamIndex) {
    var ch = idx.live[id];
    clearTimers();
    if (!ch || !liveOk(ch)) { setMsg('Canal indisponível', 'Use ↑ ↓ para trocar de canal.'); return; }
    P.item = ch; P.streamIndex = streamIndex; P.retries = 0; P.mediaFixes = 0; P.failed = false;
    var logo = $('#osd-logo');
    if (ch.logo) { logo.src = ch.logo; logo.hidden = false; logo.onerror = function () { logo.hidden = true; }; } else logo.hidden = true;
    $('#osd-title').textContent = ch.name;
    liveInfo(ch);
    $('#osd-time').innerHTML = '<span class="badge live"><span class="dot"></span>Ao vivo</span>';
    $('#osd-hint').innerHTML = '<kbd>↑ ↓</kbd>trocar<kbd>←</kbd>lista<kbd>OK</kbd>informações<kbd>→</kbd>opções<kbd>Voltar</kbd>sair';
    showOsd();
    setMsg(null);
    if (ch.health && HEALTH_WARN[ch.health]) setMsg('Tentando mesmo assim…', 'Atenção: ' + HEALTH_WARN[ch.health] + '.');
    addHistory(id);
    play(ch, streamIndex);
  }
  function play(ch, streamIndex) {
    var s = ch.streams[streamIndex];
    if (!s) return;
    var tryNext = function (reason) {
      if (P.item !== ch) return;
      if (streamIndex + 1 < ch.streams.length) { play(ch, streamIndex + 1); return; }
      var t = failText(failReason(reason, ch), s);
      destroyHls(); resetVideo();
      P.failed = true;
      setMsg(t[0], t[1] + ' OK tenta de novo · ↓ próximo canal.');
      $('#osd-hint').innerHTML = '<kbd>OK</kbd>tentar de novo<kbd>↑ ↓</kbd>trocar<kbd>←</kbd>lista<kbd>→</kbd>opções<kbd>Voltar</kbd>sair';
    };
    var reconnect = function (reason) {
      if (P.item !== ch || !P.open) return;
      var known = reason === 'network' && (ch.health === 'cors' || ch.health === 'http' || ch.health === 'format');
      if (/^http(401|403|404|410)$/.test(reason) || reason === 'media' || reason === 'nohls' || known || P.retries >= RETRY_DELAYS.length) { tryNext(reason); return; }
      var wait = RETRY_DELAYS[P.retries];
      P.retries++;
      setMsg('Reconectando…', 'O sinal caiu. Tentativa ' + P.retries + ' de ' + RETRY_DELAYS.length + '.');
      destroyHls(); resetVideo();
      clearTimeout(P.timer);
      P.timer = setTimeout(function () { if (P.item === ch && P.open) attach(s.url, reconnect); }, wait);
    };
    P.onStall = function () { reconnect('network'); };
    var yurl = youtubeEmbed(s.url);
    if (yurl) {
      destroyHls(); resetVideo(); video.hidden = true;
      yt.src = yurl + '?autoplay=1&rel=0&modestbranding=1&playsinline=1';
      yt.hidden = false;
      return;
    }
    if (location.protocol === 'https:' && /^http:\/\//i.test(s.url)) { tryNext('mixed'); return; }
    attach(s.url, reconnect);
  }
  function zap(delta) {
    if (!P.liveList || !P.liveList.length) return;
    P.liveIndex = (P.liveIndex + delta + P.liveList.length) % P.liveList.length;
    var id = P.liveList[P.liveIndex];
    if (history.replaceState) history.replaceState(null, '', '#/play/' + id);
    tune(id, 0);
  }

  function playerKey(k) {
    if (!P.panel && P.failed && k === 'ok' && P.item) { tune(P.item.id, 0); return; }
    if (P.panel) {
      if (k === 'back') { closePanel(); return; }
      if (P.panel === 'list' && (k === 'chup' || k === 'chdown')) { closePanel(); zap(k === 'chup' ? -1 : 1); return; }
      if (k === 'up' || k === 'down' || k === 'left' || k === 'right') { move(k); return; }
      if (k === 'ok') { var a = document.activeElement; if (a && a.classList.contains('f')) a.click(); }
      return;
    }
    if (k === 'back') { goBack(); return; }
    if (k === 'up' || k === 'chup') zap(-1);
    else if (k === 'down' || k === 'chdown') zap(1);
    else if (k === 'right') openPanel('menu');
    else if (k === 'left') openPanel('list');
    else if (k === 'playpause') { if (video.paused) video.play(); else video.pause(); showOsd(); }
    else if (k.charAt(0) === 'n') { /* números: reservado */ }
    else { if (P.item) liveInfo(P.item); showOsd(); }
  }

  // ---------- painéis do player: lista de canais (←) e opções (→) ----------
  function openPanel(kind) {
    if (!P.item) return;
    P.panel = kind;
    $('#pmenu').hidden = false;
    $('#pmenu').className = 'pmenu' + (kind === 'list' ? ' plist' : '');
    if (kind === 'list') renderList(); else renderOptions('pm-fav');
    showOsd(true);
  }
  function closePanel() { P.panel = null; $('#pmenu').hidden = true; showOsd(); }
  function qualityLabel() {
    if (P.hls && P.hls.levels && P.hls.levels.length > 1) {
      var l = P.hls.manualLevel;
      return l === -1 || l == null ? 'Automática' : (P.hls.levels[l].height ? P.hls.levels[l].height + 'p' : 'Nível ' + (l + 1));
    }
    return null;
  }
  function renderOptions(focusKey) {
    var html = '<h3>Opções</h3>';
    html += '<button class="pm-item f" data-key="pm-fav" data-pm="fav">' + (isFav(P.item.id) ? 'Tirar dos favoritos' : 'Favoritar este canal') + '</button>';
    var q = qualityLabel();
    if (q) html += '<button class="pm-item f" data-key="pm-quality" data-pm="quality">Qualidade <b>' + q + '</b></button>';
    if (P.item.streams.length > 1) html += '<button class="pm-item f" data-key="pm-alt" data-pm="alt">Link alternativo <b>' + (P.streamIndex + 1) + ' de ' + P.item.streams.length + '</b></button>';
    html += '<button class="pm-item f" data-key="pm-retry" data-pm="retry">Recarregar o canal</button>' +
      '<button class="pm-item f" data-key="pm-list" data-pm="list">Lista de canais</button>' +
      '<button class="pm-item f" data-key="pm-fs" data-pm="fs">Tela cheia</button>' +
      '<button class="pm-item f" data-key="pm-close" data-pm="close">Fechar opções</button>';
    $('#pmenu').innerHTML = html;
    focusEl($('[data-key="' + focusKey + '"]', $('#pmenu')) || $('.pm-item', $('#pmenu')), true);
  }
  function renderList() {
    var html = '<h3>Canais</h3><div class="pl-items">' + P.liveList.map(function (id, i) {
      var c = idx.live[id];
      if (!c) return '';
      var nn = nowNext(id);
      return '<button class="pm-item pl-item f' + (i === P.liveIndex ? ' is-playing' : '') + '" data-key="pl:' + id + '" data-pl="' + i + '">' +
        '<span class="pl-n">' + (i + 1) + '</span><span class="pl-name">' + esc(c.name) + (nn && nn.now ? '<small>' + esc(nn.now.t) + '</small>' : '') + '</span>' +
        (isFav(id) ? '<span class="pl-fav">★</span>' : '') + '</button>';
    }).join('') + '</div>';
    $('#pmenu').innerHTML = html;
    focusEl($('[data-key="pl:' + P.item.id + '"]', $('#pmenu')) || $('.pm-item', $('#pmenu')), true);
  }
  $('#pmenu').addEventListener('click', function (e) {
    var it = e.target.closest('[data-pl]');
    if (it) { var i = +it.getAttribute('data-pl'); closePanel(); P.liveIndex = i; var id = P.liveList[i]; if (history.replaceState) history.replaceState(null, '', '#/play/' + id); tune(id, 0); return; }
    var b = e.target.closest('[data-pm]');
    if (!b) return;
    var a = b.getAttribute('data-pm');
    if (a === 'fav') { toast(toggleFav(P.item.id) ? 'Canal nos favoritos' : 'Canal fora dos favoritos'); liveInfo(P.item); invalidate('#/favoritos'); invalidate('#/inicio'); }
    else if (a === 'quality') {
      if (P.hls && P.hls.levels && P.hls.levels.length > 1) {
        var n = P.hls.levels.length, curL = P.hls.manualLevel == null ? -1 : P.hls.manualLevel;
        P.hls.currentLevel = curL + 1 >= n ? -1 : curL + 1;
      }
    } else if (a === 'alt') { closePanel(); var nx = (P.streamIndex + 1) % P.item.streams.length; P.streamIndex = nx; P.retries = 0; play(P.item, nx); return; }
    else if (a === 'retry') { closePanel(); tune(P.item.id, P.streamIndex); return; }
    else if (a === 'list') { openPanel('list'); return; }
    else if (a === 'fs') { toggleFullscreen(); }
    else if (a === 'close') { closePanel(); return; }
    renderOptions(b.getAttribute('data-key'));
  });

  // botões na tela (mouse e toque)
  $('#osd-btns').addEventListener('click', function (e) {
    var b = e.target.closest('[data-ob]');
    if (!b) return;
    e.stopPropagation();
    var a = b.getAttribute('data-ob');
    if (a === 'prev') zap(-1);
    else if (a === 'next') zap(1);
    else if (a === 'list') openPanel('list');
    else if (a === 'menu') openPanel('menu');
    else if (a === 'fav') { toast(toggleFav(P.item.id) ? 'Canal nos favoritos' : 'Canal fora dos favoritos'); liveInfo(P.item); invalidate('#/favoritos'); invalidate('#/inicio'); }
    else if (a === 'fs') toggleFullscreen();
    else if (a === 'close') goBack();
    showOsd();
  });
  playerEl.addEventListener('click', function (e) {
    if (P.panel || e.target.closest('#pmenu') || e.target.closest('#osd-btns')) return;
    showOsd();
  });
  playerEl.addEventListener('mousemove', function () { if (P.open) showOsd(); });

  function stopPlayback() {
    clearTimers();
    destroyHls(); stopYt(); resetVideo();
    video.hidden = false;
    P.open = false; P.panel = null; P.item = null; P.onStall = null;
    playerEl.hidden = true;
    playerEl.classList.remove('osd-on');
    setMsg(null);
  }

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

    if (name === 'codigo') { if (P.open) stopPlayback(); document.body.classList.add('no-menu'); show(); return; }
    if (!C) return;
    var free = name === 'perfis' || name === 'perfil';
    if (!me && !free) { location.replace('#/perfis'); return; }

    if (name === 'play') { invalidate('#/'); openPlayer(+arg); return; }
    if (P.open) stopPlayback();

    document.body.classList.toggle('no-menu', free);
    markMenu(name);

    function show(build) { if (ticket === routing) mount(hash, build || function (v) { viewCode(v, codeMessage); }); }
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
      case 'aovivo': show(function (v) { viewLive(v, arg); }); break;
      case 'guia': if (!C.epg) { location.replace('#/inicio'); return; } show(viewGuide); break;
      case 'favoritos': show(viewFavs); break;
      case 'historico': show(viewHistory); break;
      case 'buscar': show(viewSearch); break;
      default:
        if (hash !== '#/inicio') { location.replace('#/inicio'); return; }
        show(viewHome);
    }
  }
  function goBackSafe() { if (history.length > 1) history.back(); else location.replace('#/inicio'); }
  window.addEventListener('hashchange', route);

  var codeMessage = '';
  function askCode(message) {
    codeMessage = message || '';
    C = null;
    clearViews();
    if (location.hash === '#/codigo') route(); else location.replace('#/codigo');
  }
  function onLoadError(err) {
    if (err && err.auth) { askCode(err.message); return; }
    document.body.classList.add('no-menu');
    $('#view').innerHTML = emptyState('Sem conexão com o servidor', 'Não deu para baixar a lista de canais. Confira a internet e tente de novo.', { label: 'Tentar de novo', action: 'reload' });
    focusEl($('#view .f'), true);
  }
  /** Recarrega catálogo e guia (de hora em hora, ou no botão das Configurações). */
  var lastReload = 0;
  function reloadData(loud) {
    var before = C ? C.version : null;
    lastReload = Date.now();
    return loadCatalog().then(loadEpg).then(function () {
      if (!loud && before !== null && C.version === before) return;
      renderMenu();
      Object.keys(views).forEach(function (h) { if (views[h] !== current) invalidate(h); });
      if (current && current.refresh) current.refresh();
      if (loud) toast('Catálogo atualizado: ' + plural(C.channels.length, 'canal', 'canais'));
    }).catch(function (err) { if (err && err.auth) askCode(err.message); else if (loud) toast('Sem conexão com o servidor'); });
  }
  function start() {
    clearViews();
    loadCatalog().then(loadEpg).then(function () {
      var cur = profileById(store.get('ftv.current', null));
      if (cur && !cur.locked) { useProfile(cur); migrateData(); }
      if (!me) location.replace('#/perfis');
      else if (!location.hash || /^#\/(codigo|perfis)?$/.test(location.hash)) location.replace('#/inicio');
      route();
    }).catch(onLoadError);
  }

  function registerSw() {
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () { /* opcional */ });
  }
  registerSw();
  if (!deviceToken()) askCode(); else start();
  // catálogo novo: a cada 5 minutos e quando o app volta para a tela (no máximo 1 vez por minuto)
  setInterval(function () { if (C && !P.open) reloadData(false); }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && C && !P.open && Date.now() - lastReload > 60 * 1000) reloadData(false);
  });
})();
