// FamiliaTV — painel do administrador. Fala só com /api/admin (protegido pelo Cloudflare Access).
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const main = $('#main');

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3000);
}

async function api(method, path, body) {
  const res = await fetch('/api/admin' + path, {
    method,
    credentials: 'same-origin',
    headers: { 'x-ftv-admin': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* sem corpo */ }
  if (!res.ok) {
    const msg = (data && data.error) || 'Erro ' + res.status;
    if (res.status === 401) showBanner('Sua sessão do Cloudflare Access terminou. <a href="">Recarregue a página</a> para entrar de novo.', true);
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return data;
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

function showBanner(html, warn = false) { const b = $('#banner'); b.innerHTML = html; b.className = 'banner' + (warn ? ' warn' : ''); b.hidden = false; }
function hideBanner() { $('#banner').hidden = true; }

const fmtDate = (s) => {
  if (!s) return '—';
  const d = new Date(typeof s === 'number' ? s : s.replace(' ', 'T') + (s.includes('Z') || s.includes('T') ? '' : 'Z'));
  return isNaN(d) ? s : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
};
const n = (x) => Number(x || 0).toLocaleString('pt-BR');
const STATUS = { pending: 'Pendente', approved: 'Aprovado', blocked: 'Bloqueado', hidden: 'Oculto' };
const TAGS = { adulto: 'Adulto?', 'tv-paga': 'TV paga?', http: 'só http' };
// Saúde do canal: [rótulo, cor da etiqueta, explicação]
const HEALTH = {
  ok: ['OK', 'ok', 'A playlist respondeu e libera o app.'],
  http: ['Só http', 'warning', 'O link é http://; o navegador bloqueia numa página https.'],
  login: ['Pede login', 'warning', 'O provedor exige login (HTTP 401).'],
  forbidden: ['Proibido', 'warning', 'O provedor recusou o acesso (HTTP 403): bloqueio por região ou só no site dele.'],
  expired: ['Expirado', 'warning', 'O link assinado venceu. Atualize a lista para pegar o link novo.'],
  notfound: ['Não existe', 'failed', 'O link não existe mais (HTTP 404). Dois testes seguidos tiram o canal da TV.'],
  down: ['Fora do ar', 'failed', 'O servidor do canal deu erro ou não aceitou a conexão.'],
  cors: ['Bloqueado (CORS)', 'warning', 'O servidor responde, mas não deixa o app tocar a partir de outro site.'],
  timeout: ['Sem resposta', 'failed', 'O servidor não respondeu em 8 segundos.'],
  format: ['Formato', 'warning', 'O link não devolve uma playlist nem vídeo (por exemplo, uma página de site).'],
};
const healthPill = (c) => {
  if (!c.health) return '<span class="pill off" title="Ainda não testado">não testado</span>';
  const h = HEALTH[c.health] || [c.health, 'off', ''];
  return `<span class="pill ${h[1]}" title="${esc(h[2] + (c.health_detail ? ' — ' + c.health_detail : ''))}">${h[0]}</span><div class="small muted">${fmtDate(c.health_at)}</div>`;
};
const JOB_STATE = { queued: 'na fila', fetch: 'baixando', parse: 'lendo', finalize: 'finalizando', done: 'pronto', failed: 'falhou' };

function dialog(html, onSubmit) {
  const d = $('#dlg');
  d.innerHTML = html;
  d.showModal();
  const form = $('form', d);
  if (form) {
    form.addEventListener('submit', run(async (e) => {
      e.preventDefault();
      if (e.submitter && e.submitter.value === 'cancel') { d.close(); return; }
      const ok = await onSubmit(new FormData(form), form);
      if (ok !== false) d.close();
    }));
  }
  const first = $('input, select, textarea, button', d);
  if (first) first.focus();
}

// ------------------------------------------------------------------ fila: avança enquanto o painel estiver aberto
let ticking = false, tickTimer = null;
async function tickLoop() {
  if (ticking) return;
  ticking = true;
  try {
    for (let i = 0; i < 400; i++) {
      const r = await api('POST', '/jobs/tick');
      if (r.did === 'idle') break;
      if (r.did === 'busy') await new Promise((ok) => setTimeout(ok, 2000));
      if (i % 3 === 0) refreshCurrent(true);
    }
  } catch (e) { toast(e.message, true); }
  ticking = false;
  refreshCurrent(true);
}
function startTicking() { clearTimeout(tickTimer); tickTimer = setTimeout(tickLoop, 300); }

// ------------------------------------------------------------------ Fontes
async function viewSources(quiet) {
  const [{ sources }, { jobs }] = await Promise.all([api('GET', '/sources'), api('GET', '/jobs')]);
  const active = jobs.filter((j) => j.kind === 'm3u' && !['done', 'failed'].includes(j.state));
  if (active.length && !ticking) startTicking();
  const jobOf = (id) => active.find((j) => j.source_id === id);
  const html = `
    <div class="row spread"><h1>Gerenciamento de fontes</h1>
      <div class="row"><button class="btn primary" data-a="add">+ Lista por link</button><button class="btn" data-a="upload">+ Lista por arquivo</button></div></div>
    <p class="muted">As listas M3U ficam só aqui no servidor. Canais novos entram como <b>pendentes</b> e só aparecem para a família depois que você aprova na Curadoria.
      Atualização automática a cada <b>${esc(state.settings ? state.settings.update_hours : 24)} h</b> (muda em Configurações).</p>
    <div class="cards">${sources.length ? sources.map((s) => sourceCard(s, jobOf(s.id))).join('') : '<p class="muted">Nenhuma lista cadastrada ainda.</p>'}</div>`;
  if (!quiet || !$('[data-a=add]')) main.innerHTML = html;
  else { $('.cards', main).outerHTML = `<div class="cards">${sources.map((s) => sourceCard(s, jobOf(s.id))).join('')}</div>`; }
  main.onclick = run(async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const id = +b.dataset.id, s = sources.find((x) => x.id === id);
    const a = b.dataset.a;
    if (a === 'add') return addSourceDialog();
    if (a === 'upload') return uploadDialog();
    if (a === 'refresh') { await api('POST', `/sources/${id}/refresh`); toast('Atualização na fila'); startTicking(); return viewSources(true); }
    if (a === 'toggle') { await api('PATCH', `/sources/${id}`, { active: !s.active }); toast(s.active ? 'Fonte desativada: os canais dela saem do catálogo' : 'Fonte ativada'); return viewSources(true); }
    if (a === 'edit') return editSourceDialog(s);
    if (a === 'reupload') return uploadDialog(s);
    if (a === 'errors') return errorsDialog(s);
    if (a === 'shrink') { await api('PATCH', `/sources/${id}`, { accept_shrink: true }); toast('Lista menor aceita; reimportando'); startTicking(); return viewSources(true); }
    if (a === 'curate') { state.filters = { source: String(id), status: 'pending' }; location.hash = '#curadoria'; return; }
    if (a === 'del') {
      if (!confirm(`Remover a fonte "${s.name}"? Os ${s.channels} canais dela (inclusive aprovados e correções) serão apagados.`)) return;
      await api('DELETE', `/sources/${id}`); toast('Fonte removida'); return viewSources();
    }
  });
}
function sourceCard(s, job) {
  const st = job ? `<span class="pill run">${JOB_STATE[job.state]}${job.progress ? ' ' + Math.round(job.progress * 100) + '%' : ''}</span>`
    : !s.active ? '<span class="pill off">desativada</span>'
      : s.last_status ? `<span class="pill ${s.last_status}">${{ ok: 'ok', failed: 'falhou', warning: 'atenção' }[s.last_status]}</span>` : '<span class="pill run">aguardando</span>';
  return `<div class="card">
    <h3>${esc(s.name)} ${st} <span class="pill off">${s.kind === 'file' ? 'arquivo' : 'link'}</span></h3>
    ${s.kind === 'url' ? `<div class="url">${esc(s.url)}</div>` : '<div class="url">Lista enviada como arquivo</div>'}
    ${job ? `<div class="progress"><i style="width:${Math.round((job.progress || 0) * 100)}%"></i></div>` : ''}
    <div class="stats"><span>Última atualização: <b>${fmtDate(s.last_import_at)}</b></span><span>Última boa: <b>${fmtDate(s.last_ok_at)}</b></span>
      <span>Canais: <b>${n(s.channels)}</b></span><span>Aprovados: <b>${n(s.approved)}</b></span><span>Pendentes: <b>${n(s.pending)}</b></span>
      <span>Novos: <b>${n(s.added)}</b></span><span>Mudaram: <b>${n(s.changed)}</b></span><span>Saíram: <b>${n(s.removed)}</b></span>
      <span>Inválidos: <b>${n(s.invalid)}</b></span><span>Duplicados: <b>${n(s.duplicates)}</b></span></div>
    ${s.last_error ? `<div class="${s.last_status === 'failed' ? 'err' : 'warnbox'}">${esc(s.last_error)}</div>` : ''}
    ${s.expired ? `<div class="warnbox">${n(s.expired)} ${s.expired === 1 ? 'canal com link expirado' : 'canais com link expirado'}. Os links novos vêm com a lista atualizada: use <b>Atualizar agora</b>.</div>` : ''}
    ${s.epg_hint && s.epg_hint.length ? `<div class="small muted">Esta lista sugere guias de programação: ${s.epg_hint.map(esc).join(', ')}</div>` : ''}
    <div class="row" style="margin-top:.5rem">
      <button class="btn small" data-a="refresh" data-id="${s.id}" ${job ? 'disabled' : ''}>Atualizar agora</button>
      <button class="btn small" data-a="curate" data-id="${s.id}">Ver pendentes</button>
      ${s.kind === 'url' ? `<button class="btn small" data-a="edit" data-id="${s.id}">Editar</button>` : `<button class="btn small" data-a="reupload" data-id="${s.id}">Enviar arquivo novo</button>`}
      <button class="btn small" data-a="toggle" data-id="${s.id}">${s.active ? 'Desativar' : 'Ativar'}</button>
      <button class="btn small" data-a="errors" data-id="${s.id}">Erros de importação</button>
      ${s.last_status === 'warning' && /metade/.test(s.last_error || '') ? `<button class="btn small" data-a="shrink" data-id="${s.id}">A lista encolheu mesmo: aceitar</button>` : ''}
      <button class="btn small danger" data-a="del" data-id="${s.id}">Remover</button>
    </div></div>`;
}
function addSourceDialog() {
  dialog(`<h3>Nova lista M3U por link</h3><form class="form">
    <label class="f">Nome<input type="text" name="name" required maxlength="80" placeholder="Ex.: Canais abertos"></label>
    <label class="f">Link da lista (http ou https)<input type="url" name="url" required placeholder="https://…/lista.m3u"></label>
    <p class="small muted">Use só listas que você tem autorização para usar. O link fica guardado no servidor e não aparece para a família.</p>
    <div class="row"><button class="btn primary" value="ok">Adicionar e importar</button><button class="btn" value="cancel" formnovalidate>Cancelar</button></div></form>`,
  async (fd) => { await api('POST', '/sources', { name: fd.get('name'), url: fd.get('url') }); toast('Lista adicionada; importando…'); startTicking(); viewSources(); });
}
function editSourceDialog(s) {
  dialog(`<h3>Editar fonte</h3><form class="form">
    <label class="f">Nome<input type="text" name="name" required maxlength="80" value="${esc(s.name)}"></label>
    <label class="f">Link da lista<input type="url" name="url" required value="${esc(s.url)}"></label>
    <div class="row"><button class="btn primary" value="ok">Salvar</button><button class="btn" value="cancel" formnovalidate>Cancelar</button></div></form>`,
  async (fd) => { const r = await api('PATCH', `/sources/${s.id}`, { name: fd.get('name'), url: fd.get('url') }); toast(r.reimport ? 'Salvo; reimportando com o link novo' : 'Salvo'); if (r.reimport) startTicking(); viewSources(); });
}
function uploadDialog(s) {
  dialog(`<h3>${s ? 'Enviar arquivo novo para ' + esc(s.name) : 'Nova lista M3U por arquivo'}</h3><form class="form">
    ${s ? '' : '<label class="f">Nome<input type="text" name="name" required maxlength="80"></label>'}
    <label class="f">Arquivo .m3u ou .m3u8 (até 5 MB)<input type="file" name="file" accept=".m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain" required></label>
    <div class="row"><button class="btn primary" value="ok">Enviar e importar</button><button class="btn" value="cancel" formnovalidate>Cancelar</button></div></form>`,
  async (fd) => {
    const file = fd.get('file');
    if (!file || !file.size) throw new Error('Escolha o arquivo da lista.');
    if (file.size > 5 * 1024 * 1024) throw new Error('O arquivo passa de 5 MB.');
    const text = await file.text();
    await api('POST', '/sources/upload', s ? { id: s.id, text } : { name: fd.get('name'), text });
    toast('Lista enviada; importando…'); startTicking(); viewSources();
  });
}
async function errorsDialog(s) {
  const { errors } = await api('GET', `/sources/${s.id}/errors`);
  dialog(`<h3>Erros de importação — ${esc(s.name)}</h3>
    ${errors.length ? `<ul class="errlist">${errors.map((e) => `<li>${e.line ? 'Linha ' + e.line + ': ' : ''}${e.name ? '<b>' + esc(e.name) + '</b> — ' : ''}${esc(e.reason)}</li>`).join('')}</ul>` : '<p class="muted">Nenhum erro na última importação.</p>'}
    <form class="form"><div class="row"><button class="btn" value="cancel">Fechar</button></div></form>`, () => true);
}

// ------------------------------------------------------------------ Curadoria
async function viewCuration(quiet) {
  const f = state.filters || {};
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v != null));
  const [list, cats, srcs] = await Promise.all([
    api('GET', '/channels?' + qs), state.cats ? { categories: state.cats } : api('GET', '/categories'), state.srcs ? { sources: state.srcs } : api('GET', '/sources'),
  ]);
  state.cats = cats.categories; state.srcs = srcs.sources;
  state.sel = state.sel || new Set();
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur || '') === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  const countBtn = (k, label, num) => `<button data-status="${k}" class="${(f.status || '') === k ? 'on' : ''}">${label} (${n(num)})</button>`;
  main.innerHTML = `
    <h1>Curadoria de canais</h1>
    <p class="muted">Só canais <b>aprovados</b> vão para a família. As etiquetas (Adulto?, TV paga?, só http) são sugestões automáticas para ajudar a decidir — nada é bloqueado sozinho.
      Você é responsável por ter autorização para disponibilizar cada conteúdo.
      A coluna <b>Saúde</b> mostra o último teste da playlist de cada canal (os aprovados são testados sozinhos uma vez por dia); ela só avisa e não bloqueia nada.</p>
    <div class="counts">${countBtn('', 'Todos', list.counts.pending + list.counts.approved + list.counts.blocked + list.counts.hidden)}${countBtn('pending', 'Pendentes', list.counts.pending)}
      ${countBtn('approved', 'Aprovados', list.counts.approved)}${countBtn('blocked', 'Bloqueados', list.counts.blocked)}${countBtn('hidden', 'Ocultos', list.counts.hidden)}
      <button data-missing="1" class="${f.missing === '1' ? 'on' : ''}">Fora da lista (${n(list.counts.missing)})</button></div>
    <form class="filters" id="filters">
      <input type="search" name="q" placeholder="Nome ou tvg-id" value="${esc(f.q || '')}">
      <select name="category">${opt('', 'Todas as categorias', f.category)}${state.cats.map((c) => opt(c.id, `${c.name} (${c.channels})`, f.category)).join('')}</select>
      <select name="source">${opt('', 'Todas as listas', f.source)}${state.srcs.map((s) => opt(s.id, s.name, f.source)).join('')}</select>
      <input type="text" name="country" placeholder="País (tvg-country)" value="${esc(f.country || '')}" size="10">
      <input type="text" name="language" placeholder="Idioma" value="${esc(f.language || '')}" size="10">
      <select name="health">${opt('', 'Qualquer saúde', f.health)}${opt('problem', 'Com problema', f.health)}${opt('untested', 'Não testado', f.health)}${Object.entries(HEALTH).map(([k, v]) => opt(k, v[0], f.health)).join('')}</select>
      <select name="tag">${opt('', 'Qualquer etiqueta', f.tag)}${Object.entries(TAGS).map(([k, v]) => opt(k, v, f.tag)).join('')}</select>
      <label class="small"><input type="checkbox" name="dup" value="1" ${f.dup === '1' ? 'checked' : ''}> possíveis duplicados</label>
      <button class="btn">Filtrar</button><button class="btn" type="button" data-clear="1">Limpar</button>
    </form>
    <div class="bulk" id="bulk">
      <span id="selcount">${state.sel.size} selecionados</span>
      <button class="btn small ok" data-bulk="approve">Aprovar</button><button class="btn small" data-bulk="block">Bloquear</button>
      <button class="btn small" data-bulk="hide">Ocultar</button><button class="btn small" data-bulk="pending">Voltar a pendente</button>
      <button class="btn small" data-bulk="adult1">Marcar adulto</button><button class="btn small" data-bulk="adult0">Não é adulto</button>
      <button class="btn small" data-test-sel="1">Testar selecionados</button><button class="btn small" data-test-page="1">Testar os desta página</button>
      <span class="muted small">ou aplicar a todos os ${n(list.total)} do filtro:</span>
      <button class="btn small ok" data-bulkall="approve">Aprovar todos</button><button class="btn small" data-bulkall="block">Bloquear todos</button>
    </div>
    <table><thead><tr><th><input type="checkbox" id="selall" aria-label="Selecionar a página"></th><th></th><th>Canal</th><th>Categoria</th><th>Situação</th><th>Saúde</th><th>Lista</th><th></th></tr></thead>
    <tbody>${list.channels.map(channelRow).join('') || '<tr><td colspan="8" class="muted">Nenhum canal com esses filtros.</td></tr>'}</tbody></table>
    <div class="pager">${list.page > 1 ? '<button class="btn small" data-page="-1">‹ Anterior</button>' : ''}
      <span class="muted">Página ${list.page} de ${Math.max(1, Math.ceil(list.total / list.pageSize))} · ${n(list.total)} canais</span>
      ${list.page * list.pageSize < list.total ? '<button class="btn small" data-page="1">Próxima ›</button>' : ''}</div>`;
  const updSel = () => { $('#selcount').textContent = state.sel.size + ' selecionados'; };
  $('#filters').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    state.filters = { ...Object.fromEntries([...fd.entries()].filter(([, v]) => v)), status: f.status || '', missing: f.missing || '' };
    state.sel.clear(); viewCuration();
  });
  $('#selall').addEventListener('change', (e) => { $$('tbody [data-sel]').forEach((c) => { c.checked = e.target.checked; c.checked ? state.sel.add(+c.dataset.sel) : state.sel.delete(+c.dataset.sel); }); updSel(); });
  main.onchange = (e) => { const c = e.target.closest('[data-sel]'); if (c) { c.checked ? state.sel.add(+c.dataset.sel) : state.sel.delete(+c.dataset.sel); updSel(); } };
  main.onclick = run(async (e) => {
    const t = e.target;
    if (t.dataset.clear) { state.filters = {}; state.sel.clear(); return viewCuration(); }
    if (t.dataset.status !== undefined) { state.filters = { ...f, status: t.dataset.status, missing: '', page: '' }; state.sel.clear(); return viewCuration(); }
    if (t.dataset.missing) { state.filters = { ...f, status: '', missing: f.missing === '1' ? '' : '1', page: '' }; return viewCuration(); }
    if (t.dataset.page) { state.filters = { ...f, page: String((+f.page || 1) + +t.dataset.page) }; return viewCuration(); }
    const testIds = t.dataset.testSel ? [...state.sel] : t.dataset.testPage ? list.channels.map((c) => c.id) : t.closest('[data-test]') ? [+t.closest('[data-test]').dataset.test] : null;
    if (testIds) {
      if (!testIds.length) return toast('Selecione canais na tabela primeiro.', true);
      const tally = {};
      for (let i = 0; i < testIds.length; i += 20) {
        toast(`Testando ${Math.min(i + 20, testIds.length)} de ${testIds.length}…`);
        const r = await api('POST', '/channels/test', { ids: testIds.slice(i, i + 20) });
        for (const x of r.results) tally[x.health] = (tally[x.health] || 0) + 1;
      }
      toast(Object.entries(tally).map(([k, v]) => `${(HEALTH[k] || [k])[0]}: ${v}`).join(' · '));
      return viewCuration(true);
    }
    if (t.dataset.bulk) {
      if (!state.sel.size) return toast('Selecione canais na tabela primeiro.', true);
      const body = { ids: [...state.sel] };
      if (t.dataset.bulk === 'adult1' || t.dataset.bulk === 'adult0') body.adult = t.dataset.bulk === 'adult1'; else body.action = t.dataset.bulk;
      const r = await api('POST', '/channels/bulk', body); toast(`${r.changed} canais alterados. A família vê a mudança em até 2 minutos.`);
      state.sel.clear(); return viewCuration();
    }
    if (t.dataset.bulkall) {
      const { page, ...filter } = f;
      if (!confirm(`${t.dataset.bulkall === 'approve' ? 'Aprovar' : 'Bloquear'} todos os ${list.total} canais deste filtro?`)) return;
      const r = await api('POST', '/channels/bulk', { filter, action: t.dataset.bulkall }); toast(`${r.changed} canais alterados.`);
      return viewCuration();
    }
    const one = t.closest('[data-one]');
    if (one) { await api('PATCH', `/channels/${one.dataset.id}`, { status: one.dataset.one }); toast(STATUS[one.dataset.one]); return viewCuration(true); }
    const ed = t.closest('[data-edit]');
    if (ed) return editChannelDialog(list.channels.find((c) => c.id === +ed.dataset.edit));
  });
}
function channelRow(c) {
  const name = c.name_override || c.name;
  return `<tr>
    <td><input type="checkbox" data-sel="${c.id}" ${state.sel.has(c.id) ? 'checked' : ''} aria-label="Selecionar ${esc(name)}"></td>
    <td class="logo">${(c.logo_override || c.logo) ? `<img src="${esc(c.logo_override || c.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="nologo"></div>'}</td>
    <td><div class="name">${esc(name)} ${c.adult ? '<span class="pill blocked">adulto</span>' : ''} ${c.tags.filter((t) => t !== 'adulto' || !c.adult).map((t) => `<span class="pill tag">${TAGS[t] || esc(t)}</span>`).join(' ')}</div>
      ${c.name_override ? `<div class="orig">na lista: ${esc(c.name)}</div>` : ''}
      <div class="meta">${[c.tvg_id, c.country, c.language].filter(Boolean).map(esc).join(' · ')}${c.duplicates ? ` · <span class="warnbox">${c.duplicates} com mesmo nome/tvg-id</span>` : ''}${c.missing ? ' · <span class="err">fora da lista</span>' : ''}${c.url_override ? ' · link trocado' : ''}</div></td>
    <td>${esc(c.category_name || '—')}</td>
    <td><span class="pill ${c.status}">${STATUS[c.status]}</span></td>
    <td>${healthPill(c)}</td>
    <td class="small muted">${esc(c.source_name)}</td>
    <td class="acts">${c.status !== 'approved' ? `<button class="btn small ok" data-one="approved" data-id="${c.id}">Aprovar</button>` : ''}
      ${c.status !== 'blocked' ? `<button class="btn small" data-one="blocked" data-id="${c.id}">Bloquear</button>` : ''}
      <button class="btn small" data-test="${c.id}">Testar</button>
      <button class="btn small" data-edit="${c.id}">Editar</button></td></tr>`;
}
function editChannelDialog(c) {
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur || '') === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  dialog(`<h3>Editar canal</h3><form class="form">
    <p class="small muted">Deixe em branco para usar o que vem da lista. As correções continuam valendo nas próximas atualizações.</p>
    <label class="f">Nome (na lista: ${esc(c.name)})<input type="text" name="name" maxlength="200" value="${esc(c.name_override || '')}" placeholder="${esc(c.name)}"></label>
    <label class="f">Logo (link da imagem)<input type="url" name="logo" value="${esc(c.logo_override || '')}" placeholder="${esc(c.logo || '')}"></label>
    <label class="f">Categoria<select name="category">${opt('', 'Usar a da lista', '')}${state.cats.map((k) => opt(k.id, k.name, c.category_id)).join('')}</select></label>
    <label class="f">Link de reprodução (só se o da lista estiver errado)<input type="url" name="url" value="${esc(c.url_override || '')}" placeholder="${esc(c.url)}"></label>
    <label class="f">Situação<select name="status">${Object.entries(STATUS).map(([k, v]) => opt(k, v, c.status)).join('')}</select></label>
    <label class="small"><input type="checkbox" name="adult" value="1" ${c.adult ? 'checked' : ''}> Conteúdo adulto (só perfis liberados veem)</label>
    <div class="row"><button class="btn primary" value="ok">Salvar</button><button class="btn" value="cancel" formnovalidate>Cancelar</button></div></form>`,
  async (fd) => {
    const cat = fd.get('category');
    await api('PATCH', `/channels/${c.id}`, {
      name: fd.get('name'), logo: fd.get('logo'), url: fd.get('url'), status: fd.get('status'), adult: fd.get('adult') === '1',
      category: cat && +cat !== c.category_id ? +cat : (cat ? undefined : null),
    });
    toast('Canal salvo'); viewCuration(true);
  });
}

// ------------------------------------------------------------------ Categorias
async function viewCategories() {
  const { categories } = await api('GET', '/categories');
  state.cats = categories;
  main.innerHTML = `<h1>Categorias</h1>
    <p class="muted">Vêm do <code>group-title</code> das listas. Renomeie, ordene (número menor aparece antes), esconda da família ou marque como <b>infantil</b> — o perfil infantil só vê categorias infantis.</p>
    <table><thead><tr><th>Nome</th><th>Ordem</th><th>Canais</th><th>Infantil</th><th>Escondida</th><th></th></tr></thead><tbody>
    ${categories.map((k) => `<tr data-id="${k.id}">
      <td><input type="text" name="name" value="${esc(k.name)}" maxlength="80" aria-label="Nome da categoria"></td>
      <td><input type="number" name="sort" value="${k.sort}" style="width:5rem" aria-label="Ordem"></td>
      <td class="small">${n(k.approved)} aprovados de ${n(k.channels)}</td>
      <td><input type="checkbox" name="kids" ${k.kids ? 'checked' : ''} aria-label="Infantil"></td>
      <td><input type="checkbox" name="hidden" ${k.hidden ? 'checked' : ''} aria-label="Escondida"></td>
      <td><button class="btn small" data-save="${k.id}">Salvar</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Nenhuma categoria ainda.</td></tr>'}
    </tbody></table>`;
  main.onclick = run(async (e) => {
    const b = e.target.closest('[data-save]');
    if (!b) return;
    const tr = b.closest('tr');
    await api('PATCH', `/categories/${b.dataset.save}`, {
      name: $('[name=name]', tr).value, sort: +$('[name=sort]', tr).value, kids: $('[name=kids]', tr).checked, hidden: $('[name=hidden]', tr).checked,
    });
    toast('Categoria salva');
  });
}

// ------------------------------------------------------------------ Guia (XMLTV)
async function viewGuides(quiet) {
  const [{ sources }, { jobs }] = await Promise.all([api('GET', '/epg'), api('GET', '/jobs')]);
  const active = jobs.filter((j) => j.kind === 'epg' && !['done', 'failed'].includes(j.state));
  if (active.length && !ticking) startTicking();
  main.innerHTML = `<div class="row spread"><h1>Guia de programação</h1><button class="btn primary" data-a="add">+ Guia XMLTV</button></div>
    <p class="muted">Opcional. O guia liga os programas aos canais <b>aprovados</b> pelo <code>tvg-id</code> (ou pelo nome). Sem guia cadastrado, o app esconde a aba Guia.
      Prefira guias só do seu país (arquivos menores). Limite: 30 MB.</p>
    <div class="cards">${sources.map((g) => {
      const job = active.find((j) => j.source_id === g.id);
      const st = job ? `<span class="pill run">${JOB_STATE[job.state]}</span>` : !g.active ? '<span class="pill off">desativado</span>' : g.last_status ? `<span class="pill ${g.last_status}">${{ ok: 'ok', failed: 'falhou', warning: 'atenção' }[g.last_status]}</span>` : '<span class="pill run">aguardando</span>';
      return `<div class="card"><h3>${esc(g.name)} ${st}</h3><div class="url">${esc(g.url)}</div>
        <div class="stats"><span>Última atualização: <b>${fmtDate(g.last_import_at)}</b></span><span>Canais com guia: <b>${n(g.channels)}</b></span><span>Programas: <b>${n(g.programmes)}</b></span></div>
        ${g.last_error ? `<div class="${g.last_status === 'failed' ? 'err' : 'warnbox'}">${esc(g.last_error)}</div>` : ''}
        <div class="row"><button class="btn small" data-a="refresh" data-id="${g.id}" ${job ? 'disabled' : ''}>Atualizar agora</button>
          <button class="btn small" data-a="toggle" data-id="${g.id}" data-on="${g.active}">${g.active ? 'Desativar' : 'Ativar'}</button>
          <button class="btn small danger" data-a="del" data-id="${g.id}">Remover</button></div></div>`;
    }).join('') || '<p class="muted">Nenhum guia cadastrado.</p>'}</div>`;
  main.onclick = run(async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const id = b.dataset.id;
    if (b.dataset.a === 'add') {
      return dialog(`<h3>Novo guia XMLTV</h3><form class="form"><label class="f">Nome<input type="text" name="name" required maxlength="80"></label>
        <label class="f">Link do guia (.xml ou .xml.gz)<input type="url" name="url" required></label>
        <div class="row"><button class="btn primary" value="ok">Adicionar</button><button class="btn" value="cancel" formnovalidate>Cancelar</button></div></form>`,
      async (fd) => { await api('POST', '/epg', { name: fd.get('name'), url: fd.get('url') }); toast('Guia adicionado; importando…'); startTicking(); viewGuides(); });
    }
    if (b.dataset.a === 'refresh') { await api('POST', `/epg/${id}/refresh`); startTicking(); return viewGuides(); }
    if (b.dataset.a === 'toggle') { await api('PATCH', `/epg/${id}`, { active: b.dataset.on !== '1' }); return viewGuides(); }
    if (b.dataset.a === 'del') { if (!confirm('Remover este guia e a programação dele?')) return; await api('DELETE', `/epg/${id}`); return viewGuides(); }
  });
}

// ------------------------------------------------------------------ Configurações
async function viewSettings() {
  const s = await api('GET', '/settings');
  state.settings = s;
  main.innerHTML = `<h1>Configurações</h1>
    <h2>Código da casa</h2>
    <p class="muted">${s.code_set ? 'Definido. Cada aparelho digita uma vez.' : '<span class="err">Ainda não definido: os aparelhos não conseguem abrir o catálogo.</span>'}
      Trocar o código desconecta todos os aparelhos (eles pedem o código novo).</p>
    <form class="form" id="code"><label class="f">Novo código (6 a 8 números)<input type="password" name="code" inputmode="numeric" pattern="\\d{6,8}" required autocomplete="new-password"></label>
      <div><button class="btn primary">${s.code_set ? 'Trocar código' : 'Definir código'}</button></div></form>
    <h2>Atualização automática</h2>
    <form class="form" id="hours">
      <label class="f">Listas M3U: a cada (horas)<input type="number" name="update_hours" min="1" max="168" value="${s.update_hours}"></label>
      <label class="f">Guias XMLTV: a cada (horas)<input type="number" name="epg_update_hours" min="1" max="72" value="${s.epg_update_hours}"></label>
      <div><button class="btn">Salvar</button></div></form>
    <h2>Catálogo publicado</h2>
    <p class="muted">Versão ${s.catalog_version} com ${n(s.published_count)} canais, publicada em ${fmtDate(s.last_publish_at)}.
      ${s.catalog_dirty ? '<span class="warnbox">Há mudanças esperando publicação (o servidor publica sozinho em até 2 minutos).</span>' : ''}</p>
    <div class="row"><button class="btn primary" id="publish">Publicar agora</button></div>
    <h2>Administradores</h2>
    <p class="muted">Quem pode entrar neste painel. Os e-mails também precisam estar liberados na regra do Cloudflare Access.</p>
    <ul>${s.admin_seed.map((e) => `<li>${esc(e)} <span class="muted small">(definido no segredo ADMIN_EMAILS)</span></li>`).join('')}
      ${s.admins.map((a) => `<li>${esc(a.email)} <button class="btn small danger" data-rmadmin="${esc(a.email)}">Remover</button></li>`).join('')}</ul>
    <form class="form" id="addadmin"><label class="f">E-mail<input type="email" name="email" required></label><div><button class="btn">Adicionar administrador</button></div></form>`;
  $('#code').addEventListener('submit', run(async (e) => {
    e.preventDefault();
    const code = new FormData(e.target).get('code');
    if (s.code_set && !confirm('Trocar o código desconecta todos os aparelhos da casa. Continuar?')) return;
    await api('PUT', '/settings', { house_code: code }); toast('Código salvo'); viewSettings();
  }));
  $('#hours').addEventListener('submit', run(async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('PUT', '/settings', { update_hours: +fd.get('update_hours'), epg_update_hours: +fd.get('epg_update_hours') }); toast('Salvo');
  }));
  $('#publish').addEventListener('click', run(async () => { const r = await api('POST', '/publish'); toast(`Publicado: ${r.count} canais`); viewSettings(); }));
  $('#addadmin').addEventListener('submit', run(async (e) => { e.preventDefault(); await api('POST', '/admins', { email: new FormData(e.target).get('email') }); toast('Administrador adicionado'); viewSettings(); }));
  main.onclick = run(async (e) => {
    const b = e.target.closest('[data-rmadmin]');
    if (!b || !confirm('Remover ' + b.dataset.rmadmin + '?')) return;
    await api('DELETE', '/admins/' + encodeURIComponent(b.dataset.rmadmin)); viewSettings();
  });
}

