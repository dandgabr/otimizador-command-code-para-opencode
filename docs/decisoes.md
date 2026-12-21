# Decisões de projeto (ADR consolidada)

Registro das decisões do brainstorm de 17/12/2026. O plano completo, com a pesquisa e as revisões, está em `~/.claude/plans/`. Esta página guarda só o que precisa sobreviver ao código.

Cada decisão termina com uma linha **Estado**, que compara o texto com o código atual. "Implementado" quer dizer que existe e tem teste; "planejado" quer dizer que não existe no repositório. A visão geral para quem usa o plugin está no [README](../README.md) e no [índice da documentação](index.md).

| Decisão | Estado resumido |
|---|---|
| D1 Complexidade e fronteira | Implementada, com duas diferenças (abaixo) |
| D2 Função de custo | Implementada; a pressão desloca o piso, não o custo |
| D3 Qualidade | Implementada (tabela manual, `ccr refresh-benchmarks` e ajuste por histórico local) |
| D4 Estado da conta | Implementada (billing, erros e ledger diário local; `monthlyCredits` segue não confirmado) |
| D5 Linguagem e execução | Implementada (plugin em TS direto, CLI `ccr` e build `dist/` só para npm) |
| D6 Empacotamento | Implementada (`ccr install` com referência/`--copy`, `dist/` e workflow OIDC; 1ª publicação pendente) |
| D7 Gasto fora do plano | Implementada (`never`, `confirm` via `ctx.permission.assert` e `auto` com ledger diário) |
| D8 Modo Roteamento | Implementada (inclui atribuição Arena em `/router why` e toasts via plugin TUI) |

## D1. Complexidade e fronteira de tarefa
- Heurística em código primeiro (`core/complexity/heuristics.ts`). Se a confiança ficar abaixo do limiar θ, **um** classificador LLM barato roda **uma vez por tarefa**.
- O classificador só pode influenciar a **faixa** (1 a 4) e a categoria. Ele nunca escolhe modelo, nunca habilita gasto extra e sobe no máximo +1 acima da heurística, salvo sinal de fracasso.
- Tarefa nova = primeira mensagem da sessão, subagente, `/router new` ou mudança de assunto detectada (TF-IDF, arquivos citados, marcadores). Uma tarefa nova só troca de modelo se a faixa ou a categoria mudarem.

**Estado.** Implementada, com duas diferenças. (1) O classificador ajusta a faixa em **±1** (para cima ou para baixo) em relação à heurística, não só +1; a subida por sinal de fracasso é separada (`escalation.ts`, no máximo 2 subidas). (2) Toda tarefa nova é decidida do zero: a regra "só troca de modelo se a faixa ou a categoria mudarem" não existe. O que reduz as trocas é a decisão fixa durante a tarefa e a sobretaxa `switchPenalty`, que só atua dentro da mesma tarefa. Explicação em [Complexidade por tarefa](explicacao/complexidade-por-tarefa.md).

## D2. Função de custo
Minimiza **créditos do plano**, não dólares: `US$ estimado × fator de cota do modelo`, ajustado pela pressão das janelas de 5 h e semanal.
- Pico do DeepSeek (01–04 e 06–10 UTC, seg–sex, 2×, inclui cache) vale a partir de `2026-08-16T16:00Z`.
- Faixa de contexto: "acima de N" é estritamente `> N`; tokens de cache contam como entrada.
- Janela com uso ≥ 95% exclui o modelo até o `reset`.

**Estado.** Implementada. Dois esclarecimentos: a pressão das janelas **desloca o piso de qualidade** (`qualityFloor`), não multiplica o custo; e uma janela com uso de 95% ou mais não "exclui o modelo", ela faz o seletor ignorar o piso e escolher o mais barato. Explicação em [Custo, créditos e janelas](explicacao/custo-e-janelas.md).

## D3. Qualidade
Arena (HF, CC-BY-4.0) e AA (API gratuita) atualizadas por `ccr refresh-benchmarks`; Vals só manual. Notas normalizadas em [0, 1] contra um pool fixo; nota imputada é marcada. Ajuste pelo histórico do usuário: no máximo ±20%, só com n ≥ 10 por par (modelo, categoria).

