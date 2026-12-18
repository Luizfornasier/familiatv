// Validação dos links cadastrados pelo administrador (evita SSRF) e máscara para os registros.

function privateIPv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [+m[1], +m[2]];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** @returns {{ok: true, url: string}|{ok: false, reason: string}} */
export function checkPublicUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return { ok: false, reason: 'link inválido' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'o link precisa começar com http:// ou https://' };
  if (u.username || u.password) return { ok: false, reason: 'link com usuário e senha antes do endereço não é aceito' };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') ||
    host.endsWith('.lan') || host.endsWith('.home') || !host.includes('.') && !host.includes(':')) {
    return { ok: false, reason: 'endereço local não é aceito' };
  }
  if (host.includes(':')) return { ok: false, reason: 'endereço IPv6 direto não é aceito' };
  if (privateIPv4(host)) return { ok: false, reason: 'endereço de rede privada não é aceito' };
  return { ok: true, url: u.toString() };
}

/** "https://x.com/get.php/usuario/senha?x=1" → "https://x.com/get.php/…" (não expõe tokens nos registros). */
export function maskUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return '(link inválido)'; }
  const segs = u.pathname.split('/').filter(Boolean);
  let out = u.origin + (segs.length ? '/' + segs[0] : '/');
  if (segs.length > 1) out += '/…';
  else if (u.search) out += '?…';
  return out;
}
