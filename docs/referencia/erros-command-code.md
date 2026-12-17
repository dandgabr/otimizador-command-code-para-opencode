# Referência: erros da Command Code

Como o roteador interpreta respostas de erro do provider e o que faz em cada caso. Fonte: [`src/adapters/commandcode/errors.ts`](../../src/adapters/commandcode/errors.ts) e o método `onHttpError` de [`src/plugin/engine.ts`](../../src/plugin/engine.ts).

O plugin observa só as respostas não-2xx de chamadas do provider `commandcode`. Ele lê o corpo de uma cópia da resposta; o erro continua chegando ao OpenCode como sempre chegou. O roteador **não repete** a chamada que falhou: ele ajusta suas escolhas para a próxima.

## Formatos aceitos

O interpretador aceita três formatos e nunca lança exceção:

- OpenAI: `{"error": {"message": "...", "code": "...", "type": "..."}}`
- Anthropic: `{"type": "error", "error": {"type": "...", "message": "..."}}`
- Texto puro (os primeiros 500 caracteres viram a mensagem)

## Erros reconhecidos

O código verifica nesta ordem, e vale o primeiro que casar.

| Tipo interno | Como é reconhecido | Efeito no roteador |
|---|---|---|
| `model_not_in_plan` | Mensagem contém `MODEL_NOT_IN_PLAN` | O modelo sai das escolhas por **24 horas**. O plano mínimo citado na mensagem ("available in Provider and above plans") é extraído, mas só guardado no registro do erro |
| `premium_credits_exhausted` | Mensagem contém `PREMIUM_CREDITS_EXHAUSTED` | Modelo indisponível por **1 hora** |
| `usage_exceeded` | Código `USAGE_EXCEEDED` ou texto com `USAGE_EXCEEDED` | Modelo indisponível por **1 hora** |
| `rate_limited` | Status 429 ou código `RATE_LIMITED` | A janela citada fica bloqueada até o reset (veja abaixo) |
| `insufficient_credits` | Texto `insufficient credits` (sem diferenciar maiúsculas) ou código `RENEWAL_PENDING` | Modelo indisponível por **1 hora** |

Qualquer outro erro (400 comum, 500 etc.) é ignorado pelo roteador.

### Limite de taxa

O campo `rateLimit.window` pode ser `fiveHour`, `weekly` ou `daily`. O instante de reset vem de `rateLimit.reset` ou, se não houver, de um trecho `resets at <data>` na mensagem. O reset é aceito em segundos, milissegundos ou ISO-8601.

- Janela `weekly`: o roteador marca a janela semanal como esgotada até o reset.
- Qualquer outra (`fiveHour`, `daily` ou ausente): marca a janela de 5 horas.
- Sem horário de reset, o bloqueio dura **5 horas** a partir do erro.

Com uma janela bloqueada, a pressão do plano fica no máximo e o roteador ignora o piso de qualidade e escolhe o modelo mais barato (veja [Custo, créditos e janelas](../explicacao/custo-e-janelas.md)).

## O que acontece depois de qualquer erro reconhecido

1. A decisão da tarefa em andamento é marcada para recálculo na próxima chamada.
2. Um aviso `<tipo>: <modelo>` entra na lista de avisos da tarefa (visível em `/router why`).

As marcas de indisponibilidade ficam só em memória. Reiniciar o OpenCode as apaga.

## Planos

Os planos são comparados nesta ordem crescente, a mesma que o CLI oficial usa:

`individual-go` < `individual-go-v1` < `individual-goat` < `individual-pro` < `individual-pro-v1` < `individual-provider` < `individual-max` < `individual-ultra` < `teams-pro`

Um modelo está "incluído no plano" quando o plano do usuário é igual ou superior ao `minimumPlan` do modelo no catálogo, ou quando a conta tem créditos comprados ou gratuitos maiores que zero. Se o plano do usuário não pôde ser lido, nenhum modelo é considerado incluído. Dois casos de nome fora da lista merecem atenção: um `minimumPlan` desconhecido num modelo o deixa fora do alcance de qualquer plano conhecido, e um plano de usuário com nome desconhecido é tratado como o mais alto e inclui todos os modelos. O segundo caso é uma aresta conhecida, listada em [Estrutura do código](estrutura-do-codigo.md#pontos-de-atenção).

## Falhas da API de billing

Não passam por esta página: a consulta de conta (`GET /v1/billing/credits` e `/v1/billing/subscriptions`) tem seu próprio disjuntor. Três falhas seguidas desligam a consulta por 30 minutos, sem aviso ao usuário. Veja o [diagnóstico](../guias/diagnostico.md#o-plano-aparece-como-desconhecido).
