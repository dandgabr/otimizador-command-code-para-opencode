#!/usr/bin/env bash
# Aplica os rulesets de .github/rulesets/*.json ao repositório pelo `gh api`.
#
# DOCUMENTAÇÃO EXECUTÁVEL. Roda em modo simulação por padrão: só LÊ o repositório e mostra o que faria.
# Para aplicar de verdade, é preciso passar --apply E digitar a confirmação pedida. Só o dono (admin do
# repositório) deve aplicar; a esteira nunca roda este script e não tem permissão para isso.
#
# Uso:
#   scripts/apply-branch-protection.sh [--dry-run]                    simulação (padrão)
#   scripts/apply-branch-protection.sh --apply [--solo] [--repo DONO/NOME]
#
#   --solo   usa main-protection-solo.json (admin pode ignorar a regra só por dentro de um PR). Use quando
#            você é a única pessoa com escrita: sem isso, ninguém aprova o próprio PR.
#   --repo   padrão: o repositório do diretório atual (gh repo view).
#
# Pré-requisitos: gh autenticado com permissão de admin no repositório. Regras de repositório (rulesets) são
# gratuitas em repositório público; em repositório privado exigem plano pago (GitHub Pro/Team/Enterprise).
set -euo pipefail

modo=simulacao
solo=0
sufixo_solo=""
repo=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) modo=simulacao ;;
    --apply) modo=aplicar ;;
    --solo) solo=1; sufixo_solo=" --solo" ;;
    --repo) repo=${2:?falta o valor de --repo}; shift ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "argumento desconhecido: $1" >&2; exit 2 ;;
  esac
  shift
done

command -v gh >/dev/null || { echo "gh (GitHub CLI) não encontrado" >&2; exit 1; }
raiz=$(cd "$(dirname "$0")/.." && pwd)
repo=${repo:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}

principal="$raiz/.github/rulesets/main-protection.json"
[ "$solo" -eq 1 ] && principal="$raiz/.github/rulesets/main-protection-solo.json"
arquivos=("$principal" "$raiz/.github/rulesets/tags-protection.json")

echo "Repositório: $repo"
echo "Modo: $modo"
echo "Rulesets a aplicar: ${arquivos[*]##*/}"
echo

existentes=$(gh api "repos/$repo/rulesets" --jq '.[] | "\(.id)\t\(.name)"')
echo "Rulesets que já existem no repositório:"
echo "${existentes:-  (nenhum)}"
echo

if [ "$modo" = simulacao ]; then
  for f in "${arquivos[@]}"; do
    nome=$(python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["name"])' "$f")
    id=$(printf '%s\n' "$existentes" | awk -F'\t' -v n="$nome" '$2==n{print $1}')
    if [ -n "$id" ]; then
      echo "[simulação] atualizaria o ruleset #$id '$nome' com $(basename "$f")  (PUT repos/$repo/rulesets/$id)"
    else
      echo "[simulação] criaria o ruleset '$nome' com $(basename "$f")  (POST repos/$repo/rulesets)"
    fi
  done
  echo
  echo "Nada foi alterado. Para aplicar: $0 --apply${sufixo_solo}"
  exit 0
fi

echo "ATENÇÃO: isto altera as regras de proteção de $repo no GitHub."
printf 'Para continuar, digite exatamente  APLICAR %s  : ' "$repo"
read -r resposta
[ "$resposta" = "APLICAR $repo" ] || { echo "Confirmação diferente do esperado. Nada foi alterado."; exit 1; }

for f in "${arquivos[@]}"; do
  nome=$(python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["name"])' "$f")
  id=$(printf '%s\n' "$existentes" | awk -F'\t' -v n="$nome" '$2==n{print $1}')
  if [ -n "$id" ]; then
    gh api --method PUT "repos/$repo/rulesets/$id" --input "$f" --jq '"atualizado: #\(.id) \(.name)"'
  else
    gh api --method POST "repos/$repo/rulesets" --input "$f" --jq '"criado: #\(.id) \(.name)"'
  fi
done
echo "Pronto. Confira em https://github.com/$repo/settings/rules"
