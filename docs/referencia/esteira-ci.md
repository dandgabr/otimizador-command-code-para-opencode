# Esteira de CI

Descreve o que roda no GitHub Actions antes de qualquer coisa entrar na `main`, de onde vem cada requisito e o que bloqueia o merge. Para rodar o equivalente na sua máquina, veja [Rodar a esteira localmente](../guias/rodar-a-esteira-localmente.md). Para as regras de branch que tornam isso obrigatório, veja [Política de branches](../guias/politica-de-branches.md).

## Visão geral

```mermaid
flowchart LR
    PR["pull_request / push main / merge_group"] --> CI["ci.yml"]
    CI --> V["verificar"]
    CI --> F["fusos"]
    CI --> D["desempenho"]
    CI --> S["security.yml"]
    CI --> M["mutation.yml"]
    V & F & D & S & M --> R["required-checks<br/>(único status exigido)"]
    AG["agenda semanal"] -.-> S
    AG -.-> M
    SC["scorecard.yml<br/>(main, semanal)"] -.-> SEC["aba Security"]
```

- `ci.yml` é a porta de entrada. Chama `security.yml` e `mutation.yml` como workflows reutilizáveis e termina no job **`required-checks`**, o único contexto exigido pelo ruleset. Ele falha se qualquer job de que depende falhar ou for cancelado; `skipped` é aceito (só a revisão de dependências é pulada, fora de `pull_request`).
- `security.yml` e `mutation.yml` também rodam sozinhos toda segunda-feira, para pegar aviso novo em dependência que não mudou.
- `scorecard.yml` roda na `main`, semanalmente e quando a proteção de branch muda. Não bloqueia PR.
- Gatilhos de `ci.yml`: `pull_request` (contra a `main`), `push` na `main`, `merge_group` e `workflow_dispatch`.

## Jobs

Fontes de requisito: **QA** é a [estratégia de testes](../testes.md); **SEG** são os controles exigidos pelos revisores de segurança, mais [Segurança e privacidade](../explicacao/seguranca-e-privacidade.md) e o [SECURITY.md](../../SECURITY.md).

| Workflow | Job | O que verifica | Requisito | Bloqueia o merge? |
|---|---|---|---|---|
| ci | `verificar (node 26)` | `tsc --noEmit`; eslint estrito com `eslint-plugin-security`; vitest (unitário, propriedades, contrato com fixtures, integração, canário `sk-CANARY-`, higiene de `src/`, política dos workflows) com **cobertura de 100%** em `src/**`; `check-lockfile` e `check-licenses`; ausência de `CMD_API_KEY` | QA (unitário, P, C, I, canário, cobertura 100%); SEG (nenhuma credencial na CI; `src/` sem `eval` nem módulos proibidos; SAST leve; scripts de instalação; licenças) | Sim, via `required-checks` |
| ci | `fusos` | a suíte inteira sob `TZ=UTC`, `America/Sao_Paulo`, `America/New_York` e `Europe/Lisbon` (`npm run test:tz`) | QA (matriz de fusos horários) | Sim |
| ci | `desempenho` | `resolve` sem I/O e p99 < 2 ms em 10 mil chamadas, num job sem outras suítes | QA (desempenho) | Sim |
| mutation | `stryker` | mutação em `src/core/**` e `src/adapters/commandcode/errors.ts`; falha abaixo de 85% (`thresholds.break`) | QA (mutação ≥ 85%) | Sim |
| security | `semgrep` | Semgrep OSS (imagem fixada por digest) com `p/typescript` e `p/security-audit` em `src` e `scripts`; SARIF para a aba Security | SEG (SAST) | Sim |
| security | `segredos` | gitleaks sobre o **histórico inteiro** (`fetch-depth: 0`) com `--redact` e regras próprias para e-mail, orgId e chave da Command Code; mais `check-personal-data.sh` (caminho de home e e-mail pessoal em arquivos e commits) | SEG (gitleaks nas fixtures e no histórico; sem orgId, e-mail, IDs reais) | Sim |
| security | `dependencias` | `check-lockfile` (origem, integridade, scripts de instalação); `npm audit signatures`; `npm audit` (produção sem aviso, nenhum crítico); OSV-Scanner; Trivy (`vuln`, `secret`, `misconfig`) | SEG (lockfile, `npm ci --ignore-scripts`, assinaturas, SCA, scripts de instalação) | Sim |
| security | `revisao-de-dependencias` | `dependency-review-action`: o que o PR **acrescenta** ao grafo, bloqueando gravidade alta ou maior | SEG (dependency review) | Sim, só em PR |
| security | `licencas-e-sbom` | licenças compatíveis com a AGPL-3.0; gera o SBOM CycloneDX (`npm sbom`) e o guarda como artefato por 90 dias | SEG (licenças, SBOM) | Sim (licença); o SBOM é entregável |
| security | `workflows` | actionlint (com shellcheck), shellcheck dos scripts, zizmor (permissões, injeção, SHA, `pull_request_target`) | SEG (análise de workflows, permissões mínimas, actions pinadas, sem `pull_request_target`) | Sim |
| ci | `required-checks` | agrega todos os acima | Regras de branch | É o status exigido |
| scorecard | `analise` | OpenSSF Scorecard e selo do README | SEG (postura do repositório) | Não (informativo) |
| publish | `verificar` e `publicar` | Em release publicada ou `workflow_dispatch`: valida tudo (`check`, `test:tz`, `check:supply`, `pack:check`, `node dist/cli/ccr.js help`, tag vs `package.json`) e, fora de `dry_run`, publica no npm via OIDC (`environment: npm`, `id-token: write` só em `publicar`) | Publicação segura com proveniência, sem token estático | Não (só em release/disparo manual) |
| (CodeQL, configuração padrão do GitHub) | `Analyze (javascript-typescript)` | CodeQL em PR, push e agenda, gerido pelo GitHub | SEG (SAST) | Sim, pela regra `code_scanning` do ruleset |

