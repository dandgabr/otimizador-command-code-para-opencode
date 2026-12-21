# Roteador do Command Code para Open Code

[![CI](https://github.com/dandgabr/otimizador-command-code-para-opencode/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dandgabr/otimizador-command-code-para-opencode/actions/workflows/ci.yml)
[![Segurança](https://github.com/dandgabr/otimizador-command-code-para-opencode/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/dandgabr/otimizador-command-code-para-opencode/actions/workflows/security.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/dandgabr/otimizador-command-code-para-opencode/badge)](https://scorecard.dev/viewer/?uri=github.com/dandgabr/otimizador-command-code-para-opencode)
[![Licença: AGPL-3.0](https://img.shields.io/github/license/dandgabr/otimizador-command-code-para-opencode)](LICENSE)

Plugin do [OpenCode](https://opencode.ai) que escolhe, a cada tarefa, o modelo da [Command Code](https://commandcode.ai) mais barato que ainda dê conta dela.

Quem assina um plano da Command Code gasta créditos, não dólares, e cada modelo consome esses créditos num ritmo diferente. Uma renomeação de variável não precisa do mesmo modelo que uma revisão de arquitetura. O roteador olha o pedido, estima a dificuldade, consulta o que cada modelo custa agora (inclusive no horário de pico) e fica com o mais barato entre os que passam do piso de qualidade da tarefa.

> **Estado do projeto: versão 0.1.0, pré-lançamento.** O núcleo de decisão, o plugin principal, o plugin TUI de toasts, a CLI `ccr` (com `doctor`, `install`, `uninstall`, `refresh-benchmarks`, `calibrate` e `stats`), o ledger diário para on-demand, o ajuste por histórico local e o empacotamento npm (`dist/`) estão implementados e testados. O que permanece em aberto depende apenas de dados não documentados da Command Code e da primeira publicação manual no npm; veja [Limites conhecidos](#limites-conhecidos).

## O que ele faz

- Cria o modelo virtual `commandcode/roteamento`, com três variantes: `economia`, `equilibrio` e `qualidade`. Escolher esse modelo liga o roteamento.
- Para cada tarefa, estima a faixa de complexidade (1 a 4) e a categoria (bug, refatoração, segurança etc.) com regras locais. Só quando as regras ficam em dúvida consulta um classificador LLM barato, uma vez por tarefa.
- Escolhe o modelo de menor custo em créditos do plano cujo score de qualidade para a categoria alcança o piso da faixa.
- Pode trocar automaticamente de modelo se a resposta demorar a começar ou o provedor informar sobrecarga. O roteador cancela a primeira chamada e faz uma tentativa com o próximo modelo elegível. [Ativar e ajustar os prazos](docs/guias/configuracao.md#ativar-a-troca-automática-por-demora)
- A escolha manual de um modelo fixa a geração principal. Com `goatQuotaOnly: true`, a geração principal fixada manualmente segue sob as regras do provedor; chamadas roteadas, auxiliares e de subagentes continuam passando pela checagem local de cota.
- Oferece o modo cibersegurança (`securityMode: true`), que restringe o roteador, o classificador e o gate HTTP aos modelos fora da [lista local de prefixos restritos](src/adapters/commandcode/restrictions.ts) ([configuração](docs/referencia/configuracao.md#chaves)).
- Manda título de sessão, compactação e geração auxiliar para o modelo mais barato do plano, em qualquer modo.
- Não gasta fora do plano por padrão (`onDemand: "never"`). Quando configurado explicitamente, `confirm` pede confirmação via permissão do OpenCode por tarefa e modelo e `auto` usa o ledger diário local (`on-demand-ledger.json`) com teto em `dailyOnDemandCapUsd`. Créditos avulsos na conta nunca tornam modelos fora do plano "incluídos".
- Ajusta a nota de qualidade pelo histórico local de tarefas (`quality-history.json`, até ±20% após 10 tarefas por par modelo/categoria), exibe avisos de toast via plugin TUI (`ui.toast`, opcional) e inclui a atribuição da Chatbot Arena (CC BY 4.0) em `/router why`.
- Oferece a CLI `ccr` (`install`, `uninstall`, `doctor`, `calibrate`, `refresh-benchmarks` e `stats`) e pacote npm compilado em `dist/` com publicação automatizada via OIDC.

## Início rápido

Pré-requisitos: Node 26 ou mais novo, OpenCode v2.5.1 e o provider `commandcode` já conectado no OpenCode.

```bash
git clone <url-do-repositorio> commandcode-router
cd commandcode-router
npm install
npm run ccr -- install --tui
```

O instalador cria `plugins/ccr.ts` (e `plugins/ccr-tui.ts` com `--tui`) em `~/.config/opencode/plugins/` apontando para o código do repositório, fazendo backup de arquivos não gerenciados. Para copiar os arquivos em vez de referenciar o clone, use `--copy`.

Reinicie o OpenCode, escolha o modelo `commandcode/roteamento` e mande um pedido. Depois digite `/router why` para ver o que foi decidido ou rode `npm run ccr -- doctor` para verificar a instalação.

O passo a passo com verificação em cada etapa está em [Tutorial: primeira execução](docs/tutorial-primeira-execucao.md).

## Como funciona

```mermaid
flowchart TD
    P["Prompt do usuário"] --> M{"Modelo escolhido<br/>é commandcode/roteamento?"}
    M -- "não" --> K["Segue com o modelo fixado<br/>(título e compactação vão ao mais barato)"]
    M -- "sim" --> B{"É uma tarefa nova?"}
    B -- "não" --> R["Reaproveita a decisão da tarefa"]
    B -- "sim" --> H["Heurística local:<br/>faixa 1-4 e categoria"]
    H --> C{"Confiança abaixo<br/>do limiar?"}
    C -- "sim" --> L["Classificador LLM barato<br/>(ajusta a faixa em no máximo 1)"]
    C -- "não" --> S
    L --> S["Seletor"]
    S --> F["Piso de qualidade =<br/>faixa + perfil - pressão das janelas"]
    F --> Q["Entre os modelos do plano com nota acima do piso,<br/>escolhe o de menor custo em créditos"]
    Q --> O["Modelo e variante de raciocínio<br/>entregues ao OpenCode"]
    R --> O
```

O raciocínio completo, com os números de cada etapa, está em [Como o roteador decide](docs/explicacao/como-o-roteador-decide.md).

## Documentação

| Se você quer... | Leia |
|---|---|
| Rodar pela primeira vez | [Tutorial](docs/tutorial-primeira-execucao.md) |
| Ativar a troca automática ou limitar o uso à cota GOAT | [Guia de configuração](docs/guias/configuracao.md#ativar-a-troca-automática-por-demora) |
| Ajustar perfil, pool de modelos ou classificador | [Guia de configuração](docs/guias/configuracao.md) |
| Instalar a partir do código-fonte | [Guia de instalação local](docs/guias/instalacao-local.md) |
| Descobrir por que ele escolheu um modelo ou não funcionou | [Guia de diagnóstico](docs/guias/diagnostico.md) |
| Consultar chaves, padrões, comandos e erros | [Referência](docs/index.md#referência) |
| Entender as decisões de projeto | [Explicações](docs/index.md#explicação) |
| Contribuir, abrir issue ou entender a esteira de CI | [CONTRIBUTING](CONTRIBUTING.md), [Abrir uma issue](docs/guias/abrir-issues.md), [Esteira de CI](docs/referencia/esteira-ci.md) |
| Saber como as branches são protegidas | [Política de branches](docs/guias/politica-de-branches.md) |

O mapa completo está em [docs/index.md](docs/index.md).

## Limites conhecidos

Tudo o que foi planejado para o código local está implementado e coberto por testes unitários: núcleo de decisão, `onDemand` (`never`, `confirm` e `auto` com ledger diário), ajuste por histórico local, avisos de toast via plugin TUI, CLI `ccr` (`doctor`, `install`, `uninstall`, `refresh-benchmarks`, `calibrate` e `stats`), empacotamento npm (`dist/` via `tsconfig.build.json`) e workflow de publicação OIDC ([`.github/workflows/publish.yml`](.github/workflows/publish.yml)).

Os únicos pontos externos ou ainda não publicados são:

- Os **fatores de crédito por modelo** (quantos créditos cada dólar de uso consome). Vêm de uma página de preços e limites e estão em [`allowance.ts`](src/adapters/commandcode/allowance.ts), valendo para o plano GOAT. Podem ser sobrescritos em `allowanceOverrides` e auditados com `ccr calibrate`.
- O significado de **`monthlyCredits`**: não se sabe se o número é o que sobra ou o que já foi usado. O roteador lê o campo, mas não decide nada com ele. O comando `ccr calibrate --before-credits <n> --model <id> --usd <n>` permite sondar empiricamente essa semântica em duas leituras.
- A **API de billing** (`/v1/billing/credits` e `/v1/billing/subscriptions`) não tem contrato público. O roteador só faz requisições `GET`, e a fonte se desliga sozinha após três falhas seguidas.
- A **primeira publicação no npm** ainda não foi feita: o Trusted Publishing (OIDC) do npmjs.com exige que o pacote exista antes de configurar o workflow.

Se um dos pontos da Command Code mudar, o roteador degrada para valores neutros e continua escolhendo modelo; ele não bloqueia o uso.

## Segurança e privacidade em uma olhada

- A chave da Command Code só é enviada a `api.commandcode.ai`, por HTTPS, sem seguir redirecionamentos. Nunca é gravada em disco nem entra em logs; mensagens de erro passam por um filtro que a remove.
- Todas as chamadas do provider levam o cabeçalho `x-cmd-zdr: 1` (retenção zero de dados).
- O log de decisões (`decisions.jsonl`) guarda faixa, categoria, modelo e motivo. Não guarda o texto dos prompts.
- O classificador LLM só influencia a faixa, em no máximo um degrau para cima ou para baixo. Ele não escolhe modelo e não libera gasto.

Detalhes em [Segurança e privacidade](docs/explicacao/seguranca-e-privacidade.md). Para relatar uma vulnerabilidade, veja [SECURITY.md](SECURITY.md).

## Atribuições

As notas de qualidade usadas hoje estão em [`data/quality-manual.json`](data/quality-manual.json), com data de referência **2026-12-17**. A tabela é **manual**: foi montada à mão a partir de fontes públicas e normalizada para a escala de 0 a 1, então os números não são os originais de ninguém.

- **Chatbot Arena (LMArena)**, conjunto [`lmarena-ai/leaderboard-dataset`](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset), licença [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Os dados foram adaptados (normalizados e combinados com outras fontes).
- **[Artificial Analysis](https://artificialanalysis.ai)**, fonte citada para índices de desempenho.
- **[Vals.ai](https://www.vals.ai)**, fonte citada para avaliações por domínio.

As notas de qualidade podem ser atualizadas com `ccr refresh-benchmarks`, lendo Arena e Artificial Analysis pelas formas que cada uma permite e preservando as métricas curadas (como Vals.ai). Mais em [Benchmarks e notas de qualidade](docs/explicacao/benchmarks.md).

## Contribuindo

Veja o [CONTRIBUTING](CONTRIBUTING.md). Em uma linha: `npm run check` precisa passar. Todo PR passa por uma [esteira de CI](docs/referencia/esteira-ci.md) com o caderno de testes inteiro e os controles de segurança, e só entra na `main` com o status `required-checks` verde, uma aprovação e squash merge ([política de branches](docs/guias/politica-de-branches.md)).

- **Bug:** [abra uma issue de problema técnico](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=bug.yml).
- **Ideia ou funcionalidade:** [abra uma issue de funcionalidade](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=feature.yml).
- **Dúvida de uso:** [SUPPORT.md](SUPPORT.md).

## Segurança

Para relatar uma vulnerabilidade, **não abra issue pública**: use o [aviso privado de vulnerabilidade](https://github.com/dandgabr/otimizador-command-code-para-opencode/security/advisories/new). Escopo, prazos e porto seguro no [SECURITY.md](SECURITY.md).

## Conduta

Este projeto adota o [Código de Conduta do Contribuidor](CODE_OF_CONDUCT.md) (Contributor Covenant 2.1). Ao participar, você concorda em segui-lo.

## Licença

Distribuído sob a **GNU Affero General Public License v3.0** (`AGPL-3.0-only`). Os termos estão no arquivo [LICENSE](LICENSE). Se você oferecer uma versão modificada do plugin como serviço de rede, a AGPL exige que você disponibilize o código-fonte dessa versão aos usuários do serviço.
