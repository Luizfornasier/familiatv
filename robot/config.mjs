// Ajustes do robô do FamiliaTV. Edite aqui para mudar o que entra no catálogo.

export default {
  // ---------- TV ao vivo (iptv-org) ----------
  live: {
    // Países cujos canais entram no catálogo (código de 2 letras).
    countries: ['BR'],
    // Canais de outros países que transmitem em português também entram.
    languages: ['por'],
    // Quanto tempo esperar cada canal responder no teste (ms).
    testTimeout: 9000,
    // Quantos canais testar ao mesmo tempo.
    concurrency: 12,
    // Categorias que aparecem no perfil infantil.
    kidsCategories: ['kids', 'animation', 'family', 'education'],
  },

  // ---------- Lives oficiais no YouTube ----------
  // Emissoras que transmitem ao vivo no próprio canal do YouTube.
  // channelId: o código que começa com "UC" (no YouTube: canal → Sobre → Compartilhar canal → Copiar ID do canal).
  // id: se for igual ao id de um canal do iptv-org (ex.: 'TVCultura.br'), a live vira um link extra desse canal.
  // Exemplo (tire as barras // para ativar):
  // { id: 'MinhaEmissora.yt', name: 'Minha Emissora', channelId: 'UCxxxxxxxxxxxxxxxxxxxxxx', categories: ['news'], country: 'BR', logo: null },
  youtube: [
  ],

  // ---------- Filmes e séries (Internet Archive) ----------
  // type: 'movie' vira filme; 'series' agrupa episódios em séries.
  // max: quantos itens (os mais assistidos) pegar de cada coleção.
  // kids: true = aparece no perfil infantil.
  collections: [
    { id: 'feature_films', label: 'Filmes clássicos', type: 'movie', max: 150 },
    { id: 'film_noir', label: 'Filme noir', type: 'movie', max: 60 },
    { id: 'SciFi_Horror', label: 'Ficção científica e terror', type: 'movie', max: 80 },
    { id: 'silent_films', label: 'Cinema mudo', type: 'movie', max: 50 },
    { id: 'comedy_films', label: 'Comédias', type: 'movie', max: 50 },
    { id: 'classic_cartoons', label: 'Desenhos clássicos', type: 'movie', max: 80, kids: true },
    { id: 'classic_tv', label: 'Séries clássicas', type: 'series', max: 300 },
  ],

  // Busca extra por filmes em português dentro das coleções acima.
  portugueseRow: { label: 'Em português', max: 60 },

  // Rever os dados de um filme a cada N dias (o resto vem do cache).
  metadataRefreshDays: 30,
  archiveConcurrency: 6,

  // ---------- TMDB (gênero, sinopse em português, elenco, capas) ----------
  tmdb: {
    // Consultas por execução (cada filme usa 2). O resultado fica guardado.
    requestsPerRun: 500,
    // Tentar de novo um título não encontrado depois de N dias.
    retryDays: 60,
    // Gêneros do TMDB que aparecem no perfil infantil.
    kidsGenres: ['Animação', 'Família'],
  },

  // ---------- Guia de programação ----------
  epg: {
    // Horas de programação guardadas a partir de agora.
    hours: 24,
  },

  // ---------- Legendas ----------
  subtitles: {
    openSubtitlesDownloads: 10,
    openSubtitlesSearches: 60,
    retryDays: 30,
    machineTranslationsPerRun: 3,
  },
};
