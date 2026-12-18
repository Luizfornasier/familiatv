# FamiliaTV

Player de TV ao vivo da casa, com **catálogo centralizado**: o administrador cadastra as listas M3U (e, se quiser, guias
XMLTV), aprova canal por canal, e todos os aparelhos da casa — TV box, PC e celular — veem o mesmo catálogo.

- **Só reprodutor.** A FamiliaTV organiza os links e toca. O vídeo vai **direto da origem para o aparelho**: nada de vídeo
  passa pelos servidores da FamiliaTV, nada é guardado, convertido ou retransmitido.
- **Só o que o administrador cadastrou e aprovou.** Nenhuma busca automática em repositórios ou catálogos externos.
  Canal novo entra como *pendente*; só aparece para a família depois de aprovado.
- **Sem cadastro para a família.** Cada aparelho digita uma vez o **código da casa**. Perfis, favoritos e histórico ficam
  no próprio aparelho, com PIN para perfil infantil e conteúdo adulto.
- **Custo zero.** Tudo no plano grátis da Cloudflare: Workers (app + API), D1 (banco), KV (catálogo publicado),
  Cron Triggers (atualização automática) e Access (login do administrador).

> Use só listas e guias que você tem autorização para usar. A aprovação no painel não substitui essa verificação.

## Como funciona

```
 Administrador ──(Cloudflare Access)──▶ /admin ──▶ API do Worker ──▶ D1 (fontes, canais, curadoria)
                                                       │                         │
 Cron (1 min) ──▶ fila de importação em etapas curtas ─┘        publicação ──▶ KV "catalog" / "epg"
                                                                                  │
 TV box / PC / celular ──(código da casa)──▶ /api/catalog ◀───────────────────────┘
        │
        └──────────── vídeo direto da origem (HLS / .m3u8 / formatos do navegador)
```

| Pasta | O que tem |
|---|---|
| `public/` | App da família (HTML/CSS/JS sem build, compatível com TV box) e `public/admin/` (painel) |
| `src/index.js` | Roteador do Worker (`fetch` e `scheduled`) |
| `src/api/` | Rotas: `public.js` (família), `admin-sources.js`, `admin-channels.js`, `admin-epg.js` |
| `src/auth/` | `device.js` (código da casa), `access.js` (JWT do Cloudflare Access) |
| `src/importer/` | `m3u.js` (interpretador), `classify.js` (etiquetas), `jobs.js` (fila), `xmltv.js` + `epg-jobs.js` (guia) |
| `src/catalog/publish.js` | Monta e publica o catálogo aprovado no KV |
| `migrations/` | Esquema do D1 (veja [docs/banco.md](docs/banco.md)) |
| `test/` | Testes automatizados (`npm test`) e `test/e2e/` (teste no navegador, opcional) |

## Documentação

- **[Implantação passo a passo](docs/implantacao.md)** — conta Cloudflare, D1, KV, segredos, Access e publicação automática.
- **[Como cadastrar fontes e fazer a curadoria](docs/fontes.md)**
- **[Banco de dados](docs/banco.md)** — tabelas e índices.

## Variáveis e segredos

| Nome | Tipo | Para quê |
|---|---|---|
| `ACCESS_TEAM_DOMAIN` | variável (`wrangler.jsonc`) | Ex.: `https://suacasa.cloudflareaccess.com`. |
| `ACCESS_AUD` | variável (`wrangler.jsonc`) | "Application Audience (AUD) Tag" do aplicativo do Cloudflare Access (não é segredo). |
| `SESSION_SECRET` | segredo, opcional | Assina os tokens dos aparelhos. Sem ele, o Worker cria um aleatório na primeira vez e guarda no D1. |
| `ADMIN_EMAILS` | segredo, opcional | E-mails de administrador. Sem ele, o primeiro e-mail que entrar pelo Access vira o administrador; outros são adicionados no painel. |
| `ENVIRONMENT` | variável | `production`. Só no PC, em `.dev.vars`, use `development` (libera o painel sem Access). |
| `DEV_ADMIN_EMAIL` | só `.dev.vars` | E-mail usado no painel durante o desenvolvimento local. |
| `EPG_CHUNK_BYTES` | opcional | Tamanho do pedaço do guia por etapa (padrão 512 KB). |

Nenhum segredo vai para o repositório nem para o código do app. Sem `ACCESS_AUD`, a área do administrador fica fechada. Como o primeiro login vira administrador quando não há `ADMIN_EMAILS`, a política do Access precisa liberar só o(s) seu(s) e-mail(s).

## Limites do plano grátis (dez/2026)

| Serviço | Limite que importa aqui | Como a FamiliaTV lida |
|---|---|---|
| Workers | 100 mil requisições/dia; **10 ms de CPU** e 50 requisições externas por execução | Importação em etapas de 200 canais; arquivos do app não contam |
| D1 | 5 milhões de linhas lidas e 100 mil gravadas por dia; 500 MB | Só grava canais que mudaram; o guia grava uma linha por canal |
| KV | 100 mil leituras e 1.000 gravações por dia | 1 leitura por abertura do app; publicação no máximo a cada 2 min |
| Cron Triggers | 5 por conta | Usa 1 (a cada minuto) |
| Access | até 50 usuários | Só o(s) administrador(es) |

Na prática: listas de até ~5 MB cada (dezenas de milhares de canais no total), guias de até 30 MB, uma importação por vez.
Lista grande demais para a etapa estoura o limite de CPU: depois de 3 tentativas a fonte aparece como *falhou* com a
explicação, e o catálogo publicado continua o mesmo.

## Rodar no PC

```bash
npm install
cp .dev.vars.example .dev.vars          # e troque o SESSION_SECRET
npm run db:migrate:local
npm run dev                              # http://localhost:8787 (app) e http://localhost:8787/admin/ (painel)
npm test                                 # testes automatizados
```

## Controle remoto

| Botão | Nos menus | No canal |
|---|---|---|
| Setas | andar; ← abre o menu lateral | ↑ ↓ trocar de canal · ← lista de canais · → opções |
| OK | abrir | mostrar Agora / Depois |
| Voltar | tela anterior | sair do canal |
| CH+ / CH− | — | trocar de canal |
| 0 a 9 | digitar PIN e código da casa | — |

## Limitações conhecidas

- **Links `http://`:** o navegador bloqueia vídeo sem segurança numa página `https`. O app avisa na hora; prefira links `https`.
- **Cabeçalhos especiais:** listas com `#EXTVLCOPT` (user-agent/referrer) funcionam em players como o VLC, mas o
  navegador não deixa enviar esses cabeçalhos. A FamiliaTV não contorna isso (nem usa proxy).
- **CORS e região:** canais cuja origem não libera o navegador, ou que bloqueiam a região, mostram "não respondeu".
- **Guia:** casa pelo `tvg-id` (ou nome). Canal aprovado depois da última importação do guia ganha programação na próxima.

## Créditos

Player HLS: [hls.js](https://github.com/video-dev/hls.js) (Apache 2.0) · Fontes: Big Shoulders Display e Atkinson Hyperlegible (OFL).
