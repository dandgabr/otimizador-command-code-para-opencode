# Referência: configuração

Arquivo: `~/.config/opencode/commandcode-router.jsonc` (respeita `$XDG_CONFIG_HOME`). Formato JSONC: comentários e vírgula final são permitidos. O esquema está em [`src/adapters/config.ts`](../../src/adapters/config.ts) e é estrito: **chave desconhecida é erro**.

## Comportamento de carga

| Situação | Resultado |
|---|---|
| Arquivo ausente ou vazio | Padrões, sem aviso |
| JSONC com erro de sintaxe | Padrões **para tudo** (inclusive `onDemand: "never"`) e aviso |
| Chave desconhecida ou valor fora do limite | Padrões **para tudo** e aviso com o caminho da primeira falha |
| Arquivo válido | Valores do arquivo; o que faltar usa o padrão |

Releitura: a cada 60 segundos, sem reiniciar. Exceções em [Guia de configuração](../guias/configuracao.md#o-que-exige-reiniciar).

## Chaves

### Nível raiz

| Chave | Tipo | Padrão | Limites | Descrição |
|---|---|---|---|---|
| `profile` | `"economia"` \| `"equilibrio"` \| `"qualidade"` | `"equilibrio"` | | Perfil quando a variante do modelo `roteamento` não escolhe um |
| `onDemand` | `"never"` \| `"confirm"` \| `"auto"` | `"never"` | | Política de gasto fora do plano. Veja a nota abaixo |
| `goatQuotaOnly` | booleano | `false` | | Confere o modelo e a cota GOAT nas chamadas do provider `commandcode`. A geração principal de um modelo fixado manualmente é a exceção |
| `securityMode` | booleano | `false` | | Modo cibersegurança: o roteador só usa modelos sem controles sobre segurança da informação, e o gate HTTP bloqueia os demais. Veja a nota abaixo |
| `failover.enabled` | booleano | `false` | | Permite uma tentativa com outro modelo se o primeiro demorar ou reportar sobrecarga |
| `failover.firstResponseTimeoutMs.simple` | inteiro | `15000` | 100 a 300000 ms | Espera pelo início da resposta nas faixas 1–2 |
| `failover.firstResponseTimeoutMs.complex` | inteiro | `30000` | 100 a 300000 ms | Espera pelo início da resposta nas faixas 3–4 |
| `dailyOnDemandCapUsd` | número | `0` | 0 a 10000 | Teto diário em US$ para o on-demand. `0` desliga em qualquer modo |
| `classifier` | objeto | veja abaixo | | Classificador LLM auxiliar |
| `safeFallbackModel` | texto | `"claude-haiku-5-5"` | não vazio | Modelo usado quando o roteador está desligado ou não consegue decidir. É também o modelo-base do modelo virtual |
| `pool` | lista de textos | os 8 abaixo | ao menos 1 item, sem itens vazios | Modelos candidatos |
| `excludeModels` | lista de textos | `[]` | | Modelos removidos do `pool` |
| `allowanceOverrides` | mapa `modelo -> número` | `{}` | 0,01 a 1.000.000 US$/100 créditos | Recalibra o fator de crédito por modelo sem editar o código. Não expande `goatQuotaOnly` além da tabela embutida |
| `switchPenalty` | número | `0.15` | 0 a 2 | Sobretaxa relativa (0,15 = 15%) no custo de modelos diferentes do atual |
| `enabled` | booleano | `true` | | `false` desliga o roteamento: `roteamento` passa a usar `safeFallbackModel` |
| `ui.toast` | booleano | `true` | | Emite avisos para o plugin TUI (`plugins/ccr-tui.ts`) |
| `telemetry` | objeto | `{ "logPrompts": false }` | | Veja abaixo |

**Sobre `onDemand`.** O padrão é `"never"`, que bloqueia qualquer gasto fora do plano. `"confirm"` pede confirmação explícita por tarefa e modelo via `ctx.permission.assert` (`commandcode.ondemand`), revalidando configuração, saldo e sessão após a resposta; quando o host não oferece `permission.assert`, age como `"never"`. `"auto"` consulta o ledger diário (`on-demand-ledger.json`, com virada à meia-noite local) e só libera até `dailyOnDemandCapUsd`; se o ledger estiver ilegível ou for symlink, o gasto é tratado como desconhecido e bloqueado. A contabilização em `http.response` ocorre apenas quando a conta foi confirmada e o modelo está fora do plano. Detalhes em [Custo, créditos e janelas](../explicacao/custo-e-janelas.md#gasto-fora-do-plano).

Com `securityMode: true`, o roteador descarta do `pool` e do classificador os modelos marcados em [`src/adapters/commandcode/restrictions.ts`](../../src/adapters/commandcode/restrictions.ts) (hoje, prefixos `claude-`, `gpt-`, `o1-`/`o3-`/`o4-`, `openai/`, `gemini-` e `google/`). O modelo seguro é trocado pelo mais barato do plano que não é bloqueado. Uma chamada a modelo bloqueado recebe 403 (`security_mode_blocked`) antes de sair da máquina; um payload sem ID legível também é barrado. Se nenhum modelo liberado sobrar, o modelo virtual falha fechado. A lista é mantida à mão: confira-a quando um provedor mudar de política.

Com `goatQuotaOnly: true`, o roteador exige um modelo incluído no GOAT que conste na [tabela de cotas](../../src/adapters/commandcode/allowance.ts), saldo mensal positivo, margem nas janelas de 5 horas e semanal e saldo avulso zero. A checagem usa a credencial da requisição e também se aplica a chamadas auxiliares e de subagentes. O classificador LLM fica desligado.

Ao fixar um modelo Command Code diretamente na sessão principal, fora de `roteamento`, você delega a checagem de cota da geração principal ao provedor. Essa chamada pode consumir créditos avulsos conforme as configurações da sua conta. As regras de `securityMode` continuam valendo.

Com `failover.enabled: true`, o prazo começa após a checagem de cota, no envio da geração principal do modelo virtual. Texto ou o início de uma chamada de ferramenta encerra a espera. Se o modelo expirar ou reportar sobrecarga antes disso, o roteador o retira da seleção por 5 minutos e tenta uma vez o próximo modelo do plano. A cota é verificada novamente. O tempo observado em chamadas reais serve como critério de desempate por até 30 minutos. Use `/router why` para ver o motivo da troca. Cancelar a conexão local não confirma se o provedor interrompeu a geração ou a cobrança.

### `classifier`

| Chave | Tipo | Padrão | Limites | Descrição |
|---|---|---|---|---|
| `enabled` | booleano | `true` | | Liga o classificador LLM |
| `confidenceThreshold` | número | `0.6` | 0 a 1 | Abaixo desta confiança da heurística, o classificador é consultado (uma vez por tarefa) |
| `timeoutMs` | inteiro | `3000` | 200 a 10000 | Tempo máximo da chamada ao classificador |
| `models` | lista de textos | `["claude-haiku-5-5", "deepseek/deepseek-v4.1-flash"]` | ao menos 1 | Ordem de preferência. Escolhe-se o primeiro que exista no catálogo e esteja no plano e fora do pico; se todos estiverem em pico, o primeiro que exista e esteja no plano |

### `telemetry`

| Chave | Tipo | Padrão | Descrição |
|---|---|---|---|
| `logPrompts` | apenas `false` | `false` | Existe para deixar explícito que o log não guarda prompts. Qualquer outro valor é rejeitado |

### Pool padrão

```text
deepseek/deepseek-v4.1-flash
meta/muse-ember-1.1
claude-haiku-5-5
zai-org/GLM-5.3
moonshotai/Kimi-K3.1-Pro
claude-sonnet-5-5
claude-opus-5-5
claude-fable-5-2
```

Um modelo do `pool` só participa se também constar no catálogo da Command Code e for um modelo que o OpenCode conhece para o provider `commandcode`.

## Exemplo completo

```jsonc
{
  "profile": "equilibrio",
  "onDemand": "never",
  "goatQuotaOnly": false,
  "dailyOnDemandCapUsd": 0,
  "failover": {
    "enabled": true,
    "firstResponseTimeoutMs": {
      "simple": 15000,
      "complex": 30000
    }
  },
  "classifier": {
    "enabled": true,
    "confidenceThreshold": 0.6,
    "timeoutMs": 3000,
    "models": ["claude-haiku-5-5", "deepseek/deepseek-v4.1-flash"]
  },
  "safeFallbackModel": "claude-haiku-5-5",
  "excludeModels": [],
  "switchPenalty": 0.15,
  "enabled": true
}
```

## Outros caminhos e variáveis

| Item | Valor |
|---|---|
| Arquivo de configuração | `$XDG_CONFIG_HOME/opencode/commandcode-router.jsonc`; sem a variável, `~/.config/opencode/commandcode-router.jsonc` |
| Diretório de estado | `$XDG_STATE_HOME/commandcode-router/`; sem a variável, `~/.local/state/commandcode-router/` |
| Log de decisões | `decisions.jsonl` no diretório de estado (gira para `.1` ao passar de 1 MiB) |
| Ledger diário on-demand | `on-demand-ledger.json` no diretório de estado (modo 0600, total por dia local) |
| Histórico de qualidade | `quality-history.json` no diretório de estado (modo 0600, contadores por modelo e categoria) |
| Fila de avisos TUI | `notifications.jsonl` no diretório de estado (modo 0600, lida pelo plugin TUI) |
| Chave HMAC local | `hmac.key` no diretório de estado, 32 bytes, modo 0600 |
| Chave da Command Code | Conexão do provider no OpenCode; reserva: variável `CMD_API_KEY` |
| Tabela de qualidade | `data/quality-manual.json` no repositório (não é configurável pelo usuário) |

## Valores fixos no código (não configuráveis)

| Valor | Onde | Padrão |
|---|---|---|
| Cadência de releitura da configuração e do estado | `src/plugin/index.ts` | 60 s |
| Validade do catálogo de modelos | `src/plugin/index.ts` | 15 min |
| Validade da leitura de billing | `src/plugin/index.ts` | 5 min |
| Disjuntor do billing | `src/adapters/breaker.ts` | 3 falhas seguidas, 30 min desligado |
| Tempo máximo de espera do classificador no `resolve` | `src/plugin/engine.ts` | 1500 ms |
| Contexto mínimo exigido de um modelo | `src/plugin/engine.ts` | 60.000 tokens |
| Uso típico de uma chamada para estimar custo | `src/plugin/engine.ts` | 1000 de entrada, 400 de saída, 50.000 lidos do cache |
| Tamanho máximo de corpo de resposta | `src/adapters/http.ts` | 2 MiB |
| Timeout padrão de requisição | `src/adapters/http.ts` | 5 s (billing 4 s) |
| Prompt enviado ao classificador | `src/adapters/commandcode/classifier.ts` | até 2048 caracteres |
