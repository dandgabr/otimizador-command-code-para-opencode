# Rodar a esteira localmente

Para reproduzir na sua máquina o que o GitHub Actions roda, antes de abrir o PR. A [referência da esteira](../referencia/esteira-ci.md) explica o que cada job cobre. Tudo aqui é opcional, exceto a primeira seção, que é o mínimo para um PR.

Os comandos partem da raiz do repositório. Nenhum exige credencial da Command Code.

## O mínimo (o que o PR exige)

```bash
npm ci --ignore-scripts      # instala do lockfile, sem executar scripts de terceiros
npm run check                # tsc --noEmit, eslint e vitest com cobertura (precisa dar 100% em src/**)
```

Use `npm install --ignore-scripts` só quando for **mudar** dependências, para atualizar o `package-lock.json`.

## Testes, na ordem da esteira

| Job | Comando |
|---|---|
| `verificar` | `npm run typecheck && npm run lint && npm run test:cov` |
| `verificar` (supply chain do repositório) | `npm run check:supply` |
| `fusos` | `npm run test:tz` (quatro rodadas, uma por `TZ`; leva alguns minutos) |
| `desempenho` | `npx vitest run tests/unit/resolve-performance.test.ts` |
| `stryker` | `npm run mutate` (1 a 2 minutos; falha abaixo de 85%; relatório em `reports/mutation/mutation.json`) |

Um teste só: `npx vitest run tests/unit/selector.test.ts`. Um fuso só: `TZ=America/Sao_Paulo npx vitest run`.

## Dependências

```bash
npm audit signatures                                 # assinaturas e proveniência do registro
npm audit --omit=dev --audit-level=low               # produção: precisa estar limpo
npm audit --audit-level=critical                     # tudo: sem crítico
npm audit --audit-level=high                         # pode acusar o tar da cadeia dev (conhecido)
npm sbom --sbom-format cyclonedx --package-lock-only > sbom.cdx.json
```

## Ferramentas de segurança

Os binários da esteira têm versão e SHA-256 fixados em `.github/workflows/security.yml`. Para usar exatamente os mesmos, baixe com o script da esteira, que confere a soma antes de instalar (nunca `curl | bash`):

```bash
valor() { sed -n "s/^  $1: //p" .github/workflows/security.yml; }
inst()  { .github/scripts/install-tool.sh "$(valor "$1_URL")" "$(valor "$1_SHA256")" "$2" "$3" "$PWD/.tools/bin"; }

inst GITLEAKS   tar.gz gitleaks
inst OSV        bin    osv-scanner
inst TRIVY      tar.gz trivy
inst ACTIONLINT tar.gz actionlint
export PATH="$PWD/.tools/bin:$PATH"       # a pasta .tools/ está no .gitignore
```

Depois:

```bash
# Segredos: histórico inteiro e árvore de trabalho (a esteira roda só o histórico)
gitleaks git --config .gitleaks.toml --redact --no-banner .
gitleaks dir --config .gitleaks.toml --redact --no-banner .
.github/scripts/check-personal-data.sh

# Vulnerabilidades em dependências
osv-scanner scan source --config osv-scanner.toml -L package-lock.json
trivy fs --scanners vuln,secret,misconfig --severity HIGH,CRITICAL \
  --skip-dirs node_modules,coverage,reports,.stryker-tmp,.codegraph .

# Workflows
actionlint
shellcheck .github/scripts/*.sh scripts/*.sh
```

O Trivy baixa o banco de vulnerabilidades (cerca de 150 MB) na primeira execução.

### Semgrep

Com Podman ou Docker, a mesma imagem da esteira (fixada por digest):

```bash
imagem=$(valor SEMGREP_IMAGE)
podman run --rm --userns=keep-id -e HOME=/tmp -v "$PWD:/src:Z" -w /src "$imagem" \
  semgrep scan --config p/typescript --config p/security-audit --metrics=off --error src scripts
```

Com Docker troque `podman run --rm --userns=keep-id` por `docker run --rm --user "$(id -u):$(id -g)"` e tire o `:Z` do volume. O Semgrep só varre arquivos rastreados pelo git: dê `git add` nos arquivos novos antes.

### zizmor

```bash
python3 -m venv .venv-ci
.venv-ci/bin/pip install --no-deps --require-hashes --only-binary=:all: -r .github/requirements/zizmor.txt
GH_TOKEN=$(gh auth token) .venv-ci/bin/zizmor --persona regular .github   # com token: auditorias online
.venv-ci/bin/zizmor --offline --persona regular .github                   # sem token
```

## O que não dá para rodar localmente do mesmo jeito

| Job | Motivo |
|---|---|
| `revisao-de-dependencias` | usa o grafo de dependências do GitHub; só no PR |
| CodeQL | configuração padrão gerida pelo GitHub |
| Scorecard | só na `main`, publica o resultado |
| E2E com OpenCode real | exige credencial paga; veja [Estratégia de testes](../testes.md#o-que-não-roda-na-ci-e-por-quê) |
