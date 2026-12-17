#!/usr/bin/env bash
# Procura dados pessoais que o gitleaks não pega: caminho de home com nome de usuário real (na árvore versionada)
# e e-mail pessoal nas mensagens e autores de commit. Roda na esteira (job "segredos") e localmente.
set -euo pipefail

falhou=0
genericos='(usuario|user|nome|runner|you|seu-usuario|example|exemplo)([^A-Za-z0-9._-]|$)'

achados=$(git grep -nIE '(/home/|/Users/|C:\\Users\\)[A-Za-z0-9._-]{2,}' -- . ':(exclude)package-lock.json' \
  | grep -vE "(/home/|/Users/|C:\\\\Users\\\\)${genericos}" || true)
if [ -n "$achados" ]; then
  echo "::error::Caminho de home pessoal versionado (use ~ ou um nome genérico):"
  echo "$achados"
  falhou=1
fi

# Autor e mensagem de todos os commits alcançáveis; endereços noreply e de exemplo são aceitos.
emails=$(git log --all --format='%an <%ae>%n%cn <%ce>%n%B' \
  | grep -oE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' \
  | grep -vE '@users\.noreply\.github\.com$|^noreply@(anthropic|github)\.com$|@example\.(com|org|net)$' \
  | sort -u || true)
if [ -n "$emails" ]; then
  echo "::error::E-mail pessoal em autor ou mensagem de commit:"
  echo "$emails"
  falhou=1
fi

if [ "$falhou" -eq 0 ]; then
  echo "Sem caminho de home pessoal nem e-mail pessoal."
fi
exit "$falhou"
