# Referência: comando `/router`

O plugin registra o comando `router` no OpenCode. As respostas aparecem na sessão como mensagem sintética e **não** disparam uma chamada ao modelo. Subcomandos que alteram uma tarefa só funcionam depois que a sessão tem uma tarefa registrada, ou seja, depois da primeira mensagem enviada com o modelo `commandcode/roteamento`.

Fonte: método `command` em [`src/plugin/engine.ts`](../../src/plugin/engine.ts).

## Sintaxe

```text
/router [status | why | new | tier <1-4> | profile <perfil> | off | on]
```

Sem argumento equivale a `status`. Um subcomando desconhecido imprime a linha de uso.

## Subcomandos

| Subcomando | Efeito | Resposta |
|---|---|---|
| `status`, `why` ou vazio | Mostra o estado e a última decisão. Os dois nomes dão a mesma resposta | Veja o formato abaixo |
| `new` | Esquece a tarefa da sessão; a próxima mensagem abre uma tarefa nova | `a próxima mensagem abre uma tarefa nova.` |
| `tier <n>` | Fixa a faixa da tarefa atual em `n` (inteiro de 1 a 4) e força novo cálculo | `faixa fixada em n para esta tarefa.` |
| `profile <p>` | Muda o perfil da tarefa atual: `economia`, `equilibrio` ou `qualidade` | `perfil desta sessão: p.` |
| `off` | Desliga o roteador (vale para todas as sessões do processo) | `roteador desligado; o modelo "roteamento" usa <safeFallbackModel>.` |
| `on` | Religa. Não desfaz `enabled: false` do arquivo de configuração | `roteador ligado.` |

Respostas de erro: `uso: /router tier <1-4>` para argumento inválido, `uso: /router profile economia|equilibrio|qualidade` para perfil inválido, `ainda não há tarefa nesta sessão.` quando o subcomando precisa de uma tarefa e não há nenhuma.

### Duração dos ajustes

- `tier` e `profile` ficam presos **à tarefa**. Quando o roteador abrir uma tarefa nova (primeira mensagem, subagente, mudança de assunto detectada ou `/router new`), os dois são esquecidos. A mensagem de `profile` diz "desta sessão", mas o efeito termina na tarefa.
- `off` e `on` valem até o OpenCode reiniciar.
- A prioridade do perfil é: `/router profile` da tarefa, depois a variante do modelo escolhida no seletor, depois `profile` do arquivo de configuração.

## Formato da resposta de `status` e `why`

Sem decisão ainda na sessão:

```text
roteador ligado; sem decisão nesta sessão.
```

Com decisão:

```text
roteador ligado · plano individual-goat
tarefa <sessão>:<n>: faixa 2, categoria bug (confiança 0.67)
modelo: claude-haiku-5-5#medium · menor custo com qualidade ≥ 0.35
notas: 2026-12-17 (inclui Chatbot Arena, CC BY 4.0)
histórico: 10/12 tarefas
motivos: palavras da faixa 2: 2; palavras da faixa 3: 1
aviso: subagente: tarefa própria
```

| Linha | Conteúdo |
|---|---|
| 1 | `ligado` ou `desligado`; plano lido da conta, ou `desconhecido` |
| 2 | ID da tarefa, faixa efetiva (a fixada por `/router tier`, se houver), categoria e confiança da heurística. Mostra `?` antes de a classificação terminar |
| 3 | Modelo escolhido, `#variante` de raciocínio (como `low`, `medium` ou `high`) se o catálogo informar variantes para ele, e o motivo da seleção. A variante de raciocínio não é o perfil |
| 4 | Data de referência das notas (`asOf`). Acrescenta `(inclui Chatbot Arena, CC BY 4.0)` quando `source` cita a Arena |
| 5 | Contagem local `histórico: X/Y tarefas` (exibida apenas quando há pelo menos 10 tarefas registradas para o par modelo/categoria) |
| 6 | Pistas que levaram à faixa (omitida enquanto não há classificação) |
| 7 em diante | Uma linha `aviso:` por aviso acumulado na tarefa. Se a configuração foi ignorada, o aviso de configuração vem por último |

Motivos de seleção possíveis (campo `reason`):

| Motivo | Quando |
|---|---|
| `menor custo com qualidade ≥ X` | Caso normal; `X` é o piso efetivo |
| `ninguém atinge o piso X; melhor qualidade disponível` | Nenhum candidato elegível alcança o piso |
| `janela do plano esgotada; modelo mais barato` | Alguma janela (5 h ou semanal) está em 95% ou mais, ou foi marcada como excedida |
| `nenhum candidato elegível; modelo seguro` | Nada passou nos filtros (ferramentas, contexto, exclusões, plano) e o `safeFallbackModel` foi usado |

Avisos possíveis:

| Aviso | Origem |
|---|---|
| `subagente: tarefa própria` | A sessão é de um subagente |
| `sinal de fracasso: subindo uma faixa` | O usuário reclamou ou repetiu o pedido |
| `<tipo>: <modelo>` (ex.: `model_not_in_plan: claude-opus-5-5`) | Erro HTTP do provider interpretado |
| `tarefa crítica: <modelo> renderia mais, mas está fora do plano (<motivo>). Use /model para escolher.` | Faixa 3 ou 4, piso inalcançável no plano e um modelo fora do plano com nota maior |
| `on-demand recusado pelo usuário: <modelo>` | Em `onDemand: "confirm"`, o usuário negou a permissão `commandcode.ondemand` |
| `tarefa crítica: <modelo> indisponível após confirmação (<motivo>).` | O modelo deixou de ser elegível ou o limite diário foi atingido enquanto aguardava confirmação |

## Variantes do modelo virtual

O modelo `commandcode/roteamento` expõe as variantes `economia`, `equilibrio` e `qualidade`. Elas escolhem o perfil e aparecem no seletor de modelos do OpenCode, não no `/router`. Sem variante escolhida, vale o `profile` do arquivo de configuração.
