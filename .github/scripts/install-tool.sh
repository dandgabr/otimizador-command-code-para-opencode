#!/usr/bin/env bash
# Baixa um binário de release, confere o SHA-256 fixado no workflow e o instala em um diretório do PATH.
# Nunca executa o conteúdo baixado antes da conferência. Sem `curl | bash`.
#
# Uso: install-tool.sh <url> <sha256> <tar.gz|bin> <nome-do-binario> [diretorio-destino]
#   tar.gz  o arquivo é um tarball; extrai só o binário <nome-do-binario>
#   bin     o arquivo já é o binário
#
# Na CI o destino padrão é $RUNNER_TEMP/tools/bin, que entra no PATH dos passos seguintes ($GITHUB_PATH).
# Localmente, passe um diretório de destino (por exemplo, ~/.local/bin ou ./.tools/bin).
set -euo pipefail

if [ "$#" -lt 4 ]; then
  echo "uso: $0 <url> <sha256> <tar.gz|bin> <nome> [destino]" >&2
  exit 2
fi
url=$1 sha=$2 tipo=$3 nome=$4
destino=${5:-${RUNNER_TEMP:?defina RUNNER_TEMP ou passe o destino}/tools/bin}

case "$url" in https://github.com/*) ;; *) echo "só URLs https://github.com/ são aceitas: $url" >&2; exit 2 ;; esac
case "$sha" in *[!0-9a-f]* | '') echo "sha256 inválido" >&2; exit 2 ;; esac
[ "${#sha}" -eq 64 ] || { echo "sha256 inválido" >&2; exit 2; }

trabalho=$(mktemp -d)
trap 'rm -rf "$trabalho"' EXIT

curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 3 --output "$trabalho/baixado" "$url"
echo "${sha}  ${trabalho}/baixado" | sha256sum --check --strict -

mkdir -p "$destino"
case "$tipo" in
  tar.gz)
    tar -xzf "$trabalho/baixado" -C "$trabalho" "$nome"
    install -m 0755 "$trabalho/$nome" "$destino/$nome"
    ;;
  bin)
    install -m 0755 "$trabalho/baixado" "$destino/$nome"
    ;;
  *) echo "tipo desconhecido: $tipo" >&2; exit 2 ;;
esac

if [ -n "${GITHUB_PATH:-}" ]; then
  echo "$destino" >> "$GITHUB_PATH"
fi
echo "instalado: $destino/$nome"
