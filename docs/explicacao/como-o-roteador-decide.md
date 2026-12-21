# Como o roteador decide

Esta página explica o raciocínio por trás de cada escolha. Para os valores exatos e os nomes das constantes, veja a [referência do código](../referencia/estrutura-do-codigo.md#constantes-que-definem-o-comportamento).

## A ideia central

Todo plano da Command Code dá uma quantidade de créditos, e cada modelo gasta esses créditos num ritmo próprio. O roteador trata a escolha como um problema de custo com uma restrição:

> Entre os modelos que o plano inclui e que alcançam um **piso de qualidade** para esta tarefa, escolha o que gasta **menos créditos**.

Nada de "o melhor modelo sempre" e nada de "o mais barato sempre". O piso muda com a dificuldade da tarefa, com o perfil que você escolheu e com o quanto da cota do plano já foi consumido.

## O caminho de uma chamada

```mermaid
flowchart TD
    A["Chamada do OpenCode"] --> B{"Provider é commandcode?"}
    B -- "não" --> Z["Não toca em nada"]
    B -- "sim" --> C{"Chamada principal<br/>ou auxiliar?"}
    C -- "auxiliar: título, compactação, geração" --> D["Modelo mais barato do plano"]
    C -- "principal" --> E{"Modelo é roteamento?"}
    E -- "não, outro modelo fixado" --> Z
    E -- "sim" --> F{"Roteador desligado<br/>ou sem tarefa registrada?"}
    F -- "sim" --> G["safeFallbackModel"]
    F -- "não" --> H["Seleciona (ou reaproveita a decisão da tarefa)"]
```

Três regras de respeito ao usuário aparecem aí: outros provedores nunca são tocados, um modelo fixado por você nunca é trocado, e qualquer falha interna devolve o modelo seguro em vez de interromper o OpenCode.

## Passo 1: a tarefa

Cada mensagem é avaliada para saber se abre uma tarefa nova ou continua a atual. A faixa de complexidade (1 mecânica, 2 rotina, 3 difícil, 4 crítica) e a categoria são decididas **uma vez por tarefa** e só mudam por sinal de fracasso, `/router tier` ou resposta tardia do classificador. Como isso é feito está em [Complexidade por tarefa](complexidade-por-tarefa.md).

Fixar a decisão evita dois problemas: trocar de modelo no meio do trabalho (o que perde o cache de prompt) e gastar tempo reclassificando a cada passo de um agente.

Se o agente ativo é `plan`, a faixa mínima passa a ser 3, a menos que você tenha fixado outra com `/router tier`.

## Passo 2: o piso de qualidade

```text
piso = TIER_FLOOR[faixa] + PROFILE_DELTA[perfil] − 0,15 × (pressão − 1)
```

limitado ao intervalo de 0 a 1.

| Faixa | Piso base |
|---|---|
| 1 mecânica | 0 |
| 2 rotina | 0,35 |
| 3 difícil | 0,55 |
| 4 crítica | 0,75 |

O perfil soma −0,10 (`economia`), 0 (`equilibrio`) ou +0,10 (`qualidade`). A **pressão** vem das janelas de uso do plano (explicada em [Custo, créditos e janelas](custo-e-janelas.md#pressão-das-janelas)): quando você está gastando mais rápido do que o tempo passa, a pressão sobe e o piso desce, aceitando modelos mais baratos; quando sobra cota perto do reset, o piso sobe.

Exemplo: tarefa de faixa 3, perfil `equilibrio`, pressão neutra (1). Piso = 0,55. Com a tabela de notas atual, na categoria `bug`, passam do piso Kimi K3.1 Pro (0,715) e Claude Sonnet 5.5 (0,899) se ambos estiverem no plano. O DeepSeek (0,309), o Muse Ember (0,339) e o Haiku (0,192) ficam de fora.

## Passo 3: o filtro

Antes de comparar custo, um candidato precisa:

- aceitar chamada de ferramentas;
- ter contexto de pelo menos 60.000 tokens;
- não estar excluído (`excludeModels`, ou marcado como indisponível por erro recente);
- estar incluído no plano da conta (ou ter o on-demand liberado por `confirm` / `auto` dentro do teto diário).

## Passo 4: o custo

Para cada candidato que sobrou, o roteador estima uma chamada típica (1000 tokens de entrada, 400 de saída, 50.000 lidos do cache), calcula o custo em dólares com os preços do catálogo, aplica o pico do DeepSeek se for o caso e converte para créditos do plano multiplicando pelo fator de crédito do modelo. Se o modelo for diferente do que a tarefa já usa, soma `switchPenalty` (padrão 15%).

Entre os que passam do piso, vence o de menos créditos. Empate: maior qualidade, depois ordem alfabética do ID, para a escolha ser reproduzível.

## Passo 5: a variante de raciocínio

Modelos com níveis de raciocínio (por exemplo `low`, `medium`, `high`, `xhigh`, `max`) recebem uma variante conforme a faixa: faixa 1 usa a mais leve, faixa 4 a mais pesada, e as outras ficam em posições proporcionais no meio. O perfil `economia` desce um degrau; `qualidade` sobe um. Com cinco níveis e perfil `equilibrio`, as faixas 1 a 4 escolhem `low`, `medium`, `high` e `max`. Níveis `off` e `none` do catálogo são ignorados.

## Quando as coisas não se encaixam

| Situação | O que o roteador faz |
|---|---|
| Nenhum candidato alcança o piso | Escolhe o de maior qualidade entre os elegíveis. O motivo mostra "ninguém atinge o piso" |
| Faixa 3 ou 4, piso inalcançável, e há modelo fora do plano com nota maior | Mantém o do plano e deixa um aviso com o nome do outro. Não gasta sozinho |
| Uma janela do plano está em 95% ou mais | Ignora o piso e escolhe o mais barato |
| Nenhum candidato passa nos filtros | Usa `safeFallbackModel`, se estiver no pool e conhecido |
| Modelo escolhido sumiu da lista do OpenCode | Usa `safeFallbackModel` |
| A API devolve erro de plano ou limite | Marca o modelo ou a janela e recalcula na próxima chamada |
| Qualquer exceção interna | Devolve `safeFallbackModel` para o modelo virtual, nada para os demais |

## Chamadas auxiliares

Título de sessão, compactação de contexto e geração de texto auxiliar não precisam de qualidade alta. O roteador manda todas ao modelo mais barato do plano (estimado com 2000 tokens de entrada e 300 de saída), **mesmo que você tenha fixado outro modelo** para a conversa principal. Se o modelo da chamada já é o mais barato, não troca. Isso vale só para o provider `commandcode`.

## O que o roteador não faz

- Não escolhe modelo de outros providers.
- Não lê o conteúdo das respostas para avaliar se a tarefa deu certo; o sinal de fracasso vem do que você escreve ("não funcionou", pedido repetido) ou de lentidão/sobrecarga no failover. O histórico local (`quality-history.json`) guarda apenas contadores numéricos de sucesso/tentativas por par (modelo, categoria).
