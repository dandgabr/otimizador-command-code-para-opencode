# Estratégia de testes

Esta página descreve a estratégia completa. A seção [Estado atual](#estado-atual) diz o que já existe no repositório; o resto é meta.

Convenções: **U** unitário, **P** propriedade (fast-check), **I** integração (relógio e `fetch` falsos), **C** contrato contra fixtures gravadas, **M** mutação (Stryker), **E** ponta a ponta.

## Regras gerais
- O relógio é injetado (`Clock`) e trabalha só em UTC. A suíte roda sob `TZ=UTC`, `America/Sao_Paulo`, `America/New_York` e `Europe/Lisbon` com resultados idênticos.
- `fetch` falso por rota, contando chamadas. Fixtures anonimizadas em `tests/fixtures/` (sem orgId, e-mail, IDs ou tokens).
- **Segredo-canário:** a chave `sk-CANARY-…` não pode aparecer em logs, erros nem stack traces.
- Mutação: ≥ 85% em `core/` e `errors.ts`, ≥ 70% em `adapters/`.
- Cobertura: 100% de linhas, ramos, funções e instruções em `src/**` (exceto `src/cli/**`, quando existir).

## Casos obrigatórios (resumo)
- **Pico DeepSeek:** 00:59:59, 01:00:00, 03:59:59, 04:00:00, 05:59:59, 06:00:00, 09:59:59, 10:00:00 UTC; sexta→sábado (sexta 22:00 em São Paulo é sábado 01:00 UTC, fora do pico); vigência em `2026-08-16T16:00Z`; transições de horário de verão sem efeito.
- **Faixas de contexto:** 99.999, 100.000, 100.001, 199.999, 200.000, 200.001.
- **Janelas:** uso em 0, 94,99, 95, 100% e acima do teto; `cap = 0`; `resetAt` no passado ou ausente.
- **Billing:** 401, 404, schema alterado, timeout → fonte desliga, um único aviso, usa o ledger.
- **Erros:** variantes de `MODEL_NOT_IN_PLAN`, `RATE_LIMITED` com `reset` em s/ms/ISO, `insufficient credits`, `USAGE_EXCEEDED`.
- **Classificador:** JSON inválido, tier 0/5/"3"/2.5/null, categoria desconhecida, injeção de prompt, timeout de 3 s, 429; no máximo uma chamada por tarefa.
- **Entradas:** prompt vazio, de 1 MB, emoji, CJK, árabe, NUL.
- **Estado:** arquivo truncado/binário/versão errada, ENOSPC, `.tmp` órfão, `opencode.db` travado (hash e mtime inalterados).
- **Instalador:** idempotente, preserva comentários JSONC, restaura byte a byte.
- **Desempenho:** `resolve` sem I/O e p99 < 2 ms em 10 mil chamadas.

## Critérios de aceite por decisão
| Decisão | Critério |
|---|---|
| D1 | ≤ 1 chamada de classificador por tarefa; nenhuma com confiança ≥ θ; fronteira com precisão ≥ 0,9 e recall ≥ 0,8 em 100 diálogos pt/en rotulados |
| D2 | O seletor devolve o mínimo de créditos com qualidade ≥ piso, igual a um oráculo de força bruta |
| D3 | Notas em [0, 1]; ajuste ≤ ±20%; imputações marcadas |
| D4 | Nenhuma falha de billing ou ledger bloqueia a resposta |
| D5 | `tsc --strict` limpo; TSDoc em todo export; `resolve` sem I/O |
| D6 | Plugin carrega pelo caminho local; instalador idempotente e reversível |
| D7 | Com `never`, nenhuma chamada fora do plano; com `auto`, gasto do dia ≤ teto |
| D8 | Modelo fixo intacto; título e compactação no mais barato; fallback do modelo virtual funciona |

## E2E (smoke)
Isolado com `opencode run --standalone`, `OPENCODE_CONFIG_DIR`, `XDG_DATA_HOME` e `XDG_STATE_HOME` temporários; o hash de `~/.config/opencode` deve ficar igual. Fora do pico do DeepSeek.

| # | Cenário | Verificação |
|---|---|---|
| E1 | `-m commandcode/roteamento "Responda só: ok"` | log de decisão: faixa 1 e modelo barato |
| E2 | `-m commandcode/claude-haiku-5-5` | modelo intacto; título no mais barato |
| E3 | `roteamento` com variante `economia` | perfil aplicado |
| E4 | relógio em pico (seam só no build de teste) | DeepSeek trocado por Muse |
| E5 | θ = 1 | uma chamada ao classificador com `x-cmd-zdr` |
| E6 | plugin removido com o modelo virtual declarado | cai no modelo real, sem erro |
| E7 | `ccr doctor` | exit 0 |

Custo estimado: US$ 0,01 a 0,02 por execução; teto de US$ 0,05 conferido por `opencode stats --json`.

## Estado atual

| Item | Situação |
|---|---|
| Testes unitários (U) em `tests/unit/` | Existem, um arquivo por módulo de `core/` e dos adapters, mais o motor (`engine.test.ts`). Rodam com `npm test` |
| Fixtures anonimizadas em `tests/fixtures/` | Existem: catálogo, créditos e assinatura |
| Cobertura | `npm run test:cov` mede `src/**` (menos `src/cli/**`) e exige 100% de linhas, ramos, funções e instruções; abaixo disso o comando falha |
| Propriedade (P) com fast-check | Em uso em alguns testes unitários (por exemplo `boundary.test.ts` e `classifier.test.ts`) |
| Integração (I) em `tests/integration/` e ponta a ponta (E) em `tests/e2e/` | Pastas **vazias**. Os cenários E1 a E7 estão especificados, mas não automatizados. O E2E foi feito à mão durante os spikes |
| Mutação (M) | `npm run mutate` roda o Stryker (`stryker.config.json`) sobre `src/core/**` e `src/adapters/commandcode/errors.ts` e falha abaixo de 85%. Última medição local: 98,95% |
| Matriz de fusos horários | `npm run test:tz` roda a suíte inteira sob `UTC`, `America/Sao_Paulo`, `America/New_York` e `Europe/Lisbon` |
| Instalador (testes de idempotência, backup, symlink e restauração) | Implementado em `tests/unit/install.test.ts` (inclui suporte a `src/` e `dist/`) |
| `ccr doctor`, `calibrate`, `refresh-benchmarks`, `stats` e CLI | Implementados em `tests/unit/doctor.test.ts`, `calibrate.test.ts`, `benchmarks-refresh.test.ts` e `cli-ccr.test.ts` |
| Meta de desempenho (`resolve` com p99 < 2 ms) | Medida em `tests/unit/resolve-performance.test.ts` (10 mil chamadas, sem I/O) |

Como rodar:

```bash
npm test          # só os testes
npm run test:cov  # testes com cobertura (falha se abaixo dos mínimos)
npm run check     # tipos, lint e cobertura
npm run test:tz   # a suíte sob quatro fusos horários
npm run mutate    # mutação (Stryker)
```

Além dos testes de comportamento, `tests/unit/src-hygiene.test.ts` (imports permitidos e ausência de `eval`), `tests/unit/ci-workflows.test.ts` (política de segurança dos workflows), `tests/unit/check-licenses.test.ts` e `tests/unit/check-lockfile.test.ts` guardam a cadeia de suprimentos.

## Caderno de testes na esteira de CI

Cada item do caderno e o job do GitHub Actions que o executa antes do merge. O job `required-checks` agrega todos e é o único status exigido (veja a [referência da esteira](referencia/esteira-ci.md)).

| Item do caderno | Job | Comando equivalente local |
|---|---|---|
| Unitário (U), propriedades (P), contrato com fixtures (C), integração (I) | `verificar` | `npm run test:cov` |
| Segredo-canário (`sk-CANARY-…`) | `verificar` | `npx vitest run tests/unit/secrets.test.ts` |
| Cobertura de 100% em `src/**` | `verificar` | `npm run test:cov` |
| Tipos estritos (D5) e lint | `verificar` | `npm run typecheck && npm run lint` |
| Matriz de fusos horários | `fusos` | `npm run test:tz` |
| Desempenho: `resolve` sem I/O, p99 < 2 ms | `desempenho` | `npx vitest run tests/unit/resolve-performance.test.ts` |
| Mutação ≥ 85% em `core/` e `errors.ts` | `stryker` (`mutation.yml`) | `npm run mutate` |
| Fixtures sem orgId, e-mail, IDs ou tokens | `segredos` (gitleaks e `check-personal-data.sh`) | veja [Rodar a esteira localmente](guias/rodar-a-esteira-localmente.md) |
| Nenhuma credencial da Command Code exigida | `verificar` e testes de `ci-workflows` | o passo falha se `CMD_API_KEY` existir |
| `src/` sem módulos proibidos nem `eval` | `verificar` (`src-hygiene.test.ts`) | `npx vitest run tests/unit/src-hygiene.test.ts` |

As metas de mutação em `adapters/` (≥ 70%) são cobertas na prática pelo mesmo comando: o Stryker só muta `errors.ts` entre os adapters, e o limite que quebra a esteira é 85% sobre o conjunto.

### O que não roda na CI, e por quê

| Item | Motivo | Verificação |
|---|---|---|
| **E2E real (E1 a E7)** com `opencode run --standalone` | Exige o binário do OpenCode e uma **credencial paga** da Command Code (cada execução custa de US$ 0,01 a 0,02). A CI é pública, aberta a PRs de forks, e não pode ter segredo: um PR malicioso o exfiltraria. Também depende de horário (fora do pico do DeepSeek) e de uma API não documentada | **Manual, local, antes de cada release**, por quem tem a chave, seguindo a tabela [E2E (smoke)](#e2e-smoke) acima. Registre no PR de release a saída de `opencode stats --json` (teto de US$ 0,05) |
| Precisão e recall da fronteira de tarefa em 100 diálogos rotulados (D1) | Conjunto rotulado ainda não existe | Planejado |
| Revisão de dependências do PR, CodeQL e Scorecard | Dependem do GitHub (grafo de dependências, configuração padrão, publicação do resultado) | Só rodam lá |

A CI prova que a lógica se comporta contra um `fetch` e um `ctx` falsos. Ela **não** prova que a API da Command Code ainda responde como as fixtures: essa deriva só aparece no E2E manual.