// ------------------------------------------------------------------ Registro
async function viewLog() {
  const [{ log }, { jobs }] = await Promise.all([api('GET', '/log'), api('GET', '/jobs')]);
  main.innerHTML = `<h1>Registro</h1><h2>Importações recentes</h2>
    <table><thead><tr><th>Quando</th><th>Fonte</th><th>Tipo</th><th>Motivo</th><th>Situação</th><th>Resultado</th></tr></thead><tbody>
    ${jobs.map((j) => `<tr><td class="small">${fmtDate(j.created_at)}</td><td>${esc(j.source_name || '(removida)')}</td><td>${j.kind === 'epg' ? 'guia' : 'lista'}</td>
      <td class="small">${esc(j.reason || '')}</td><td><span class="pill ${j.state === 'done' ? 'ok' : j.state === 'failed' ? 'failed' : 'run'}">${JOB_STATE[j.state]}</span></td>
      <td class="small">${j.error ? `<span class="err">${esc(j.error)}</span>` : j.stats ? esc(j.kind === 'epg' ? `${j.stats.channels || 0} canais, ${j.stats.programmes || 0} programas` : `${j.stats.valid || 0} válidos, ${j.stats.added || 0} novos, ${j.stats.changed || 0} mudaram, ${j.stats.removed || 0} saíram`) + (j.stats.warning ? ' — ' + esc(j.stats.warning) : '') : ''}</td></tr>`).join('')}
    </tbody></table>
    <h2>Ações do administrador</h2>
    <table><thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Detalhe</th></tr></thead><tbody>
    ${log.map((l) => `<tr><td class="small">${fmtDate(l.at)}</td><td class="small">${esc(l.actor || '')}</td><td>${esc(l.action)}</td><td class="small muted">${esc(l.detail || '')}</td></tr>`).join('')}
    </tbody></table>`;
  main.onclick = null;
}

