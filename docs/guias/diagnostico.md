# Guia: diagnosticar um problema

Sintomas comuns, o que olhar e como resolver. O diagnóstico combina `ccr doctor`, `ccr stats`, `ccr calibrate`, o comando `/router` e o log de decisões.

## Primeiro passo: rodar `ccr doctor` e `/router why`

```bash
npm run ccr -- doctor          # checagem local (Node, config, estado, notas, loader)
npm run ccr -- doctor --online # inclui catálogo e billing (se CMD_API_KEY estiver definida)
npm run ccr -- stats           # resume decisões, gasto on-demand do dia e histórico
```

Dentro do OpenCode:

```text
/router why
```

(`/router status` dá a mesma resposta.) A saída diz se o roteador está ligado, qual plano ele leu da conta (`desconhecido` se o billing falhou), a faixa e a categoria da tarefa, o modelo escolhido com o motivo, a data e atribuição das notas, o histórico local (quando há ≥ 10 tarefas) e os avisos acumulados. A [referência do comando](../referencia/comandos-router.md) detalha cada linha.

## O modelo `roteamento` não aparece

O plugin só cria o modelo virtual se achar pelo menos um modelo do provider `commandcode` no OpenCode. Verifique, nesta ordem:

1. O provider `commandcode` está conectado? Sem ele o plugin sai em silêncio.
2. O arquivo `plugins/ccr.ts` está no diretório certo e o caminho dentro dele é absoluto e existe? Um caminho errado faz o OpenCode falhar ao carregar o plugin.
3. As dependências estão instaladas (`npm install` no clone)? Sem `node_modules` o carregamento falha.
4. A versão do Node é 26 ou mais nova? Em versões anteriores o `.ts` não roda direto.
5. O arquivo `data/quality-manual.json` está no lugar? Sem ele o plugin desiste de decidir e o OpenCode segue normal, sem o modelo virtual.
6. Você reiniciou o OpenCode depois de instalar?

## `/router` diz "sem decisão nesta sessão"

O roteador só decide quando o modelo da sessão é `commandcode/roteamento`. Confira no seletor de modelos. Em uma sessão com outro modelo fixado ele não interfere, e é assim que deve ser.

Também acontece se você acabou de usar `/router new` e ainda não mandou outra mensagem.

## Ele sempre escolhe o mesmo modelo

Pode ser o esperado. A regra é "o mais barato que passa do piso", e para faixas 1 e 2 muitos modelos passam. Veja o campo `reason` do `/router why`: `menor custo com qualidade ≥ X` diz o piso. Para uma tarefa específica:

- `/router tier 3` fixa a faixa da tarefa em andamento e recalcula.
- `/router profile qualidade` sobe o piso em 0,10.

Se nada muda, o motivo pode ser `janela do plano esgotada; modelo mais barato`: quando uma janela de uso do plano passa de 95%, o roteador ignora o piso e escolhe o mais barato.

## O plano aparece como "desconhecido"

O estado da conta vem da API de billing, que não é documentada pela Command Code. Causas prováveis:

- A chave não foi encontrada. O plugin tenta a conexão do provider no OpenCode e, depois, a variável de ambiente `CMD_API_KEY`.
- O endpoint mudou de formato ou recusou a chave. Depois de três falhas seguidas, o roteador desliga a consulta por 30 minutos, sem aviso na tela. Reiniciar o OpenCode zera o contador.
- A conta não tem assinatura ativa (`active`, `trialing` ou `past_due`).

Sem o plano, nenhum modelo é considerado incluído e o roteador cai no `safeFallbackModel`. O uso continua funcionando, apenas sem otimização.

## A configuração é ignorada

Procure uma linha `aviso:` no final da resposta de `/router`. Os dois avisos possíveis:

- `configuração com JSONC inválido; usando os padrões (on-demand desligado)`: há erro de sintaxe (chave sem aspas, chaves desbalanceadas, texto solto). Comentários e vírgula final são aceitos.
- `configuração inválida (caminho: mensagem); usando os padrões (on-demand desligado)`: a sintaxe está certa, mas uma chave desconhecida ou um valor fora do limite foi encontrado. O trecho entre parênteses indica o primeiro problema, por exemplo `classifier.timeoutMs`. Confira os limites na [referência](../referencia/configuracao.md).

Corrija e espere até um minuto, ou reinicie.

## Um modelo parou de ser escolhido

O roteador marca modelos como indisponíveis quando a API reclama:

| Erro recebido | Efeito |
|---|---|
| Modelo fora do plano (`MODEL_NOT_IN_PLAN`) | Fica fora das escolhas por 24 horas |
| Créditos insuficientes, uso excedido, créditos premium esgotados | Fica fora por 1 hora |
| Limite de taxa (429) | A janela correspondente é tratada como esgotada até o horário de reset informado (se faltar, 5 horas) |

A tabela completa está em [Erros da Command Code](../referencia/erros-command-code.md). Essas marcas vivem na memória do plugin: reiniciar o OpenCode as apaga. O aviso aparece como linha `aviso: <tipo>: <modelo>` em `/router why`.

## Modelos mais caros que o esperado

Revise, na ordem:

1. **Horário de pico.** Os modelos DeepSeek custam o dobro das 01h às 04h e das 06h às 10h UTC, de segunda a sexta. Nessa janela outro modelo pode ficar mais barato em créditos.
2. **Piso não alcançado.** Se o motivo é `ninguém atinge o piso`, o roteador pegou o de maior nota, que costuma ser caro. Com a tabela de notas atual isso é comum em segurança e arquitetura.
3. **Fatores de crédito.** Os fatores por modelo [não estão confirmados](../explicacao/custo-e-janelas.md#o-que-não-está-confirmado). Rode `npm run ccr -- calibrate` para auditar modelos sem fator e ajuste com `allowanceOverrides` se necessário.

## Ler o log de decisões

```bash
tail -n 5 ~/.local/state/commandcode-router/decisions.jsonl | jq .
```

Cada linha tem `at`, `task`, `tier`, `category`, `profile`, `modelId`, `variant` (se houver), `credits`, `reason`, `notices` e `session`. `task` e `session` são identificadores derivados por HMAC, nunca os originais. O arquivo gira para `decisions.jsonl.1` ao passar de 1 MiB.

Se o arquivo não existe, o diretório de estado não pôde ser criado com as permissões exigidas (0700, do seu usuário, sem ser link simbólico). O roteamento continua; só o log fica de fora.

## Mais ajuda

Abra uma issue com a resposta de `/router why`, a versão do OpenCode e a do Node. Não cole chaves, nem o conteúdo do `hmac.key`, nem trechos de prompts privados.
