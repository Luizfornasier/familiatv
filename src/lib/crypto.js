// HMAC, tokens assinados e resumo rápido (FNV-1a). Funciona no Worker e no Node (WebCrypto).

const enc = new TextEncoder();

function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function b64url(str) {
  const bytes = enc.encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

const keyCache = new Map();
async function hmacKey(secret) {
  if (!secret || secret.length < 32) throw new Error('SESSION_SECRET ausente ou curto (mínimo 32 caracteres).');
  if (!keyCache.has(secret)) {
    keyCache.set(secret, await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']));
  }
  return keyCache.get(secret);
}

export async function hmacHex(secret, text) {
  return toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(text)));
}

/** Compara dois textos sem revelar pelo tempo onde diferem. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signToken(secret, payload) {
  const body = b64url(JSON.stringify(payload));
  return body + '.' + (await hmacHex(secret, 'token:' + body));
}

export async function verifyToken(secret, token) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const dot = token.indexOf('.');
  if (dot < 1) return null;
  const body = token.slice(0, dot), sig = token.slice(dot + 1);
  if (!safeEqual(sig, await hmacHex(secret, 'token:' + body))) return null;
  try { return JSON.parse(unb64url(body)); } catch { return null; }
}

/** FNV-1a de 32 bits em hexadecimal: resumo barato para detectar mudanças. */
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
