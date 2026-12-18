// Leitura de guias XMLTV em pedaços: devolve os elementos completos e guarda o resto para o próximo pedaço.

export function xmlText(s = '') {
  return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&').trim();
}

/** "20261218063000 -0300" → segundos Unix (UTC). */
export function xmltvTime(v = '') {
  const m = String(v).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/);
  if (!m) return null;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  let off = 0;
  if (m[7]) off = (m[7][0] === '-' ? -1 : 1) * (+m[7].slice(1, 3) * 60 + +m[7].slice(3)) * 60000;
  return Math.round((utc - off) / 1000);
}

const attr = (attrs, name) => {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`)) || attrs.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`));
  return m ? xmlText(m[1]) : '';
};

const MAX_REST = 256 * 1024;

/**
 * @param {string} text pedaço (com o resto do pedaço anterior na frente)
 * @param {{from:number, to:number}} win janela de tempo (segundos)
 * @returns {{channels:{id:string,names:string[]}[], programmes:{ch:string,s:number,e:number,t:string,d?:string}[], rest:string}}
 */
export function parseXmltvChunk(text, win) {
  const channels = [], programmes = [];
  const re = /<(channel|programme)\b([^>]*)>([\s\S]*?)<\/\1\s*>/g;
  let m, lastEnd = 0;
  while ((m = re.exec(text))) {
    lastEnd = re.lastIndex;
    if (m[1] === 'channel') {
      const id = attr(m[2], 'id');
      if (!id) continue;
      const names = [];
      const nr = /<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g;
      let n;
      while ((n = nr.exec(m[3]))) names.push(xmlText(n[1]));
      channels.push({ id, names });
    } else {
      const s = xmltvTime(attr(m[2], 'start')), e = xmltvTime(attr(m[2], 'stop'));
      if (!s || !e || e <= win.from || s >= win.to) continue;
      const ch = attr(m[2], 'channel');
      const title = (m[3].match(/<title\b[^>]*>([\s\S]*?)<\/title>/) || [])[1];
      if (!ch || !title) continue;
      const p = { ch, s, e, t: xmlText(title).slice(0, 160) };
      const desc = (m[3].match(/<desc\b[^>]*>([\s\S]*?)<\/desc>/) || [])[1];
      if (desc) p.d = xmlText(desc).slice(0, 240);
      programmes.push(p);
    }
  }
  let rest = text.slice(lastEnd);
  // começa no próximo elemento que interessa (descarta cabeçalho e lixo entre elementos)
  const next = rest.search(/<(channel|programme)\b/);
  rest = next === -1 ? rest.slice(-64) : rest.slice(next);
  if (rest.length > MAX_REST) rest = '';
  return { channels, programmes, rest };
}
