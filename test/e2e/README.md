# Teste ponta a ponta (opcional, no PC)

Conferem o app da família e o painel num Chrome de verdade, com vídeo HLS gerado na hora. Não rodam no `npm test`.

Precisa de: Python 3 com `pip install playwright`, Google Chrome, ffmpeg.

```bash
# 1) dois vídeos HLS de teste em test/e2e/streams/c1 e c2
cd test/e2e && for n in 1 2; do mkdir -p streams/c$n; ffmpeg -loglevel error -f lavfi -i testsrc2=size=640x360:rate=25 \
  -f lavfi -i sine=frequency=$((400*n)) -t 40 -c:v libx264 -preset veryfast -g 50 -c:a aac -shortest \
  -f hls -hls_time 2 -hls_list_size 0 -hls_playlist_type vod streams/c$n/index.m3u8; done
# 2) servidor dos vídeos (porta 8001) e o Worker local (porta 8787, com .dev.vars em modo development)
python3 serve.py streams 8001 &
cd ../.. && npm run db:migrate:local && npx wrangler dev --local --port 8787 &
# 3) dados de teste (código da casa 246810 e uma lista enviada por arquivo) e os testes
bash test/e2e/seed.sh
python3 test/e2e/app_e2e.py && python3 test/e2e/app_controle_e2e.py && python3 test/e2e/admin_e2e.py
```
As capturas de tela ficam em `test/e2e/shots/`.
