# Estratégia de testes

Esta página descreve a estratégia completa. A seção [Estado atual](#estado-atual) diz o que já existe no repositório; o resto é meta.

Convenções: **U** unitário, **P** propriedade (fast-check), **I** integração (relógio e `fetch` falsos), **C** contrato contra fixtures gravadas, **M** mutação (Stryker), **E** ponta a ponta.

## Regras gerais
- O relógio é injetado (`Clock`) e trabalha só em UTC. A suíte roda sob `TZ=UTC`, `America/Sao_Paulo`, `America/New_York` e `Europe/Lisbon` com resultados idênticos.
- `fetch` falso por rota, contando chamadas. Fixtures anonimizadas em `tests/fixtures/` (sem orgId, e-mail, IDs ou tokens).
- **Segredo-canário:** a chave `sk-CANARY-…` não pode aparecer em logs, erros nem stack traces.
- Mutação: ≥ 85% em `core/` e `errors.ts`, ≥ 70% em `adapters/`.
- Cobertura: `core/` ≥ 90% linhas e funções, ≥ 85% ramos.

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
| Cobertura | `npm run test:cov` mede só `src/core/**`, com mínimos de 90% de linhas, funções e instruções e 85% de ramos; abaixo disso o comando falha |
| Propriedade (P) com fast-check | Em uso em alguns testes unitários (por exemplo `boundary.test.ts` e `classifier.test.ts`) |
| Integração (I) em `tests/integration/` e ponta a ponta (E) em `tests/e2e/` | Pastas **vazias**. Os cenários E1 a E7 estão especificados, mas não automatizados. O E2E foi feito à mão durante os spikes |
| Mutação (M) | O script `npm run mutate` e as dependências do Stryker existem, mas não há arquivo de configuração dele no repositório. As metas de mutação são objetivos, ainda não medidos |
| Matriz de fusos horários | Prevista; a suíte usa relógio injetado em UTC, e a execução sob vários `TZ` não está automatizada |
| Instalador (testes de idempotência e restauração) | Planejado junto com o instalador, que não existe |
| `ccr doctor` (E7) | Planejado, junto com a CLI |
| Meta de desempenho (`resolve` com p99 < 2 ms) | Meta; sem medição automatizada |

Como rodar:

```bash
npm test          # só os testes
npm run test:cov  # testes com cobertura (falha se abaixo dos mínimos)
npm run check     # tipos, lint e cobertura
```
