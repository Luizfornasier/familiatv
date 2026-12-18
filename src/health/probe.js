// Teste de saúde de um canal: baixa só o começo da playlist (nunca o vídeo) e traduz a resposta num código.
import { checkPublicUrl } from '../lib/urls.js';

export const HEALTH_CODES = ['ok', 'http', 'login', 'forbidden', 'expired', 'notfound', 'down', 'cors', 'timeout', 'format'];
export const PROBE_TIMEOUT_MS = 8000;
const HEAD_BYTES = 2048;

// Parâmetros e trechos típicos de links assinados (que vencem com o tempo).
const SIGNED_QUERY = /[?&](token|tok|auth|key|sig|signature|hdnts|hdnea|expires|expiry|exp|wmsauthsign|md5|hash|policy|key-pair-id|validto)=/i;
const JWT_IN_URL = /eyJ[\w-]{6,}\.eyJ[\w-]{2,}/;
const MEDIA_TYPE = /mpegurl|^video\/|^audio\/|octet-stream|dash\+xml|mp2t/i;

function signedUrl(url) { return SIGNED_QUERY.test(url) || JWT_IN_URL.test(url); }

function corsAllows(acao, origin) {
  const v = String(acao || '').trim();
  if (!v) return false;
  if (v === '*') return true;
  return !origin || v.toLowerCase() === String(origin).toLowerCase();
}

/**
 * Traduz o resultado de um teste num código de saúde. Função pura.
 * @param {{url: string, origin?: string, status?: number, acao?: string|null, contentType?: string, head?: string, error?: 'timeout'|'network'}} p
 * @returns {{code: string, detail: string}}
 */
export function classifyProbe(p) {
  if (/^http:\/\//i.test(p.url)) return { code: 'http', detail: 'link sem https' };
  if (p.error === 'timeout') return { code: 'timeout', detail: `sem resposta em ${PROBE_TIMEOUT_MS / 1000} s` };
  if (p.error) return { code: 'down', detail: 'erro de conexão' };
  const s = p.status | 0;
  if (s === 410) return { code: 'expired', detail: 'HTTP 410' };
  if ((s === 401 || s === 403) && signedUrl(p.url)) return { code: 'expired', detail: `HTTP ${s} em link assinado` };
  if (s === 401) return { code: 'login', detail: 'HTTP 401' };
  if (s === 403) return { code: 'forbidden', detail: 'HTTP 403' };
  if (s === 404) return { code: 'notfound', detail: 'HTTP 404' };
  if (s < 200 || s >= 300) return { code: 'down', detail: `HTTP ${s}` };
  const head = String(p.head || '').replace(/^[\uFEFF\s]+/, '');
  const ct = String(p.contentType || '').trim();
  if (!head.startsWith('#EXTM3U') && !MEDIA_TYPE.test(ct)) return { code: 'format', detail: ct ? `conteúdo ${ct.split(';')[0]}` : 'não é playlist' };
  if (!corsAllows(p.acao, p.origin)) return { code: 'cors', detail: p.acao ? `liberado só para ${String(p.acao).slice(0, 80)}` : 'sem Access-Control-Allow-Origin' };
  return { code: 'ok', detail: `HTTP ${s}` };
}

async function readHead(res) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = []; let n = 0;
  try {
    while (n < HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); n += value.length;
    }
  } finally {
    try { await reader.cancel(); } catch { /* já terminou */ }
  }
  const all = new Uint8Array(Math.min(n, HEAD_BYTES));
  let off = 0;
  for (const c of chunks) { const part = c.subarray(0, all.length - off); all.set(part, off); off += part.length; if (off >= all.length) break; }
  return new TextDecoder('utf-8', { fatal: false }).decode(all);
}

/** Testa um link. Nunca lança: erros viram código. */
export async function probeUrl(url, origin, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  if (/^http:\/\//i.test(String(url))) return classifyProbe({ url, origin });
  const chk = checkPublicUrl(url);
  if (!chk.ok) return { code: 'down', detail: 'link recusado: ' + chk.reason };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(chk.url, {
      method: 'GET', redirect: 'follow', signal: ctl.signal,
      headers: { origin: origin || 'https://familiatv.invalid', accept: '*/*' },
    });
    const head = res.ok ? await readHead(res) : (res.body ? (res.body.cancel().catch(() => {}), '') : '');
    return classifyProbe({
      url: chk.url, origin, status: res.status, head,
      acao: res.headers.get('access-control-allow-origin'), contentType: res.headers.get('content-type') || '',
    });
  } catch (err) {
    return classifyProbe({ url: chk.url, origin, error: ctl.signal.aborted ? 'timeout' : 'network' });
  } finally {
    clearTimeout(timer);
  }
}
