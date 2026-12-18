// Ajustes do robô do FamiliaTV. Edite aqui para mudar o que entra no catálogo.

export default {
  // ---------- TV ao vivo (iptv-org) ----------
  live: {
    // 'all' = a lista mundial inteira do iptv-org (a mesma do index.m3u).
    // Para limitar, use uma lista de países: ['BR', 'PT'].
    countries: 'all',
    // Países que aparecem primeiro, são testados todo dia e recebem guia de programação.
    priorityCountries: ['BR', 'PT'],
    // Com uma lista de países, canais de fora que transmitem em português também entram.
    languages: ['por'],
    // Teste dos links: tempo de espera de cada um (ms), quantos ao mesmo tempo e tempo total por execução.
    testTimeout: 7000,
    concurrency: 40,
    testBudgetMinutes: 18,
    // Links de fora dos países prioritários são testados de novo a cada N dias.
    retestDays: 3,
    // Outras listas M3U somadas ao iptv-org. A Free-TV só aceita canais gratuitos (abertos ou grátis oficiais).
    // usado só se fontes.json (na raiz) não existir; as fontes agora são mantidas pela tela Fontes do app
    extraPlaylists: [
      { name: 'Free-TV', url: 'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8' },
    ],
    // Categorias que aparecem no perfil infantil.
    kidsCategories: ['kids', 'animation', 'family', 'education'],
    // Marcas de TV por assinatura: ficam de fora (a lista do iptv-org traz retransmissões sem licença delas).
    // Canais com "Pluto TV" no nome são gratuitos e oficiais, e nunca são cortados por esta lista.
    // Para tirar mais algum canal, acrescente a marca aqui. Com "=" na frente, só o nome exato é cortado.
    excludeNames: [
      'HBO', 'Cinemax', 'Telecine', 'SporTV', 'Premiere', 'Combate', 'ESPN', 'Fox', 'FX ', 'TNT', 'Warner', 'AXN',
      'Sony Channel', 'Sony Movies', '=Space', 'TBS', 'TCM', 'Studio Universal', 'Universal TV', 'USA Network',
      'Discovery', 'Animal Planet', 'Investigation Discovery', 'TLC', 'HGTV', 'Food Network', 'History', 'A&E',
      'AMC', 'Lifetime', 'E! ', 'Film & Arts', 'Eurochannel', 'Cinecanal', 'Disney', 'Cartoon Network', 'Cartoonito',
      'Tooncast', 'Nickelodeon', 'Nick Jr', 'DreamWorks Channel', 'Comedy Central Brasil', 'Comedy Central Latin America',
      'GloboNews', 'Globoplay Novelas', 'Band Sports', 'BandNews', 'Arte 1', 'Eurosport', 'Paramount Network',
      'Megapix', 'Canal Brasil', 'Multishow', '=GNT', '=Viva', '=Canal Viva', 'Gloob', '=Off', '=Canal Off', '=Bis', 'Curta!', 'Smithsonian Channel Latin',
      // (as exceções ficam em allowNames, logo abaixo)
      // marcas pagas de conteúdo adulto (o adulto grátis vai para a categoria Adulto, só em perfis liberados)
      'Sexy Hot', 'Playboy', 'Venus', 'Brazzers', 'Penthouse', 'Hustler', 'Dorcel', 'Private TV', 'Redlight', 'Vivid', 'Babestation',
    ],
    // canais grátis cujo nome parece marca paga: nunca são cortados pelo filtro de TV paga
    // (descobertos pelo registro "Ver cortados" da tela Fontes; acrescente aqui quando achar outro)
    allowNames: ['Fox Weather', 'LiveNOW from FOX', 'FOX Live Now', 'TBSテレビ'],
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
    // query: busca própria em vez da coleção inteira (para recortes como gênero)
    { id: 'film_noir', label: 'Filme noir', type: 'movie', max: 60, query: 'collection:(feature_films OR film_noir) AND subject:(noir)' },
    { id: 'SciFi_Horror', label: 'Ficção científica e terror', type: 'movie', max: 80 },
    { id: 'silent_films', label: 'Cinema mudo', type: 'movie', max: 50 },
    { id: 'comedy_films', label: 'Comédias', type: 'movie', max: 50, query: 'collection:(feature_films OR comedy_films) AND subject:(comedy)' },
    { id: 'classic_cartoons', label: 'Desenhos clássicos', type: 'movie', max: 80, kids: true },
    { id: 'classic_tv', label: 'Séries clássicas', type: 'series', max: 300 },
    // filmes vindos do Wikidata (a base do WikiFlix); não é uma coleção do Archive
    { id: 'wikidata', label: 'WikiFlix: clássicos livres', type: 'movie', virtual: true },
  ],

  // ---------- Wikidata / WikiFlix ----------
  // Filmes com vídeo no Wikimedia Commons ou no Archive, marcados como domínio público ou licença livre.
  wikidata: {
    enabled: true,
    // Lotes de 50 fichas (título em português, gêneros) atualizados por execução.
    labelBatchesPerRun: 120,
    // Filmes do Commons cuja legenda em português é procurada por execução.
    subtitleLookupsPerRun: 300,
  },
  // Itens do Archive com dados baixados por execução (o resto vem nos dias seguintes).
  archiveFetchPerRun: 1500,

  // Busca extra por títulos marcados como português. Desligada: no Archive ela traz quase só
  // envios de usuários com filmes e séries protegidos (dublagens recentes, novelas, séries dos anos 80).
  portugueseRow: null,

  // Regra de domínio público (Lei 9.610/98, art. 44): obra audiovisual fica livre 70 anos
  // depois de 1º de janeiro do ano seguinte ao lançamento. Em 2026, entra o que saiu até 1955.
  // Título sem ano conhecido fica de fora (o ano do TMDB é usado quando houver).
  publicDomainYears: 70,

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
