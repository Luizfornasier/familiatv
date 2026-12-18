# FamiliaTV

A central de TV da casa: **canais abertos ao vivo** com guia de programação, **filmes e séries em domínio público** com capa, sinopse em português e legendas, **perfis** para cada pessoa e **perfil infantil** protegido por PIN. Tudo pelo controle remoto da TV box, e também no PC e no celular.

- Sem login e sem e-mail: cada pessoa escolhe o próprio nome.
- Sem servidor e sem custo: um robô roda de graça no GitHub uma vez por dia e o app fica hospedado no GitHub Pages.
- Só conteúdo aberto: a lista mundial do iptv-org (a mesma do `index.m3u`, sem os canais de TV por assinatura), a lista Free-TV, lives oficiais das emissoras no YouTube, filmes em domínio público do Internet Archive e do Wikidata/WikiFlix.
- **TV paga pelo caminho legal:** canais gratuitos oficiais (Pluto TV, Samsung TV Plus, Plex e outros, com anúncios) levam o selo *Grátis oficial* e têm fileira própria.

A arquitetura completa está no documento *FamiliaTV — arquitetura e guia técnico*.

---

## Instalação (uns 20 minutos, tudo grátis)

### 1. Repositório no GitHub
1. Crie uma conta em <https://github.com> (se ainda não tiver).
2. **New repository** → nome `familiatv` → **Public** → **Create repository**.
3. Clique em **uploading an existing file**, arraste **todo o conteúdo** desta pasta e clique em **Commit changes**.
4. Confira se apareceu `.github/workflows/catalogo.yml`. Pastas que começam com ponto às vezes ficam de fora. Se faltar: **Add file → Create new file**, digite `.github/workflows/catalogo.yml`, cole o conteúdo e salve.

### 2. Ligar o site
**Settings → Pages → Source: GitHub Actions.**

### 3. Chaves grátis (opcionais, mas recomendadas)
Em **Settings → Secrets and variables → Actions → New repository secret**:

| Segredo | Para quê | Onde conseguir |
|---|---|---|
| `TMDB_API_KEY` | Título em português, sinopse, gênero, elenco e capas | Conta grátis em <https://www.themoviedb.org> → Configurações → API → copie a **Chave da API** ou o **Token de leitura** |
| `OPENSUBTITLES_API_KEY` | Legendas em português | Conta grátis em <https://www.opensubtitles.com> → <https://www.opensubtitles.com/consumers> → New consumer |
| `OPENSUBTITLES_USERNAME` | (mesmo serviço) | seu usuário do OpenSubtitles |
| `OPENSUBTITLES_PASSWORD` | (mesmo serviço) | sua senha do OpenSubtitles |

Sem essas chaves o app funciona do mesmo jeito, só que com títulos em inglês e menos legendas.

### 4. Gerar o catálogo
**Actions → Atualizar catálogo → Run workflow.** A primeira vez leva de 15 a 30 minutos (inclui o guia de programação). Se a primeira execução, disparada pelo upload, ficar vermelha antes de você ligar o Pages, é normal: rode de novo.

Seu app: **`https://SEU-USUARIO.github.io/familiatv/`**

### 5. Na TV box
Abra o navegador (o **TV Bro**, da Play Store, funciona bem com controle), digite o endereço e salve nos favoritos.

---

## Primeiro uso
1. **Quem é você?** Crie o primeiro perfil, só com o nome.
2. Em **Configurações → Criar PIN**, escolha 4 números. Ele protege as Configurações, a saída do perfil infantil e os perfis marcados com "Pedir PIN para entrar".
3. Crie um perfil para cada pessoa. Para criança, marque **Perfil infantil**: ela verá só canais infantis, desenhos e títulos de animação ou família.
4. Em cada perfil dá para **esconder** categorias de canal, coleções e gêneros.

## Controles

| Botão | Nos menus | No filme ou episódio | No ao vivo |
|---|---|---|---|
| Setas | andar; ← abre o menu lateral | ← → voltar/avançar 10 s (segure para acelerar) | ↑ ↓ trocar de canal |
| OK | abrir ou tocar | pausar e continuar | mostrar Agora / Depois |
| ↑ (filme) ou → (ao vivo) | — | legenda, sincronia, letra, qualidade | qualidade, favoritar |
| Voltar | tela anterior | sair | sair |
| CH+ / CH− | — | — | trocar de canal |
| 0 a 9 | digitar o PIN | — | — |

---

## Área do administrador (Fontes)

Em **Configurações → Fontes** (atrás do PIN; perfis infantis não veem) dá para:

