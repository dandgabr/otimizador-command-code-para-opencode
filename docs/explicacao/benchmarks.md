# Benchmarks e notas de qualidade

O piso de qualidade só faz sentido se cada modelo tem uma nota por tipo de tarefa. Esta página explica de onde vêm essas notas, como o código as lê, como atualizá-las e como o histórico local as ajusta.

## Tabela base e atualização automática

As notas vivem em [`data/quality-manual.json`](../../data/quality-manual.json), com `asOf` igual a **2026-12-17**. A tabela foi montada a partir de fontes públicas (Chatbot Arena, Artificial Analysis e Vals.ai) e normalizada para a escala de 0 a 1. Você pode atualizá-la com:

```bash
npm run ccr -- refresh-benchmarks --dry-run
npm run ccr -- refresh-benchmarks
```

O comando consulta a Arena e a Artificial Analysis (se `AA_API_KEY` estiver definida), preserva métricas curadas (incluindo Vals.ai) e não altera o arquivo quando nenhuma fonte responde com dados válidos.

Estrutura:

```jsonc
{
  "asOf": "2026-12-17",
  "source": "texto livre sobre a origem",
  "models": {
    "<id do modelo>": {
      "<categoria>": { "score": 0.0, "metrics": ["aa"], "imputed": false }
      // ou null, quando não há dado
    }
  }
}
```

- `score`: nota em [0, 1].
- `metrics`: rótulos de quais fontes contribuíram. O código só guarda; não os interpreta.
- `imputed`: `true` quando a nota é estimativa, não medição direta.

As dez categorias são `mecanica`, `geracao`, `bug`, `refatoracao`, `agentico`, `planejamento`, `busca`, `seguranca`, `frontend` e `testes`.

A tabela traz mais modelos do que o `pool` padrão usa (como `gpt-6.1-terra`, `google/gemini-4-argon`, `minimax/minimax-m4` e `qwen/qwen4-max`). As linhas extras não fazem mal: um modelo só concorre se estiver no `pool` e no catálogo.

## Como o código lê a tabela

Para um par (modelo, categoria):

1. Se há nota direta, usa-a e herda a marca `imputed` dela.
2. Se a categoria está ausente ou `null`, usa a **média das outras categorias** do modelo, multiplicada por **0,9**, e marca como imputada.
3. Se o modelo nem consta na tabela, usa **0,35**, também imputada. É um valor conservador: não é alto o bastante para o modelo vencer uma tarefa difícil, mas passa o piso da faixa 2 (0,35) no perfil `equilibrio`.

Um arquivo malformado (formato errado, nota fora de 0 a 1) faz o plugin desistir de decidir; o OpenCode segue normal.

## Normalização e ajuste por histórico

O plugin envolve a consulta de qualidade com `wrapQualityWithHistory` ([`src/adapters/history.ts`](../../src/adapters/history.ts)), que usa `adjustByHistory`:

- `adjustByHistory` corrige a nota pelo desempenho observado nas **suas** tarefas (`quality-history.json`, apenas contadores numéricos): mínimo de 10 tarefas por par (modelo, categoria), ajuste de no máximo ±20% e base neutra de 75% de sucesso. Erros HTTP de conta/cota não penalizam a qualidade do modelo.
- `percentileRank`, `eloWinProbability`, `combineMetrics` e `fitLinear` em `src/core/quality.ts` são usadas por `src/adapters/benchmarks/refresh.ts` ao normalizar e combinar os dados na execução de `ccr refresh-benchmarks`.

O comando `ccr refresh-benchmarks` ([`src/adapters/benchmarks/refresh.ts`](../../src/adapters/benchmarks/refresh.ts)) atualiza Arena e Artificial Analysis preservando as entradas curadas (como Vals.ai).

## Limites de interpretação

- **Benchmarks medem outra coisa que a sua tarefa.** Uma nota alta em uma categoria é um indicador, não uma garantia. É por isso que o sinal de fracasso sobe a faixa e que o ajuste por histórico local atua após 10 tarefas por par.
- **Notas imputadas são menos confiáveis.** `/router why` hoje não mostra se a nota usada era imputada; olhe o arquivo.
- **A tabela envelhece.** O campo `asOf` diz até quando ela vale. Modelos lançados depois entram com 0,35 até alguém atualizar o arquivo.

## Atribuição

- **Chatbot Arena (LMArena).** Dados do conjunto [`lmarena-ai/leaderboard-dataset`](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset), disponíveis sob a licença [Creative Commons Atribuição 4.0 (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/). As notas deste projeto derivam desses dados com adaptações: normalização para 0 a 1 e combinação com as outras fontes. Elas não representam a posição oficial da Arena.
- **Artificial Analysis** ([artificialanalysis.ai](https://artificialanalysis.ai)). Fonte citada. Quando `AA_API_KEY` está definida, `ccr refresh-benchmarks` consulta a API gratuita (dentro do limite de 100 requisições por dia).
- **Vals.ai** ([vals.ai](https://www.vals.ai)). Fonte citada, consultada manualmente.

A mesma atribuição consta no [README](../../README.md#atribuições).