// ------------------------------------------------------------------ rotas
const state = { filters: null, sel: null, cats: null, srcs: null, settings: null };
const VIEWS = { fontes: viewSources, curadoria: viewCuration, categorias: viewCategories, guia: viewGuides, config: viewSettings, registro: viewLog };
let currentView = 'fontes';
function refreshCurrent(quiet) {
  if (!quiet) return;
  if (currentView === 'fontes') viewSources(true).catch(() => {});
  else if (currentView === 'guia') viewGuides(true).catch(() => {});
}
async function route() {
  const name = (location.hash || '#fontes').slice(1);
  currentView = VIEWS[name] ? name : 'fontes';
  $$('#tabs a').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === '#' + currentView));
  if (currentView === 'curadoria') state.cats = state.srcs = null;
  main.onclick = null; main.onchange = null;
  try { await VIEWS[currentView](); } catch (e) { main.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
window.addEventListener('hashchange', route);

(async function boot() {
  try {
    const me = await api('GET', '/me');
    $('#who').textContent = me.email;
    state.settings = await api('GET', '/settings');
    if (!state.settings.code_set) showBanner('Defina o <a href="#config">código da casa</a> para os aparelhos conseguirem abrir o catálogo.', true);
    else hideBanner();
  } catch (e) {
    main.innerHTML = `<h1>Área do administrador</h1><p class="err">${esc(e.message)}</p>`;
    return;
  }
  route();
})();
