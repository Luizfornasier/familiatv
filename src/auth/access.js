// Área do administrador: o Cloudflare Access faz o login (código por e-mail) e o Worker confere o JWT.
import { HttpError } from '../lib/http.js';

const dec = new TextDecoder();
function b64uBytes(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const trimSlash = (s) => String(s || '').trim().replace(/\/+$/, '');

// chaves públicas do Access, guardadas por alguns minutos
const jwksCache = { url: null, at: 0, keys: null };
async function defaultFetchJwks(teamDomain) {
  const url = teamDomain + '/cdn-cgi/access/certs';
  if (jwksCache.url === url && Date.now() - jwksCache.at < 10 * 60 * 1000) return jwksCache.keys;
  const res = await fetch(url);
  if (!res.ok) throw new Error('não deu para ler as chaves do Access (HTTP ' + res.status + ')');
  const keys = await res.json();
  Object.assign(jwksCache, { url, at: Date.now(), keys });
  return keys;
}

/**
 * Confere assinatura (RS256), audiência, emissor e validade do JWT do Access.
 * @returns {Promise<{email: string}|null>}
 */
export async function verifyAccessJwt(token, { teamDomain, aud, fetchJwks = defaultFetchJwks }) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const header = JSON.parse(dec.decode(b64uBytes(parts[0])));
    const claims = JSON.parse(dec.decode(b64uBytes(parts[1])));
    if (header.alg !== 'RS256') return null;
    teamDomain = trimSlash(teamDomain);
    const jwks = await fetchJwks(teamDomain);
    const jwk = (jwks.keys || []).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64uBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
    if (!ok) return null;
    const now = Math.floor(Date.now() / 1000);
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.includes(aud)) return null;
    if (trimSlash(claims.iss) !== teamDomain) return null;
    if (!claims.exp || claims.exp < now - 30) return null;
    if (claims.nbf && claims.nbf > now + 30) return null;
    if (!claims.email) return null;
    return { email: String(claims.email).toLowerCase() };
  } catch {
    return null;
  }
}

async function isAdminEmail(env, email) {
  const seed = String(env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (seed.includes(email)) return true;
  const row = await env.DB.prepare('SELECT 1 AS ok FROM admins WHERE lower(email) = ?').bind(email).first();
  if (row) return true;
  // primeira entrada: sem ADMIN_EMAILS e sem ninguém cadastrado, quem passou pelo Access (política só com o seu
  // e-mail) vira o primeiro administrador. Depois disso, só quem estiver na lista.
  if (!seed.length) {
    const r = await env.DB.prepare('INSERT INTO admins (email) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM admins)').bind(email).run();
    return r.meta.changes === 1;
  }
  return false;
}

/**
 * Libera o pedido para o administrador ou lança o erro certo.
 * @returns {Promise<{email: string}>}
 */
export async function requireAdmin(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers.get('x-ftv-admin') !== '1') {
    throw new HttpError(403, 'Pedido recusado (falta o cabeçalho do painel).');
  }
  // desenvolvimento local, nunca em produção
  if (env.ENVIRONMENT === 'development' && env.DEV_ADMIN_EMAIL) return { email: String(env.DEV_ADMIN_EMAIL).toLowerCase() };

  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    throw new HttpError(503, 'A área do administrador ainda não foi configurada (Cloudflare Access).');
  }
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) throw new HttpError(401, 'Entre pelo Cloudflare Access para usar o painel.');
  const who = await verifyAccessJwt(token, { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD });
  if (!who) throw new HttpError(401, 'Sessão do Access inválida ou vencida. Entre de novo.');
  if (!(await isAdminEmail(env, who.email))) throw new HttpError(403, 'Este e-mail não é administrador da FamiliaTV.');
  return who;
}