## Garantias da própria esteira

Estas regras valem para todos os workflows e são verificadas por `tests/unit/ci-workflows.test.ts`, que falha se alguém as enfraquecer:

| Controle | Como é cumprido |
|---|---|
| Permissões mínimas do `GITHUB_TOKEN` | `permissions: {}` no topo de cada workflow; cada job pede só `contents: read` e, quando envia SARIF, `security-events: write`. `id-token: write` só nos jobs do Scorecard e de publicação npm (`publicar`, protegido por `environment: npm`) |
| Ações fixadas por SHA | Todas as ações usam o SHA de commit completo, com a tag em comentário. O Dependabot propõe as atualizações |
| Sem `pull_request_target` nem `workflow_run` | Nenhum workflow os usa. Nada executa código de PR com token de escrita |
| Sem segredos | Nenhum `secrets.*`. PRs de forks rodam a esteira inteira, só com token de leitura; os passos que enviam SARIF são pulados neles |
| Sem credencial da Command Code | Os testes usam `fetch` e `ctx` falsos. O job `verificar` falha se `CMD_API_KEY` existir no ambiente. O E2E real fica de fora (veja [Estratégia de testes](../testes.md#o-que-não-roda-na-ci-e-por-quê)) |
| `persist-credentials: false` | Em todo checkout: o token não fica gravado em `.git/config` |
| `npm ci --ignore-scripts` | Todo job instala do lockfile e nunca executa script de instalação de terceiros (ação composta `.github/actions/preparar-node`) |
| `concurrency` e `timeout-minutes` | `ci.yml` cancela execuções antigas do mesmo PR; todo job tem tempo máximo. `security.yml` e `mutation.yml` não definem `concurrency` por serem chamados (o do chamador vale) |
| Cache seguro | Só o cache de download do npm, chaveado pelo hash do lockfile, que o `setup-node` isola por referência: PRs de fork não escrevem no cache da `main`. Sem cache de `node_modules` nem de artefatos executáveis. O job de licenças e SBOM não usa cache |
| Ferramentas binárias | Baixadas de `github.com/.../releases` com SHA-256 fixado no workflow (`.github/scripts/install-tool.sh`), nunca `curl \| bash`. zizmor por `pip` com hash (`.github/requirements/zizmor.txt`). Semgrep por digest de imagem |
| Segurança no lint | `eslint-plugin-security` em `npm run lint` (eval, regex perigosa, comparação temporal etc.) |
| `src/` sem código dinâmico | `tests/unit/src-hygiene.test.ts`: só `zod`, `jsonc-parser`, `@opencode/plugin`, `@opencode/plugin/tui` e `node:fs/path/os/crypto`; sem `eval`, `new Function`, `require`, `import()` dinâmico, `child_process`, `vm`, `net`, `http(s)`; só o adaptador HTTP toca `fetch` |

## Política de vulnerabilidades em dependências

O plugin tem duas dependências de produção (`zod`, `jsonc-parser`) e só usa `@opencode/plugin` como tipos (`import type`). Vulnerabilidades transitivas conhecidas na cadeia de **desenvolvimento** (`glob`, `minimatch`, `qs` e `tar`, dentro de `@opencode/plugin` e do Stryker) são mitigadas via `overrides` no `package.json`. Por isso:

| Verificação | Regra |
|---|---|
| `npm audit --omit=dev --audit-level=low` | **Bloqueia** qualquer aviso em produção |
| `npm audit --audit-level=critical` | **Bloqueia** aviso crítico em qualquer lugar |
| `npm audit --audit-level=high` | Alerta na esteira caso surja aviso alto na cadeia de desenvolvimento |
| OSV-Scanner | **Bloqueia** qualquer aviso novo. [`osv-scanner.toml`](../../osv-scanner.toml) não possui exceções ativas no momento (permanece disponível para exceções temporárias de até 90 dias em pacotes `dev`, se necessário) |
| Trivy `fs` | **Bloqueia** gravidade alta ou crítica em produção (o Trivy ignora dependências de desenvolvimento por padrão), segredos e erros de configuração |
| Dependency Review | **Bloqueia** em PR a entrada de dependência com gravidade alta ou maior |
| `npm audit signatures` | **Bloqueia** se alguma assinatura ou proveniência de registro for inválida |

Para tratar um aviso novo na cadeia de desenvolvimento: confirme que é só `dev`, tente atualizar (`npm update`), e se não houver correção compatível, acrescente a entrada em `osv-scanner.toml` com `reason` e `ignoreUntil` de no máximo 90 dias.

## Versões das ferramentas

Resolvidas em **2026-12-17** nas páginas oficiais de release (releases do GitHub e PyPI). Atualize versão **e** soma de verificação juntas, nas variáveis `env` de `security.yml`.

| Ferramenta | Versão | Fixada por |
|---|---|---|
| actions/checkout | v7.0.1 | SHA de commit |
| actions/setup-node | v7.2.0 | SHA de commit |
| actions/upload-artifact | v7.0.2 | SHA de commit |
| actions/dependency-review-action | v5.0.1 | SHA de commit |
| github/codeql-action (`upload-sarif`) | v4.39.7 | SHA de commit |
| ossf/scorecard-action | v2.6.0 | SHA do commit da tag anotada |
| gitleaks | v8.30.1 | SHA-256 do binário |
| OSV-Scanner | v2.8.0 | SHA-256 do binário |
| Trivy | v0.77.0 | SHA-256 do binário |
| actionlint | v1.7.12 | SHA-256 do binário |
| zizmor | 1.33.1 | hash da roda (PyPI) |
| Semgrep OSS | 1.189.0 | digest da imagem |

A imagem do Semgrep e as somas dos binários não são atualizadas pelo Dependabot; revise-as ao menos a cada trimestre.

## Limites e pendências

- **E2E real fora da CI.** Cenários E1 a E7 exigem OpenCode e credencial paga da Command Code. Documentado em [Estratégia de testes](../testes.md#o-que-não-roda-na-ci-e-por-quê).
- **Matriz de Node.** Só Node 26 (o `engines` exige `>=26`, a linha LTS atual). Sem macOS nem Windows: a política de permissões do estado (0600/0700) é específica de POSIX e não foi validada fora do Linux.
- **Sem bloqueio de rede.** O runner tem rede; "sem rede" é garantido por `fetch` injetado nos testes e pelo teste de higiene, não por isolamento do sistema.
- **CodeQL** é a configuração padrão do GitHub, não um workflow no repositório; não aparece em `required-checks` e é exigido pela regra `code_scanning`.
- **Fork e SARIF.** Em PR de fork o envio à aba Security é pulado (token somente leitura); os mesmos relatórios ficam como artefato e os jobs continuam bloqueando.
- **Primeira publicação npm.** O workflow `publish.yml` usa Trusted Publishing (OIDC); o pacote precisa existir no npmjs.com antes da primeira execução real.