**Estado.** Implementada. A tabela manual (`data/quality-manual.json`, `asOf` 2026-12-17) e a leitura (`benchmarks/manual.ts`) funcionam junto com `ccr refresh-benchmarks` (`benchmarks/refresh.ts`), que consulta Arena e Artificial Analysis preservando métricas curadas. O ajuste pelo histórico local (`adapters/history.ts` + `adjustByHistory` em `core/quality.ts`) está ligado ao plugin e persiste em `quality-history.json`. Ver [Benchmarks](explicacao/benchmarks.md).

## D4. Estado da conta
Billing não documentado da Command Code (`/v1/billing/*`) como fonte principal, só com GET. Contabilidade local e os erros 403/429 como reserva. Nunca bloqueia o uso. **Risco aceito:** são endpoints sem contrato público, podem mudar ou ter restrição de uso. Se o spike mostrar que a chave do OpenCode não é aceita, o adapter nem é escrito.

**Estado.** Implementada: leitura de créditos, janelas e assinatura só com `GET`, disjuntor (3 falhas, 30 min), interpretação dos erros 403 e 429 e contabilidade local diária de gasto on-demand (`adapters/ledger.ts`, arquivo `on-demand-ledger.json`). O significado de `monthlyCredits` segue não confirmado externamente, mas pode ser sondado com `ccr calibrate --before-credits <n> --model <id> --usd <n>`.

## D5. Linguagem e execução
TypeScript estrito, 100% do repositório. Sem build: o OpenCode carrega `src/plugin/index.ts` direto e a CLI roda com `node src/cli/ccr.ts` (type stripping, por isso `erasableSyntaxOnly`). Sem daemon.

**Estado.** Implementada. No clone local, o plugin e a CLI `src/cli/ccr.ts` (`doctor`, `install`, `uninstall`, `refresh-benchmarks`, `calibrate`, `stats`) rodam direto do TypeScript no Node 26. Para publicação no npm (já que o Node bloqueia type stripping dentro de `node_modules/`), `tsconfig.build.json` gera `dist/` apenas no empacotamento (`npm run build` / `prepack`).

## D6. Empacotamento
Por enquanto, caminho local na lista `plugin` do `opencode.json`. Adiados: bundle copiado para `~/.config/opencode/plugins/` e publicação no npm.

**Estado.** Implementada. `ccr install` cria `plugins/ccr.ts` (e opcionalmente `plugins/ccr-tui.ts` com `--tui`) por referência ou cópia (`--copy`), com suporte automático tanto ao clone (`src/`) quanto ao pacote instalado (`dist/`), backup `.bak` e recusa de symlinks. O `package.json` expõe `exports` (`.` e `./tui`), `bin.ccr` e `files: ["dist/", ...]`, e `.github/workflows/publish.yml` publica via OIDC Trusted Publishing. A primeira publicação manual no npmjs.com permanece pendente. Ver [Instalação local](guias/instalacao-local.md).

## D7. Gasto fora do plano
`onDemand`: `never` (padrão), `confirm`, `auto` (com teto diário, virada à meia-noite local). `confirm` sem como perguntar age como `never`. A política só vale vinda de `~/.config/opencode/commandcode-router.jsonc`; nenhuma tool do LLM a altera.

