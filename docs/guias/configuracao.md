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

Esse é o padrão e hoje é a única configuração que muda o comportamento. `confirm` e `auto` são aceitos pelo validador, mas **não liberam gasto**: `confirm` age como `never` porque ainda não há como perguntar na interface, e `auto` espera um registro de gasto diário que ainda não existe, então o roteador trata o gasto como desconhecido e bloqueia. A chave existe para quando essas partes forem implementadas.

Mesmo com `never`, numa tarefa de faixa 3 ou 4 em que nenhum modelo do plano alcança o piso de qualidade e existe um modelo fora do plano com nota maior, a resposta de `/router why` traz um aviso com o nome dele. Você pode escolhê-lo à mão com `/model`; o roteador não o usa sozinho.

## O que exige reiniciar

- `pool` e `safeFallbackModel` são lidos também ao criar o modelo virtual (limite de contexto, capacidades e modelo-base). A seleção usa o valor novo em até um minuto, mas o modelo virtual só se atualiza ao reiniciar o OpenCode.
- Se você acabou de criar o arquivo e quer certeza de que foi lido, reinicie uma vez.

## Conferir o resultado

```text
/router status
```

Se houver `aviso:` mencionando configuração, leia a chave citada e corrija. Os avisos estão listados no [guia de diagnóstico](diagnostico.md#a-configuração-é-ignorada).
