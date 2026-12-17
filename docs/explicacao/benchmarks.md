# Benchmarks e notas de qualidade

O piso de qualidade só faz sentido se cada modelo tem uma nota por tipo de tarefa. Esta página explica de onde vêm essas notas, como o código as lê e o que ainda não está pronto.

## Estado atual: tabela manual

As notas vivem em [`data/quality-manual.json`](../../data/quality-manual.json), com `asOf` igual a **2026-12-17**. A tabela foi montada à mão a partir de fontes públicas (Chatbot Arena, Artificial Analysis e Vals.ai) e normalizada para a escala de 0 a 1. Não há ainda nenhuma atualização automática: se um modelo novo sair ou uma nota mudar, é preciso editar o arquivo.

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

## Como as notas deveriam ser produzidas

O núcleo já tem as peças para uma atualização automatizada, mas elas ainda não estão ligadas ao plugin:

- `percentileRank` posiciona um valor dentro de um **pool fixo** de referência, para que incluir ou tirar um modelo do roteador não desloque as notas dos outros.
- `eloWinProbability` converte um rating Elo (usado pela Arena) em probabilidade de vitória contra uma âncora.
- `combineMetrics` faz média ponderada com **decaimento por idade** (meia-vida de 90 dias) e limita o peso de métricas imputadas a 0,5.
- `fitLinear` ajusta uma reta para imputar uma nota a partir do índice geral.
- `adjustByHistory` corrige a nota pelo desempenho observado nas **suas** tarefas: mínimo de 10 tarefas por par (modelo, categoria), ajuste de no máximo ±20% e base neutra de 75% de sucesso.

O desenho previsto nas [decisões de projeto](../decisoes.md#d3-qualidade) é atualizar a Arena e a Artificial Analysis por um comando (`ccr refresh-benchmarks`, **planejado**, ainda não existe) e manter a Vals.ai manual. Enquanto isso não existe, a tabela é o único canal.

## Limites de interpretação

- **Benchmarks medem outra coisa que a sua tarefa.** Uma nota alta em uma categoria é um indicador, não uma garantia. É por isso que o sinal de fracasso sobe a faixa e que o ajuste por histórico está previsto.
- **Notas imputadas são menos confiáveis.** `/router why` hoje não mostra se a nota usada era imputada; olhe o arquivo.
- **A tabela envelhece.** O campo `asOf` diz até quando ela vale. Modelos lançados depois entram com 0,35 até alguém atualizar o arquivo.

## Atribuição

- **Chatbot Arena (LMArena).** Dados do conjunto [`lmarena-ai/leaderboard-dataset`](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset), disponíveis sob a licença [Creative Commons Atribuição 4.0 (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/). As notas deste projeto derivam desses dados com adaptações: normalização para 0 a 1 e combinação com as outras fontes. Elas não representam a posição oficial da Arena.
- **Artificial Analysis** ([artificialanalysis.ai](https://artificialanalysis.ai)). Fonte citada. A previsão é consumir só a API gratuita, dentro do limite de 100 requisições por dia.
- **Vals.ai** ([vals.ai](https://www.vals.ai)). Fonte citada, consultada manualmente.

A mesma atribuição consta no [README](../../README.md#atribuições).
