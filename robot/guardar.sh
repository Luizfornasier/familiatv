#!/bin/bash
# Grava o catálogo novo no repositório (passo "Guardar o catálogo" do workflow).
# Se outra execução gravou o catálogo enquanto esta rodava, fica o desta (o mais novo);
# o resto (ex.: fontes.json mudado no app) é juntado normalmente.
set -u
git config user.name "robo-tela-livre"
git config user.email "robo-tela-livre@users.noreply.github.com"
git add catalog
if git diff --cached --quiet; then
  echo "Nada mudou no catálogo."
  exit 0
fi
git commit -q -m "Catálogo atualizado em $(date -u +%Y-%m-%d)"
for i in 1 2 3; do
  # no rebase, "theirs" é o commit deste robô: em conflito no catálogo, vale o catálogo novo
  if git pull -q --rebase -X theirs origin main; then
    git push -q origin HEAD:main && exit 0
  else
    git rebase --abort 2>/dev/null || true
  fi
  sleep 5
done
echo "Não consegui enviar o catálogo depois de 3 tentativas."
exit 1
