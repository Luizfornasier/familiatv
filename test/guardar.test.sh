#!/bin/bash
# Duas atualizações seguidas: a segunda começou de um commit antigo e o catálogo mudou no meio.
# Esperado: o catálogo enviado é o da segunda execução, JSON válido, sem marcas de conflito, e a pasta fica limpa.
set -u
GUARDAR="$(cd "$(dirname "$0")/.." && pwd)/robot/guardar.sh"
T=$(mktemp -d); cd $T
git init -q --bare -b main origin.git
git clone -q origin.git a 2>/dev/null; cd a
git config user.email t@t; git config user.name t
mkdir catalog; echo '{"v":1}' > catalog/catalog.json; echo '{"s":1}' > catalog/state.json; echo '{}' > fontes.json
git add -A; git commit -qm base; git push -q origin main
cd $T; git clone -q origin.git b; cd b; git config user.email t@t; git config user.name t
echo '{"v":2}' > catalog/catalog.json; echo '{"s":2}' > catalog/state.json; git commit -qam "Catálogo da primeira"; git push -q origin main
echo '{"x":1}' > fontes.json; git commit -qam "Fontes: pausa"; git push -q origin main
cd $T/a   # segunda execução: começou do commit base
echo '{"v":3}' > catalog/catalog.json; echo '{"s":3}' > catalog/state.json
sed 's/sleep 5/sleep 0/' "$GUARDAR" > $T/g.sh; bash $T/g.sh > $T/log 2>&1
fail=0
cd $T; git clone -q origin.git c; cd c
[ "$(cat catalog/catalog.json)" = '{"v":3}' ] || { echo "FAIL catálogo enviado: $(head -c 80 catalog/catalog.json)"; fail=1; }
[ "$(cat fontes.json)" = '{"x":1}' ] || { echo "FAIL fontes.json perdeu a mudança"; fail=1; }
cd $T/a
if grep -rq '^<<<<<<<' catalog; then echo "FAIL marcas de conflito na pasta que vai para o site"; fail=1; fi
[ -d .git/rebase-merge ] || [ -d .git/rebase-apply ] && { echo "FAIL rebase ficou pela metade"; fail=1; }
rm -rf $T
[ $fail = 0 ] && echo "guardar ok"; exit $fail
