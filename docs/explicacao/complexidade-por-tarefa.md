# Complexidade por tarefa

O roteador precisa de duas respostas sobre cada tarefa: **quão difícil é** (faixa de 1 a 4) e **de que tipo é** (categoria). Ele as obtém em camadas, da mais barata para a mais cara: regras locais, depois, só se necessário, um classificador LLM.

## O que é uma tarefa

Uma tarefa é um trecho contínuo de trabalho sobre o mesmo assunto. A decisão de modelo vale para a tarefa inteira, o que mantém o cache de prompt aproveitável. Uma mensagem abre uma tarefa nova quando, nesta ordem:

1. É a primeira mensagem da sessão.
2. Vem de um subagente (cada subagente tem a sua tarefa).
3. Começa com um marcador de mudança de assunto (como "agora", "outra coisa", "novo assunto", "next task", "unrelated") e tem pelo menos 5 palavras úteis.
4. Se tem menos de 5 palavras úteis, é continuação curta: mesma tarefa.
5. Cita um arquivo que a tarefa atual já citou: mesma tarefa.
6. Caso contrário, compara com o texto da tarefa por similaridade de cosseno. Abaixo de 0,08 é assunto novo.

`/router new` também força uma tarefa nova, e a regra 6 é conservadora de propósito: na dúvida, mantém a tarefa, porque trocar de modelo sai caro. "Palavras úteis" são as de 3 ou mais letras que não estão numa lista de palavras vazias em português e inglês.

O texto acumulado da tarefa guarda no máximo os últimos 4000 caracteres.

## Camada 1: regras locais

A heurística lê no máximo os primeiros 20.000 caracteres do prompt, em minúsculas e sem acentos, e procura **radicais** que indicam cada faixa. Um radical vale se começa uma palavra; frases com espaço, como `race condition` ou `system design`, valem 1,5 em vez de 1.

| Faixa | Exemplos de radicais |
|---|---|
| 1 mecânica | renome, rename, grep, liste, resum, commit message, boilerplate, typo, traduz, docstring |
| 2 rotina | implement, adicion, crie, teste, corrig, fix, ajust, atualiz, endpoint, componente, funcao |
| 3 difícil | refator, debug, investig, por que, deadlock, race condition, vazamento, performance, otimiz, planej, migrar, flaky |
| 4 crítica | arquitetur, seguranca, vulnerab, threat, trade-off, auditoria, criptograf, autenticacao, autorizacao, lgpd, gdpr, incidente |

Além das palavras, entram sinais estruturais:

| Sinal | Efeito |
|---|---|
| 3 a 5 arquivos citados | +1,5 na faixa 3 |
| 6 ou mais arquivos | +1 nas faixas 3 e 4 |
| 3 ou mais blocos de código | +1 na faixa 3 |
| Contexto da sessão acima de 150.000 tokens | +0,5 na faixa 3 |
| Agente ativo é `plan` | +2 na faixa 3, e +2 na categoria `planejamento` |

A faixa vencedora é a de maior pontuação; em caso de empate vence a mais alta, porque errar para cima custa menos que errar para baixo numa tarefa crítica. Sem nenhum indício, a resposta é faixa 2 com confiança 0,2.

### Confiança

```text
margem   = (melhor − segundo) / melhor
força    = min(1, melhor / 3)
confiança = 0,5 × margem + 0,5 × força
```

Uma faixa vencedora isolada e com três ou mais pontos chega a confiança 1. Duas faixas empatadas dão margem zero, e a confiança cai a no máximo 0,5.

### Categoria

A categoria (`mecanica`, `geracao`, `bug`, `refatoracao`, `agentico`, `planejamento`, `busca`, `seguranca`, `frontend`, `testes`) sai da lista de radicais de cada uma, pelo maior número de acertos. Sem acerto, vale `mecanica` na faixa 1 e `geracao` nas outras.

## Camada 2: classificador LLM

Se a confiança da heurística ficar **abaixo do limiar** (`classifier.confidenceThreshold`, padrão 0,6) e o classificador estiver ligado, o roteador pergunta a um modelo barato. A pergunta acontece **no máximo uma vez por tarefa**, em segundo plano.

O que o classificador recebe e devolve é estreito de propósito:

- Recebe até 2048 caracteres do prompt, entre marcadores `<task>`, com a instrução fixa de tratá-lo como dado e ignorar ordens contidas nele. Marcadores `<task>` forjados no texto são removidos.
- Devolve só um JSON com `tier` (inteiro de 1 a 4) e `category` (uma das dez). Qualquer campo a mais, tipo errado, número como texto ou categoria desconhecida invalida a resposta inteira.
- O roteador limita o resultado a **±1 faixa em relação à heurística**. Se a heurística disse 2 e o modelo disse 4, vale 3. A categoria do classificador substitui a da heurística.
- Ele nunca escolhe modelo, nunca altera o perfil e nunca libera gasto.

O modelo do classificador é o primeiro da lista `classifier.models` que exista no catálogo e esteja no plano e **fora do horário de pico**. Se todos estiverem em pico, usa o primeiro que existe e está no plano. O pedido usa `x-cmd-zdr: 1` e `max_tokens` folgado, porque modelos de raciocínio gastam tokens pensando antes de responder.

Qualquer falha (rede, tempo esgotado, status de erro, resposta vazia ou inválida) devolve "nada", e o roteador fica com a heurística. Nenhuma falha do classificador interrompe o uso.

### O que acontece enquanto ele não responde

A primeira chamada principal da tarefa espera o classificador por até 1,5 segundo. Se ele não terminar nesse tempo, o roteador segue com a faixa da heurística e a categoria `geracao` (a categoria da heurística só é usada depois que a classificação conclui). Quando a resposta chega, a decisão é marcada para recálculo e a próxima chamada pode trocar de modelo.

## Camada 3: sinais de fracasso

Duas mensagens do usuário contam como sinal de que o modelo atual não resolveu:

- Uma **reclamação**: "não funcionou", "continua com erro", "ainda falha", "still broken", "didn't work" e variantes.
- Um **pedido repetido**: similaridade de cosseno de pelo menos 0,8 com a mensagem anterior (e mais de 3 palavras).

Cada sinal sobe a faixa efetiva em 1, até 2 subidas por tarefa e nunca acima de 4. A mensagem entra na mesma tarefa, em vez de abrir uma nova, e o roteador reavalia o modelo com o piso mais alto. O limite de 2 subidas impede que a insistência leve sempre ao modelo mais caro.

## Ajustes manuais

`/router tier <1-4>` fixa a faixa da tarefa atual e ignora a escalada por fracasso. Também vale para o agente `plan`: sem `/router tier`, o agente `plan` nunca fica abaixo da faixa 3.
