// Respostas JSON da API, com cabeçalhos de segurança e sem cache.

const BASE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...BASE_HEADERS, ...headers } });
}

export function fail(status, message, extra = {}) {
  return json({ error: message, ...extra }, status);
}

/** Erro com status HTTP, convertido em resposta pelo roteador. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Lê o corpo JSON com limite de tamanho. */
export async function readJson(request, maxBytes = 64 * 1024) {
  const len = +(request.headers.get('content-length') || 0);
  if (len > maxBytes) throw new HttpError(413, 'Conteúdo grande demais.');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Conteúdo grande demais.');
  if (!text) return {};
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not object');
    return data;
  } catch {
    throw new HttpError(400, 'JSON inválido.');
  }
}

/** IP de quem chamou (cabeçalho da Cloudflare). */
export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'local';
}
