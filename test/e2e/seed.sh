B=http://127.0.0.1:8787/api/admin
H=(-H 'x-ftv-admin: 1' -H 'content-type: application/json')
LIST=$(printf '#EXTM3U\n#EXTINF:-1 tvg-id="Teste1.br" tvg-country="BR" tvg-language="por" tvg-logo="" group-title="Notícias",Canal Teste 1\nhttp://127.0.0.1:8001/c1/index.m3u8\n#EXTINF:-1 tvg-id="Teste2.br" tvg-country="BR" group-title="Infantil",Canal Teste 2\nhttp://127.0.0.1:8001/c2/index.m3u8\n#EXTINF:-1 group-title="Notícias",Canal Quebrado\nhttp://127.0.0.1:8001/naoexiste/index.m3u8\n')
curl -s "${H[@]}" -X PUT $B/settings -d '{"house_code":"246810"}'; echo
curl -s "${H[@]}" -X POST $B/sources/upload --data "$(python3 -c 'import json,sys; print(json.dumps({"name":"Teste local","text":sys.argv[1]}))' "$LIST")"; echo
for i in $(seq 1 10); do curl -s "${H[@]}" -X POST $B/jobs/tick; echo; done | grep -o '"did":"[a-z-]*"' | tr '\n' ' '; echo
curl -s "${H[@]}" -X POST $B/channels/bulk -d '{"filter":{},"action":"approve"}'; echo
curl -s "${H[@]}" -X POST $B/publish; echo