**Estado.** Implementada. A regra `decideOnDemand` é alimentada no plugin pelo ledger diário (`readSpentToday` / `recordOnDemandSpend` em `adapters/ledger.ts`, virada local e falha segura em arquivo corrompido/symlink) e por `confirmOnDemand`, conectado a `ctx.permission.assert`. Quando `ctx.permission.assert` não está disponível, `confirm` age como `never`; sem `account` confirmada ou com resposta fora de formato, o gasto continua bloqueado. Créditos comprados ou gratuitos não alteram `isIncluded`; ver [Custo, créditos e janelas](explicacao/custo-e-janelas.md#plano-e-modelos-incluídos).

## D8. Modo Roteamento
Modelo virtual `commandcode/roteamento`, criado pelo plugin com `model.transform`, com variantes `economia | equilibrio | qualidade`. Ele aponta para um `modelID` real (o `safeFallbackModel`) para que, com o plugin desligado, continue funcionando. Qualquer outro modelo fixado é respeitado. Título e compactação usam o modelo mais barato em qualquer modo.

**Estado.** Implementada. Detalhes em [Como o roteador decide](explicacao/como-o-roteador-decide.md) e [referência do `/router`](referencia/comandos-router.md).

## Riscos aceitos e notas
- `@opencode/plugin` fica em `devDependencies` e é usado só com `import type`. Os avisos transitivos de `glob`, `minimatch` e `tar` na cadeia dele (além de `minimatch` e `qs` no Stryker) são mitigados por `overrides` em `package.json`.
- A API de plugins v2 é marcada como experimental. A versão dos tipos fica fixada em `2.5.1`, igual ao binário instalado.
- Os fatores de cota por modelo (`planAllowanceUsd`) vêm de uma página não documentada e **não estão confirmados**. A tabela padrão fica em `src/adapters/commandcode/allowance.ts` (`GOAT_ALLOWANCE_USD`, versão `2026-12-17`). O usuário pode recalibrá-los por `allowanceOverrides` na configuração e auditar modelos sem cota com `ccr calibrate` (`src/adapters/commandcode/calibrate.ts`).
- Arena: atribuição CC-BY-4.0 obrigatória. Consta no README, em `docs/explicacao/benchmarks.md`, em `ccr doctor` e na resposta de `/router why` (linha `notas: <asOf> (inclui Chatbot Arena, CC BY 4.0)` quando a fonte inclui Arena). AA: só pela API, dentro de 100 requisições por dia.

## Resultados dos spikes (17/12/2026, OpenCode v2.5.1, `--standalone` com `OPENCODE_CONFIG_DIR` isolado)
| Spike | Resultado | Consequência no desenho |
|---|---|---|
| (a) Modelo virtual | **OK.** `ctx.model.transform` + `editor.update('commandcode','roteamento', fn)` cria o modelo. `variants` é uma **lista** `[{id, settings?}]` (não dicionário). O hook `experimental.model.resolve` trocou `roteamento` por `claude-haiku-5-5` e a sessão respondeu. Sem variante escolhida, `model.variant` chega como `"default"`. | Fallback no `opencode.json` não é necessário. |
| (a) Título | O OpenCode pede o título com um modelo próprio (`gpt-6-luna`, variante `low`), mesmo com `roteamento` escolhido. | O hook precisa tratar `kind: title` sempre, inclusive quando o modelo base não é `roteamento`. |
| (b) Credencial e billing | **OK.** `ctx.integration.connection.active('commandcode')` + `resolve()` entrega `{type:'key', key}`. `GET /v1/whoami`, `/v1/billing/credits` e `/v1/billing/subscriptions` aceitam essa chave. A conta é pessoal (`org: null`), então **não se envia `orgId`** (o CLI oficial também omite). | `billing.ts` entra no escopo. Plano real: `individual-goat`; `purchasedCredits: 0`. |
| (b) Formato | `credits{monthlyCredits, purchasedCredits, freeCredits, belowThreshold, creditThreshold}`, `windowLimits{limited, exceeded, fiveHour{used,cap,exceeded,resetAt}, weekly{…}}` (`resetAt` em ms desde a época), `moat`. Assinatura: `data{planId,status,currentPeriodStart,currentPeriodEnd,renewalPending,…}`. | Fixtures em `tests/fixtures/`. |
| (b) Janelas reais | GOAT: janela de 5 h com teto **14** e semanal com teto **35** (não 20 e 50 como na tabela de referência). | Tetos vêm da API, nunca de tabela. A semântica de `monthlyCredits` (restante ou usado) **não está confirmada**. |
| (c) Classificador | `ctx.experimental.generate.text({prompt, model})` funciona, mas **não passa pelos hooks de sessão** (`model.request` e `http.response` não disparam), então não dá para pôr `x-cmd-zdr`. Chamada direta `POST /provider/v1/chat/completions` com `x-cmd-zdr: 1` retornou **200**. | Classificador usa `fetch` direto com ZDR. O Muse Ember gastou `max_tokens: 8` em raciocínio e devolveu texto vazio: usar `max_tokens` folgado e priorizar modelo sem raciocínio longo. |
| (d) Erros | **OK.** `http.response` expõe `status` e o corpo via `response.clone().text()`. O 403 de Opus veio no formato Anthropic: `{"type":"error","error":{"type":"permission_error","message":"MODEL_NOT_IN_PLAN: … available in Provider and above plans or extra on demand usage"}}`. | `errors.ts` precisa aceitar o formato Anthropic e o formato OpenAI. |
