# Custo, créditos e janelas de uso

## Créditos, não dólares

A Command Code cobra os planos em créditos. O mesmo dólar de uso consome créditos diferentes conforme o modelo: um dólar de Sonnet gasta bem mais da cota do plano do que um dólar de DeepSeek Flash. O roteador minimiza **créditos do plano**:

```text
créditos = dólares estimados × fator de crédito do modelo
```

Os dólares saem do catálogo público de preços da Command Code (por milhão de tokens: entrada, saída, leitura e escrita de cache). O fator de crédito vem de uma tabela local.

### Faixas de contexto

Alguns modelos têm preço diferente conforme o tamanho do contexto. A regra de corte é "acima de N" estritamente maior (`> N`): um contexto de exatamente 200.000 tokens ainda cai na faixa de baixo. Os tokens de cache, de leitura e de escrita, contam como entrada para escolher a faixa.

### Horário de pico do DeepSeek

Os modelos DeepSeek listados em `peak.ts` custam **2×** (inclusive o cache) entre 01h e 04h e entre 06h e 10h UTC, de segunda a sexta, a partir de `2026-08-16T16:00Z`. O cálculo é sempre em UTC: o fuso da sua máquina não interfere, e uma sexta à noite em São Paulo já pode ser sábado em UTC, fora do pico. Variantes `fast` e `ultrafast` que não estão na lista não têm pico.

No pico, o DeepSeek pode deixar de ser o mais barato e o roteador passa a escolher outro. Isso é o esperado.

## O que não está confirmado

Dois dados desta página **não têm confirmação** da Command Code e merecem desconfiança:

1. **Os fatores de crédito.** A tabela em [`allowance.ts`](../../src/adapters/commandcode/allowance.ts) parte da página de preços e limites e vale para o plano GOAT: para 100 créditos, o Sonnet rende US$ 10 de uso, o Haiku, o Muse Ember, o Opus e o Fable US$ 20, o Kimi e o GLM US$ 60 e o DeepSeek Flash US$ 100. O fator é `100 ÷ cota`. Um modelo fora da tabela recebe fator 5 (equivalente a US$ 20). Você pode sobrescrevê-los com `allowanceOverrides` na configuração e auditar modelos do plano sem fator com `ccr calibrate`.
2. **`monthlyCredits`.** O campo vem da API de billing e o roteador o lê, mas não se sabe se significa créditos restantes ou usados no mês. Por isso nenhuma decisão depende dele. O comando `ccr calibrate --before-credits <n> --model <id> --usd <n>` usa `probeBillingSemantics` para inferir essa semântica entre duas leituras.

A API de billing em si (`/v1/billing/*`) é **não documentada**. O roteador a usa só com `GET`, e tudo que depende dela degrada para valores neutros se ela falhar.

## Pressão das janelas

O plano tem uma janela de 5 horas e uma semanal, cada uma com um teto (`cap`) e um horário de reset. Os tetos vêm da API, nunca de uma tabela: nos testes com o plano GOAT eles eram 14 (5 horas) e 35 (semanal), mas isso pode variar por plano e ao longo do tempo.

A ideia é simples: se você já gastou mais da janela do que o tempo decorrido sugere, convém economizar; se gastou menos, pode ser generoso.

```text
decorrido = 1 − (reset − agora) / duração        (limitado a 0..1)
pressão   = 1 + 2 × (usado/teto − decorrido)     (limitado a 0,5..3)
```

Exemplos:

| Situação | Uso | Decorrido | Pressão | Efeito no piso |
|---|---|---|---|---|
| Gastando rápido | 60% | 40% | 1,4 | −0,06 |
| No ritmo | 50% | 50% | 1,0 | 0 |
| Sobrando cota | 10% | 50% | 0,5 (mínimo) | +0,075 |
| Gasto muito à frente do tempo | 90% | 10% | 2,6 | −0,24 |

Casos especiais:

- **Reset já passou:** a janela foi renovada, pressão neutra (1).
- **Teto zero, negativo ou ausente:** não dá para medir, pressão neutra. Se a API marcou a janela como `exceeded`, vale como esgotada.
- **Uso de 95% ou mais do teto, ou `exceeded`:** a janela é **esgotada**. O roteador ignora o piso e escolhe o modelo mais barato até o reset.
- **Sem horário de reset:** o "decorrido" é tomado igual ao uso, o que dá pressão 1.

As duas janelas se combinam pelo pior caso: vale a maior pressão e qualquer esgotamento exclui. O piso desloca 0,15 por unidade de pressão acima de 1 (ou abaixo, no sentido contrário).

Quando a API devolve erro 429, o roteador também considera a janela citada esgotada até o horário de reset informado, mesmo que o billing ainda não tenha atualizado. Veja [Erros da Command Code](../referencia/erros-command-code.md).

A leitura do billing é renovada a cada 5 minutos. Se falhar três vezes seguidas, o roteador desliga a consulta por 30 minutos e passa a usar pressão neutra.

## Gasto fora do plano

Modelos que o plano não inclui só custariam dinheiro de verdade. A política tem três modos:

| `onDemand` | Comportamento |
|---|---|
| `never` | Nega sempre. É o padrão |
| `confirm` | Pede confirmação via `ctx.permission.assert` (`commandcode.ondemand`) por tarefa e modelo; sem suporte do host, nega |
| `auto` | Libera dentro do teto diário `dailyOnDemandCapUsd`, consultando o ledger local `on-demand-ledger.json` |

A regra de política (`decideOnDemand`) está completa e testada no núcleo, com falha segura em todos os ramos: modo `never`, teto zero, estimativa inválida, gasto desconhecido (ledger corrompido, symlink ou erro de leitura; se o arquivo ainda não existir, o gasto do dia é `0`) ou acima do teto, tudo bloqueia. A contabilização em `http.response` usa `extractUsageFromBody` (JSON e SSE OpenAI/Anthropic) e grava apenas para modelos fora do plano com conta confirmada. Em `confirm`, o plugin revalida configuração, saldo e sessão após a resposta do usuário. Nenhuma ferramenta que o modelo de linguagem possa chamar altera essa política.

O roteador só considera o on-demand em tarefas de faixa 3 ou 4 em que nenhum modelo do plano alcança o piso e existe um modelo fora do plano com nota maior. Mesmo quando a política nega, ele avisa o nome do modelo para você escolher à mão com `/model`.

## Plano e modelos incluídos

Cada modelo do catálogo tem um plano mínimo. O roteador compara com o plano ativo da assinatura (`active`, `trialing` ou `past_due`) e só considera "incluídos" os modelos que o plano alcança. A ordem dos planos está em [Erros da Command Code](../referencia/erros-command-code.md#planos).

> **Créditos avulsos.** Créditos comprados ou gratuitos liberam o *acesso* a modelos fora do plano, mas não os tornam "incluídos": gastá-los é on-demand. Por isso `onDemand: "never"` continua bloqueando esses modelos mesmo com créditos na conta.
