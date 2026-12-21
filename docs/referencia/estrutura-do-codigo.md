# Referência: estrutura do código

O repositório é 100% TypeScript, sem etapa de build. O OpenCode carrega `src/plugin/index.ts` diretamente, usando a remoção de tipos do Node 26. Por isso o `tsconfig.json` liga `erasableSyntaxOnly`: nada de `enum`, `namespace` ou propriedades de parâmetro no construtor.

## Camadas

```mermaid
flowchart LR
    subgraph plugin["plugin (liga tudo ao OpenCode)"]
        IDX["index.ts"]
        ENG["engine.ts"]
    end
    subgraph adapters["adapters (mundo externo)"]
        CC["commandcode/*"]
        CFG["config.ts"]
        HTTP["http.ts"]
        STORE["store.ts"]
        BRK["breaker.ts"]
        BM["benchmarks/manual.ts"]
    end
    subgraph core["core (funções puras)"]
        SEL["selector"]
        PRC["pricing"]
        WIN["windows"]
        POL["policy"]
        QLT["quality"]
        CPX["complexity/*"]
    end
    IDX --> ENG
    IDX --> adapters
    ENG --> core
    ENG --> CC
    adapters --> core
```

Regra de dependência: `core/` não importa nada de fora de `core/` e não conhece a Command Code. Tudo que é específico do provider (aliases, pico, cotas, erros) entra por tipos que os adapters montam. `plugin/` é a única camada que conhece o OpenCode, e só `index.ts` importa tipos dele (`import type`; a dependência fica em `devDependencies`).

## `src/core`

| Arquivo | Responsabilidade |
|---|---|
| `types.ts` | Tipos de domínio: `Tier`, `Category`, `Profile`, `ModelInfo`, `PriceBand`, `PeakSchedule`, `TokenUsage`, `Clock`. Lista `CATEGORIES` |
| `pricing.ts` | `isPeak`, `selectPriceBand`, `costUsd`, `creditsFor`, `costCredits`. Pico em UTC; "acima de N" é estritamente `> N`; cache conta como entrada |
| `windows.ts` | `windowPressure` e `combinePressure`, a pressão das janelas de 5 horas e semanal |
| `selector.ts` | `selectModel`, `qualityFloor`, `pickVariant` e as constantes de piso |
| `quality.ts` | Funções de nota: `percentileRank`, `eloWinProbability`, `combineMetrics`, `fitLinear`, `adjustByHistory` |
| `policy.ts` | `decideOnDemand` (gasto fora do plano) e `localDayKey` |
| `complexity/heuristics.ts` | `classifyHeuristic`: faixa, categoria e confiança por regras |
| `complexity/keywords.ts` | Radicais por faixa e por categoria; marcadores de mudança de assunto |
| `complexity/boundary.ts` | `decideBoundary`: quando começa uma tarefa nova. Similaridade por cosseno |
| `complexity/escalation.ts` | Subida de faixa por sinal de fracasso (`registerFailure`, `isComplaint`, `isRepeat`) |

## `src/adapters`

| Arquivo | Responsabilidade |
|---|---|
| `config.ts` | Esquema `zod` da configuração e `loadConfig` com falha segura |
| `http.ts` | `requestText` (allowlist de hosts, só HTTPS, sem redirecionamento, timeout, corpo limitado), `redact`, `HttpError` |
| `breaker.ts` | `CircuitBreaker` para fontes instáveis |
| `store.ts` | Diretório de estado seguro, escrita atômica, log JSONL com rotação, chave HMAC, `pseudonym` |
| `benchmarks/manual.ts` | Lê `data/quality-manual.json` e responde nota por (modelo, categoria) |
| `commandcode/catalog.ts` | Converte o catálogo público da API em `ModelInfo[]` |
| `commandcode/billing.ts` | Lê créditos, janelas e assinatura (somente `GET`) |
| `commandcode/plan.ts` | Ordem dos planos e `isIncluded` |
| `commandcode/allowance.ts` | Fator de crédito por modelo (não confirmado) |
| `commandcode/peak.ts` | Regra de pico do DeepSeek |
| `commandcode/restrictions.ts` | Tabela de modelos com controles sobre segurança da informação e `blocksSecurityWork` (modo cibersegurança) |
| `commandcode/errors.ts` | `parseProviderError` |
| `commandcode/classifier.ts` | Chamada ao classificador LLM, validação da saída e `boundClassification` |

## `src/plugin`

| Arquivo | Responsabilidade |
|---|---|
| `engine.ts` | Classe `Engine`: estado por tarefa, `onPrompt`, `resolve`, `onHttpError`, `command`. Recebe todas as dependências por injeção e nunca lança exceção |
| `index.ts` | Entrada do plugin: lê chave, catálogo e billing, cria o modelo virtual, registra os hooks e o comando `/router` |

