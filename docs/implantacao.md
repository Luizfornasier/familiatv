# Implantação na Cloudflare (passo a passo)

Tempo: uns 30 minutos. Tudo no plano grátis. Precisa de um PC com [Node.js](https://nodejs.org) 20 ou mais novo.

## 1. Preparar o projeto no PC

```bash
git clone https://github.com/Luizfornasier/familiatv.git
cd familiatv
npm install
npx wrangler login          # abre o navegador para entrar na sua conta Cloudflare (crie uma grátis se não tiver)
```

## 2. Criar o banco (D1) e o armazenamento do catálogo (KV)

```bash
npx wrangler d1 create familiatv
npx wrangler kv namespace create familiatv
```

Cada comando mostra um `id`. Abra `wrangler.jsonc` e troque:
- `COLOQUE-AQUI-O-ID-DO-D1` pelo `database_id` do D1;
- `COLOQUE-AQUI-O-ID-DO-KV` pelo `id` do KV.

(Esses ids não são segredos; podem ir para o repositório.)

Crie as tabelas:

```bash
npm run db:migrate
```

## 3. Segredos (opcionais)

Não precisa criar nenhum: na primeira vez, o Worker cria sozinho um segredo aleatório e guarda no D1, e o primeiro
e-mail que entrar pelo Access vira o administrador. Se preferir fixar:

```bash
npx wrangler secret put SESSION_SECRET     # texto aleatório com 32+ caracteres
npx wrangler secret put ADMIN_EMAILS       # seu e-mail (vários: separados por vírgula)
```

## 4. Primeira publicação

```bash
npm run deploy
```

O endereço aparece no fim, algo como `https://familiatv.SEU-SUBDOMINIO.workers.dev`. O app já abre (vai pedir o
código da casa); o painel ainda está fechado até o passo 5.

## 5. Proteger o painel com o Cloudflare Access

1. No painel da Cloudflare: **Zero Trust** (na primeira vez, escolha um nome de equipe, ex.: `suacasa`, e o plano **Free**).
   A Cloudflare pede os dados de pagamento mesmo no plano Free, mas não cobra nada.
2. **Access → Applications → Add an application → Self-hosted**.
3. Nome: `FamiliaTV admin`. Em **Public hostname**, adicione dois destinos com o domínio
   `familiatv.SEU-SUBDOMINIO.workers.dev`:
   - caminho `admin` (sem asterisco: `admin/*` não cobre o próprio `/admin`)
   - caminho `api/admin/*`
4. **Policy**: ação *Allow*, regra *Emails* = seu e-mail. Método de login: **One-time PIN** (código por e-mail).
5. Salve e copie a **Application Audience (AUD) Tag** do aplicativo.
6. Em `wrangler.jsonc`, preencha `"ACCESS_AUD": "<a AUD Tag>"` e `"ACCESS_TEAM_DOMAIN": "https://suacasa.cloudflareaccess.com"`
   e publique de novo (`npm run deploy`, ou um push se a publicação automática já estiver ligada).
   Garanta que a política do Access libera **só** o seu e-mail: o primeiro login vira o administrador.

> Se o painel da Cloudflare não aceitar caminho no endereço `workers.dev`, proteja o Worker inteiro com o Access
> (Workers & Pages → familiatv → Settings → Domains & Routes → *Enable Cloudflare Access*) e libere como públicos todos
> os caminhos menos `/admin` e `/api/admin/*`. O Worker confere o login do Access de qualquer jeito: sem o JWT válido
> e o e-mail na lista, o painel recusa.

Abra `https://familiatv.SEU-SUBDOMINIO.workers.dev/admin/`, entre com o código que chega por e-mail e:
1. **Configurações → Código da casa**: defina um código de 6 a 8 números.
2. **Fontes**: cadastre suas listas (veja [fontes.md](fontes.md)).
3. **Curadoria**: aprove os canais.

## 6. Publicação automática a cada push no GitHub

Workers & Pages → `familiatv` → **Settings → Builds → Connect** → escolha o repositório `familiatv`, branch `main`.

- Build command: *(vazio)*
- Deploy command: `npx wrangler d1 migrations apply familiatv --remote && npx wrangler deploy`

Assim, cada mudança no `main` publica sozinha, aplicando antes as migrações novas do banco.

## 7. Desligar o site antigo (GitHub Pages)

No GitHub: **Settings → Pages → Unpublish site** (ou mude *Source* para *None*). O robô antigo foi removido.
Os arquivos antigos do catálogo continuam no histórico do repositório público; se havia algum link privado em
`fontes.json`, troque a senha/token daquela lista no provedor.

## 8. Na TV box

Abra o navegador (o **TV Bro**, da Play Store, funciona bem com controle), digite o endereço do Worker, salve nos
favoritos e digite o código da casa uma vez.

## Atualizações e manutenção

- O cron roda a cada minuto e só trabalha quando há algo na fila (importação vencida, mudança para publicar).
- **Fontes → Atualizar agora** importa na hora; com o painel aberto, a importação anda a cada 2 segundos.
- **Registro** mostra as últimas importações e as ações do administrador.
- Trocar o código da casa desconecta todos os aparelhos (útil se o código vazar).
- Uso do plano grátis: Workers & Pages → familiatv → **Metrics**; D1 → familiatv → **Metrics**.
