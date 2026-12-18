// Código da casa: cada aparelho digita uma vez e recebe um token assinado.
import { hmacHex, safeEqual, signToken, verifyToken } from '../lib/crypto.js';
import { getSettings, setSettingStmt, getSetting } from '../lib/settings.js';
import { HttpError } from '../lib/http.js';

const MAX_FAILS = 10;
const WINDOW_S = 15 * 60;

export const CODE_RE = /^\d{6,8}$/;

/**
 * Segredo que assina os tokens: o SESSION_SECRET configurado, ou um segredo aleatório criado uma vez e guardado no D1
 * (assim ninguém precisa criar nem digitar segredo na implantação).
 */
export async function sessionSecret(env) {
  if (env.SESSION_SECRET && String(env.SESSION_SECRET).length >= 32) return env.SESSION_SECRET;
  let s = await getSetting(env, 'session_secret');
  if (s) return s;
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  // INSERT OR IGNORE: se duas execuções criarem ao mesmo tempo, vale o primeiro
  await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('session_secret', ?)").bind(btoa(bin)).run();
  return getSetting(env, 'session_secret');
}

/** Define (ou troca) o código da casa. Trocar desconecta todos os aparelhos. */
export async function setHouseCode(env, code) {
  code = String(code == null ? '' : code).trim();
  if (!CODE_RE.test(code)) throw new HttpError(400, 'O código da casa precisa ter de 6 a 8 números.');
  const secret = await sessionSecret(env);
  const s = await getSettings(env, ['code_version']);
  const version = (+s.code_version || 0) + 1;
  await env.DB.batch([
    setSettingStmt(env, 'code_hash', await hmacHex(secret, 'code:' + code)),
    setSettingStmt(env, 'code_version', version),
    env.DB.prepare('DELETE FROM login_attempts'),
  ]);
  return version;
}

export async function houseCodeIsSet(env) {
  const s = await getSettings(env, ['code_hash']);
  return !!s.code_hash;
}

/** Confere o código e devolve {token} ou {status, error}. */
export async function loginDevice(env, code, ip) {
  const s = await getSettings(env, ['code_hash', 'code_version']);
  if (!s.code_hash) return { status: 503, error: 'O código da casa ainda não foi definido. Peça ao administrador para criar no painel.' };

  const secret = await sessionSecret(env);
  const now = Math.floor(Date.now() / 1000);
  const ipKey = await hmacHex(secret, 'ip:' + ip); // não guarda o IP em texto
  const att = await env.DB.prepare('SELECT count, window_start FROM login_attempts WHERE ip = ?').bind(ipKey).first();
  const fresh = att && now - att.window_start < WINDOW_S;
  if (fresh && att.count >= MAX_FAILS) {
    return { status: 429, error: 'Muitas tentativas erradas. Espere 15 minutos e tente de novo.' };
  }

  const given = await hmacHex(secret, 'code:' + String(code == null ? '' : code).trim());
  if (!safeEqual(given, s.code_hash)) {
    if (fresh) await env.DB.prepare('UPDATE login_attempts SET count = count + 1 WHERE ip = ?').bind(ipKey).run();
    else {
      await env.DB.prepare('INSERT INTO login_attempts (ip, count, window_start) VALUES (?, 1, ?) ON CONFLICT(ip) DO UPDATE SET count = 1, window_start = excluded.window_start')
        .bind(ipKey, now).run();
    }
    return { status: 401, error: 'Código errado.' };
  }
  if (att) await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ipKey).run();
  return { token: await signToken(secret, { v: +s.code_version || 1, iat: now }) };
}

/** Lança 401 se o pedido não trouxer um token válido para o código atual. */
export async function requireDevice(request, env) {
  const auth = request.headers.get('authorization') || '';
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  const payload = m ? await verifyToken(await sessionSecret(env), m[1]) : null;
  if (!payload) throw new HttpError(401, 'Este aparelho precisa do código da casa.');
  const s = await getSettings(env, ['code_version']);
  if (String(payload.v) !== String(+s.code_version || 1)) throw new HttpError(401, 'O código da casa mudou. Digite o código novo.');
  return payload;
}