Hooks do OpenCode usados por `index.ts`: `model.transform` (cria `roteamento`), `session.hook('prompt')`, `experimental.model.resolve`, `model.request` (cabeçalho `x-cmd-zdr`), `http.response` e `command.transform`.

As pastas `src/cli/`, `src/plugin/hooks/` e `src/adapters/opencode/` existem vazias. A CLI `ccr` é planejada.

## Constantes que definem o comportamento

| Constante | Valor | Arquivo |
|---|---|---|
| `TIER_FLOOR` | faixa 1: 0, faixa 2: 0,35, faixa 3: 0,55, faixa 4: 0,75 | `core/selector.ts` |
| `PROFILE_DELTA` | economia: -0,10, equilíbrio: 0, qualidade: +0,10 | `core/selector.ts` |
| `PRESSURE_SHIFT` | 0,15 por unidade de multiplicador acima de 1 | `core/selector.ts` |
| `VARIANT_FRACTION` | faixa 1: 0, faixa 2: 0,34, faixa 3: 0,67, faixa 4: 1 | `core/selector.ts` |
| `DEFAULT_PRESSURE` | `k` 2, `min` 0,5, `max` 3, `excludeAt` 0,95 | `core/windows.ts` |
| `FIVE_HOUR_MS`, `WEEK_MS` | 5 h e 7 dias | `core/windows.ts` |
| `DEFAULT_BOUNDARY` | similaridade 0,08, mínimo de 5 palavras úteis | `core/complexity/boundary.ts` |
| `MAX_BUMPS` | 2 subidas de faixa por tarefa | `core/complexity/escalation.ts` |
| `DEFAULT_HISTORY` | mínimo 10 tarefas, ajuste máximo 20%, base 0,75 | `core/quality.ts` |
| `IMPUTED_WEIGHT_CAP` | 0,5 | `core/quality.ts` |
| `UNKNOWN_MODEL_SCORE` | 0,35 | `adapters/benchmarks/manual.ts` |
| `IMPUTATION_DISCOUNT` | 0,9 | `adapters/benchmarks/manual.ts` |
| `MAX_PROMPT_CHARS` | 2048 | `adapters/commandcode/classifier.ts` |
| `DEFAULT_CREDIT_FACTOR` | 5 (modelo fora da tabela) | `adapters/commandcode/allowance.ts` |
| `DEEPSEEK_PEAK` | 01–04 e 06–10 UTC, seg–sex, 2×, desde `2026-08-16T16:00:00Z` | `adapters/commandcode/peak.ts` |
| `MAX_SESSIONS`, `SESSION_TTL_MS` | 200 sessões, 24 h | `plugin/engine.ts` |

## Testes

Em `tests/unit/`, um arquivo por módulo; fixtures anonimizadas em `tests/fixtures/`. A estratégia está em [Estratégia de testes](../testes.md). `tests/integration/` e `tests/e2e/` existem vazias.

## Pontos de atenção

Itens do código atual que a documentação descreve como são, mas que podem ser revistos:

- **Funções de nota ainda sem uso.** `percentileRank`, `eloWinProbability`, `combineMetrics`, `fitLinear` e `adjustByHistory` estão implementadas e testadas, mas nada no plugin as chama. Servirão à atualização automática de benchmarks e ao ajuste por histórico, ambos planejados.
- **Pressão e custo.** O comentário do tipo `Pressure` diz que o multiplicador "multiplica o custo efetivo". Na prática o seletor o usa para deslocar o **piso de qualidade** (`qualityFloor`), não o custo. A explicação em [Custo, créditos e janelas](../explicacao/custo-e-janelas.md) segue o comportamento real.
- **Plano de usuário com nome desconhecido.** `planRank` devolve infinito para nomes que não conhece, e `isIncluded` compara `planRank(usuário) >= planRank(minimo)`. Um plano novo, ainda fora de `PLAN_ORDER`, passa a incluir todos os modelos. Para um `minimumPlan` desconhecido o efeito é o oposto (fora do alcance).
- **Catálogo e plano.** `includedInPlan` é calculado quando o catálogo é lido, com o plano que a conta tinha naquele momento, e o catálogo só é relido a cada 15 minutos. Uma mudança de plano pode levar até esse tempo para valer.
- **`refreshAfterSeconds`.** O catálogo informa quando ser relido; o parser lê o valor, mas o plugin usa um intervalo fixo de 15 minutos.
- **`npm run ccr` e `npm run mutate`.** O primeiro aponta para `src/cli/ccr.ts`, que não existe. O segundo chama o Stryker, mas não há arquivo de configuração dele no repositório.
