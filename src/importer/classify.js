// Etiquetas auxiliares para a curadoria. São só sugestões: nada é bloqueado automaticamente.

const ADULT = /\b(xxx|porn\w*|p0rn|erotic\w*|er[oó]tic\w*|hentai|brazzers|playboy|penthouse|hustler|private ?tv|redlight|dorcel|vivid|sexy ?hot|sex|adult(?:o|os|s)?|\+ ?18|18 ?\+)(?!\s*swim)\b/i;

// marcas de TV por assinatura (vieram do filtro antigo do robô); "=" na frente = só o nome exato
const PAY_TV = [
  'HBO', 'Cinemax', 'Telecine', 'SporTV', 'Premiere', 'Combate', 'ESPN', 'Fox', 'FX', 'TNT', 'Warner', 'AXN',
  'Sony Channel', 'Sony Movies', '=Space', 'TBS', 'TCM', 'Studio Universal', 'Universal TV', 'USA Network',
  'Discovery', 'Animal Planet', 'Investigation Discovery', 'TLC', 'HGTV', 'Food Network', 'History', 'A&E',
  'AMC', 'Lifetime', 'E!', 'Film & Arts', 'Eurochannel', 'Cinecanal', 'Disney', 'Cartoon Network', 'Cartoonito',
  'Tooncast', 'Nickelodeon', 'Nick Jr', 'DreamWorks Channel', 'Comedy Central', 'GloboNews', 'Globoplay Novelas',
  'Band Sports', 'BandNews', 'Arte 1', 'Eurosport', 'Paramount Network', 'Megapix', 'Canal Brasil', 'Multishow',
  '=GNT', '=Viva', '=Canal Viva', 'Gloob', '=Off', '=Canal Off', '=Bis', 'Curta!', 'Sexy Hot', 'Playboy', 'Venus',
  'Brazzers', 'Penthouse', 'Hustler', 'Dorcel', 'Private TV', 'Redlight', 'Vivid', 'Babestation',
];
// canais grátis com nome parecido com marca paga
const FREE_NAMES = ['fox weather', 'livenow from fox', 'fox live now', 'pluto'];

const PAY_RE = PAY_TV.filter((x) => x.charAt(0) !== '=').map((x) => {
  const esc = x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`);
});
const PAY_EXACT = PAY_TV.filter((x) => x.charAt(0) === '=').map((x) => x.slice(1).toLowerCase());

export function isAdultName(name, group) {
  return ADULT.test(`${name || ''} | ${group || ''}`);
}

export function looksPayTv(name) {
  const low = String(name || '').toLowerCase().trim();
  if (FREE_NAMES.some((x) => low.includes(x))) return false;
  if (PAY_EXACT.includes(low)) return true;
  const padded = ` ${low} `;
  return PAY_RE.some((re) => re.test(padded));
}

/** @returns {string[]} dentre 'adulto', 'tv-paga', 'http' */
export function suggestTags(entry) {
  const tags = [];
  if (isAdultName(entry.name, entry.group)) tags.push('adulto');
  if (looksPayTv(entry.name)) tags.push('tv-paga');
  if (/^http:\/\//i.test(entry.url || '')) tags.push('http');
  return tags;
}
