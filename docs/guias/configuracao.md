# Guia: configurar o roteador

Tarefas comuns de configuração. Para a lista completa de chaves, tipos e limites, consulte a [referência de configuração](../referencia/configuracao.md).

O arquivo é `~/.config/opencode/commandcode-router.jsonc` (ou `$XDG_CONFIG_HOME/opencode/commandcode-router.jsonc`). Aceita comentários e vírgula sobrando. Sem arquivo, valem os padrões. O plugin relê o arquivo a cada 60 segundos, então a maior parte das mudanças dispensa reiniciar; as exceções estão [no fim da página](#o-que-exige-reiniciar).

## Antes de editar

O arquivo é validado por inteiro. **Se qualquer chave estiver errada, o plugin ignora o arquivo todo e usa os padrões**, inclusive `onDemand: "never"`, e mostra um aviso no final da resposta de `/router`. Chave desconhecida também conta como erro, então um erro de digitação não passa em silêncio. Depois de editar, rode `/router status` e confira se não há linha `aviso:`.

## Mudar o perfil padrão

```jsonc
{ "profile": "economia" }
```

Vale para sessões em que você escolheu `commandcode/roteamento` sem variante. Se escolher uma variante no seletor de modelos, ela tem precedência sobre o arquivo. Dentro de uma tarefa, `/router profile qualidade` tem precedência sobre as duas.

## Restringir os modelos candidatos

O roteador só escolhe entre os modelos da lista `pool`. Para trabalhar com menos opções:

```jsonc
{
  "pool": [
    "deepseek/deepseek-v4.1-flash",
    "claude-haiku-5-5",
    "claude-sonnet-5-5"
  ]
}
```

Um modelo só entra de fato se também existir no catálogo da Command Code e for conhecido pelo OpenCode. Para tirar um modelo sem reescrever a lista, use `excludeModels`:

```jsonc
{ "excludeModels": ["moonshotai/Kimi-K3.1-Pro"] }
```

Lembre que `safeFallbackModel` (padrão `claude-haiku-5-5`) precisa ser um modelo que o OpenCode conhece; ele é o que atende quando o roteador não consegue decidir.

## Reduzir trocas de modelo

Trocar de modelo no meio de uma tarefa custa o cache de prompt. O roteador soma uma sobretaxa ao custo de qualquer modelo diferente do atual:

```jsonc
{ "switchPenalty": 0.3 }
```

O padrão é `0.15` (15%). Zero desliga a sobretaxa.

## Ativar a troca automática por demora

No arquivo `~/.config/opencode/commandcode-router.jsonc`, acrescente a chave `failover`. Se o arquivo já tiver outras opções, mantenha-as e adicione `failover` dentro do mesmo objeto.

```jsonc
{
  "failover": {
    "enabled": true,
    "firstResponseTimeoutMs": {
      "simple": 15000,
      "complex": 30000
    }
  }
}
```

Só `"enabled": true` já ativa a troca com os prazos padrão. `simple` vale para as faixas 1–2 (15 segundos) e `complex` para as faixas 3–4 (30 segundos). Os valores são inteiros em milissegundos, de 100 a 300.000. A config é relida em até 60 segundos. Selecione `commandcode/roteamento` para usar a função. Para desativá-la, mude `failover.enabled` para `false`.

O prazo começa no envio da geração principal, depois da checagem de cota quando ela estiver ativa. O primeiro texto ou início de chamada de ferramenta encerra a espera. Sinais de conexão e raciocínio interno ainda contam como espera. Se o prazo vencer ou houver sobrecarga antes da resposta, o roteador cancela a primeira tentativa, pausa aquele modelo por 5 minutos e tenta uma vez o próximo elegível conforme qualidade, custo, horário e disponibilidade. Se a segunda tentativa falhar ou não houver alternativa elegível, o OpenCode exibe o erro.

Use `/router why` para conferir o modelo escolhido, o motivo da troca e o substituto. O cancelamento encerra a espera local. A cobrança de uso já iniciado depende da Command Code.

## Usar apenas a cota GOAT

Para restringir as chamadas da Command Code aos modelos elegíveis com cota confirmada no GOAT, acrescente esta chave ao mesmo arquivo. Ela pode ser usada junto com `failover`.

```jsonc
{ "goatQuotaOnly": true }
```

O plugin consulta a cota nas chamadas roteadas e auxiliares, inclusive na segunda tentativa. O modo exige saldo mensal, margem nas janelas de 5 horas e semanal e saldo avulso zero. Se a cota não puder ser confirmada ou não houver margem, a chamada é bloqueada. O classificador auxiliar fica desligado.

Se você fixar um modelo fora de `roteamento` na sessão principal, o provedor decide se aceita aquela geração. Ela pode usar créditos avulsos conforme as configurações da conta. Veja [os requisitos do modo GOAT](../referencia/configuracao.md#chaves).

## Ativar o modo cibersegurança

Para evitar modelos de provedores que aplicam controles sobre pedidos de segurança da informação, ative `securityMode`:

```jsonc
{ "securityMode": true }
```

Com o modo ativo, o roteador remove do `pool` e do classificador os modelos marcados em [`src/adapters/commandcode/restrictions.ts`](../../src/adapters/commandcode/restrictions.ts) e troca o `safeFallbackModel` pelo modelo liberado mais barato do plano.

O gate HTTP retorna `403` (`security_mode_blocked`) antes da requisição sair da máquina para qualquer modelo bloqueado — inclusive em seleção manual fora de `roteamento` — ou para payloads sem ID de modelo legível. A configuração é relida em até 60 segundos; se o arquivo ficar inválido com o modo ativo, a proteção é mantida. Detalhes na [referência de configuração](../referencia/configuracao.md#chaves).

## Desligar o classificador LLM

Se você não quer que nenhum trecho do prompt vá a um modelo auxiliar, desligue o classificador. A decisão passa a depender só das regras locais:

```jsonc
{ "classifier": { "enabled": false } }
```

Para classificar com mais ou menos frequência, ajuste `confidenceThreshold` (padrão `0.6`): quanto mais alto, mais tarefas passam pelo classificador. Em `1` praticamente toda tarefa passa. Veja em [Complexidade por tarefa](../explicacao/complexidade-por-tarefa.md) como a confiança é calculada.

## Desligar o roteador sem remover o plugin

Temporariamente, na sessão: `/router off`. Em definitivo, no arquivo:

```jsonc
{ "enabled": false }
```

Nos dois casos, o modelo `roteamento` passa a usar `safeFallbackModel`.

## Gasto fora do plano (on-demand)

```jsonc
{ "onDemand": "never", "dailyOnDemandCapUsd": 0 }
```

O padrão é `"never"`, que bloqueia qualquer gasto fora do plano. Você também pode escolher:

- `"confirm"`: pede confirmação via permissão do OpenCode (`commandcode.ondemand`) por tarefa e modelo. Se o host não oferecer `permission.assert`, age como `"never"`.
- `"auto"`: libera gasto apenas até `dailyOnDemandCapUsd` por dia local, usando o ledger `on-demand-ledger.json`. Se o arquivo estiver ilegível, corrompido ou for symlink, o gasto é tratado como desconhecido e bloqueado.

Em tarefas de faixa 3 ou 4, `/router why` pode indicar um modelo fora do plano com nota maior. Se `goatQuotaOnly` estiver ativo, chamadas roteadas, auxiliares e de subagentes continuam sujeitas à checagem local de cota; a geração principal de um modelo fixado manualmente na sessão principal segue sob as regras do provedor.

## Sobrescrever fatores de crédito (`allowanceOverrides`)

Para recalibrar o fator de cota (US$ por 100 créditos) de um modelo sem editar o código:

```jsonc
{
  "allowanceOverrides": {
    "claude-sonnet-5-5": 15
  }
}
```

Use `npm run ccr -- calibrate` para listar modelos do plano sem fator conhecido. Esse campo não amplia `goatQuotaOnly` além da tabela embutida.

## Avisos na interface (toasts)

Quando o plugin TUI estiver instalado (`npm run ccr -- install --tui`), os avisos aparecem como toast na interface. Para desligá-los:

```jsonc
{ "ui": { "toast": false } }
```

## O que exige reiniciar

- `pool` e `safeFallbackModel` são lidos também ao criar o modelo virtual (limite de contexto, capacidades e modelo-base). A seleção usa o valor novo em até um minuto, mas o modelo virtual só se atualiza ao reiniciar o OpenCode.
- Se você acabou de criar o arquivo e quer certeza de que foi lido, reinicie uma vez.

## Conferir o resultado

```text
/router status
```

Se houver `aviso:` mencionando configuração, leia a chave citada e corrija. Os avisos estão listados no [guia de diagnóstico](diagnostico.md#a-configuração-é-ignorada).