- cadastrar, editar, pausar e apagar **listas M3U** e **guias de programação XMLTV** (`.xml` ou `.xml.gz`);
- ver o **registro de falhas**: listas e guias que não abriram e canais sem nenhum link funcionando, com o motivo;
- **esconder ou mostrar** canais: canal com defeito fica oculto para todos; "Mostrar mesmo assim" volta a exibir
  (útil para canal que só abre no Brasil, já que o teste roda nos servidores do GitHub, nos EUA);
- **trocar o link** de um canal com defeito;
- **Atualizar agora**, sem esperar a execução das 06:17.

Tudo fica no arquivo `fontes.json` do repositório. Cada mudança salva vira um commit "Fontes: …" e o robô roda
sozinho, então vale para todos os aparelhos (de alguns minutos a uns 30). Listas cadastradas passam pelos mesmos filtros:
TV por assinatura (inclusive marcas pagas de conteúdo adulto) e a lista de bloqueio do iptv-org ficam de fora, e cada
lista mostra em **Ver cortados** o nome de cada canal cortado e o motivo. Canal adulto grátis vai para a categoria
**Adulto**, que só aparece nos perfis marcados como "Pode ver conteúdo adulto" (esses perfis pedem o PIN para entrar;
perfil infantil nunca vê). Se um canal grátis for cortado por engano, ajuste a lista de marcas em `robot/config.mjs`.

### Criar a chave do GitHub (uma vez por aparelho)

1. No GitHub: foto do perfil → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Nome: `FamiliaTV`. Validade: a que preferir (ao vencer, é só criar outra).
3. **Repository access** → **Only select repositories** → `familiatv`.
4. **Permissions** → **Repository permissions**: **Contents** = *Read and write* e **Actions** = *Read and write*.
5. **Generate token**, copie e cole em Configurações → Fontes → **Chave do GitHub**.

A chave fica guardada só no aparelho onde foi colada (nunca vai para o site nem para o repositório). Quem usar esse
aparelho com o PIN consegue mexer nas fontes; para tirar, use **Esquecer a chave neste aparelho**. Se a chave vazar,
apague-a no GitHub na mesma tela onde foi criada.

## Ajustes no `robot/config.mjs`

- **Canais:** países, idiomas e categorias do perfil infantil.
- **Lives do YouTube:** emissoras que transmitem ao vivo no próprio canal. Para cada uma, pegue o **ID do canal** (começa com `UC`; no YouTube: página do canal → Sobre → Compartilhar canal → Copiar ID do canal) e adicione uma linha como no exemplo do arquivo. Se o `id` for igual ao de um canal do iptv-org (ex.: `TVCultura.br`), a live vira um link extra desse canal.
- **Filmes e séries:** quais coleções do Archive entram, quantos itens e quais são infantis (`kids: true`).
- **TMDB e legendas:** quantas consultas por dia.

Edite pelo próprio GitHub (ícone de lápis) e rode o robô de novo.

## Limitações conhecidas
- **Canais que só abrem no app:** links `http://` ou com cabeçalhos especiais não tocam em navegador. Ficam escondidos (dá para mostrar em Configurações). O próximo passo do roteiro é o APK com ExoPlayer.
- **Teste nos EUA:** o robô roda fora do Brasil; canais geobloqueados ficam como "não confirmado hoje" e normalmente abrem aqui.
- **Guia de programação:** depende dos sites que o iptv-org/epg sabe ler. Canal sem guia mostra só o status.
- **PIN:** impede trocas pelo controle, mas não resiste a alguém que apague os dados do navegador.
- **Idioma:** quase todo o acervo em domínio público é em inglês; a legenda em PT cresce um pouco a cada dia.

## Rodar no PC (para testar)
```
node robot/robot.mjs
npx serve .
```
Setas = controle, Enter = OK, Esc = Voltar.

## Créditos
Canais: [iptv-org](https://github.com/iptv-org/iptv) e [Free-TV](https://github.com/Free-TV/IPTV) · Filmes livres: [Wikidata](https://www.wikidata.org) / [WikiFlix](https://wikiflix.toolforge.org) e [Wikimedia Commons](https://commons.wikimedia.org) · Guia: [iptv-org/epg](https://github.com/iptv-org/epg) · Filmes e séries: [Internet Archive](https://archive.org) · Legendas: [OpenSubtitles](https://www.opensubtitles.com) · Metadados: [TMDB](https://www.themoviedb.org) (este produto usa a API do TMDB, mas não é endossado nem certificado pelo TMDB) · Player HLS: [hls.js](https://github.com/video-dev/hls.js) (Apache 2.0) · Fontes: Big Shoulders Display e Atkinson Hyperlegible (OFL).
