# Contribuindo

Obrigado por querer mexer no projeto. Este guia reúne o que você precisa para propor uma mudança sem surpresas.

## Antes de começar

- Node 26 ou mais novo. O código roda direto do TypeScript (sem build), então a versão importa.
- `npm ci --ignore-scripts` na raiz (instala do lockfile, sem executar scripts de instalação de terceiros). Use `npm install --ignore-scripts` só para mudar dependências.
- Leia o [Código de Conduta](CODE_OF_CONDUCT.md). Participar é aceitá-lo.
- Leia [Como o roteador decide](docs/explicacao/como-o-roteador-decide.md) e [Estrutura do código](docs/referencia/estrutura-do-codigo.md). As camadas têm regras de dependência que os testes e o lint não cobrem sozinhos.

Para mudanças grandes (novo modo, nova fonte de dados, mudança no cálculo do piso), abra uma [issue de funcionalidade](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=feature.yml) antes. Decisões já tomadas estão em [docs/decisoes.md](docs/decisoes.md); mudar uma delas exige atualizar essa página.

## O comando que decide tudo

```bash
npm run check
```

Roda, em sequência, `tsc --noEmit`, `eslint .` (com `eslint-plugin-security`) e `vitest run --coverage`. Uma mudança só está pronta quando ele passa. A cobertura é medida em `src/**` e exige **100%** de linhas, ramos, funções e instruções.

Outros comandos úteis: `npm test` (só os testes), `npm run typecheck`, `npm run lint`, `npm run test:tz` (a suíte sob quatro fusos horários), `npm run mutate` (mutação, mínimo de 85% em `src/core/**` e `errors.ts`) e `npm run check:supply` (lockfile e licenças).

## A esteira de CI e como rodá-la localmente

Todo PR passa por uma esteira no GitHub Actions que roda o caderno de testes inteiro e os controles de segurança: SAST (Semgrep e CodeQL), gitleaks no histórico inteiro, análise de dependências (npm audit, assinaturas, OSV-Scanner, Trivy, dependency review), licenças, SBOM e análise dos próprios workflows. O único status exigido para o merge é `required-checks`, que agrega todos os jobs.

- O que cada job faz e por quê: [Esteira de CI](docs/referencia/esteira-ci.md).
- Como reproduzir na sua máquina: [Rodar a esteira localmente](docs/guias/rodar-a-esteira-localmente.md).
- A esteira não usa segredos nem credencial da Command Code, então funciona igual para quem abre PR de um fork. O que exige credencial (o teste ponta a ponta com o OpenCode real) é verificação manual do dono antes de cada release; veja [Estratégia de testes](docs/testes.md#o-que-não-roda-na-ci-e-por-quê).
- Se você alterar um workflow, rode `actionlint` e o `zizmor` (guia acima). Ação nova entra **fixada por SHA de commit completo**, com a tag em comentário; o teste `tests/unit/ci-workflows.test.ts` falha se não for assim.

## Como trabalhamos o código

### Camadas

- `src/core/` é puro: sem rede, sem arquivo, sem relógio global, sem conhecer a Command Code ou o OpenCode. O tempo entra por parâmetro (`Date` ou `Clock`).
- `src/adapters/` fala com o mundo: HTTP, disco, formatos da Command Code. Converte tudo para os tipos de `core/`.
- `src/plugin/` conecta ao OpenCode. A lógica de decisão fica em `engine.ts` com dependências injetadas, para testar sem OpenCode.

Não importe de uma camada acima. `core/` nunca importa de `adapters/` ou `plugin/`.

### Falha segura

O roteador existe para economizar, nunca para atrapalhar. Em caso de erro, o caminho certo é devolver o modelo seguro ou o valor neutro, não lançar exceção até o OpenCode. Antes de adicionar um ramo novo, pergunte: "se isto falhar, o usuário continua trabalhando e não gasta a mais?".

### TypeScript

- `strict` e `noUncheckedIndexedAccess` ligados; o lint usa `typescript-eslint` em modo estrito.
- Só sintaxe apagável: nada de `enum`, `namespace` ou propriedades de parâmetro no construtor (`erasableSyntaxOnly`), porque o Node remove os tipos sem compilar.
- Importações com extensão `.ts`.

### TSDoc

Todo símbolo exportado leva TSDoc em português: o que faz, `@param`, `@returns`, e `@throws` quando lança. Comente o **porquê** de regras que não são óbvias (limiares, ordem de checagens). Não repita o que o nome da função já diz.

### TDD

1. Escreva o teste que falha, em `tests/unit/` (um arquivo por módulo).
2. Faça passar com o mínimo de código.
3. Refatore com os testes verdes.

Casos de borda valem teste: limiares exatos (99.999, 100.000 e 100.001 tokens, 94,99% e 95% de uso), entrada vazia, enorme ou em outro alfabeto. Propriedades com `fast-check` ajudam em funções numéricas. A estratégia completa está em [docs/testes.md](docs/testes.md).

Regras para testes:

- Relógio e `fetch` sempre falsos. Nenhum teste faz rede de verdade.
- Os testes não podem exigir credencial da Command Code nem rede.
- Fixtures em `tests/fixtures/` precisam ser anonimizadas: nada de e-mail, orgId, IDs reais ou chaves (o gitleaks confere o histórico inteiro). Para provar que um segredo não vaza, use um valor de mentira reconhecível (o padrão do projeto é uma chave começando com `sk-CANARY-`).

## Dados de benchmark

`data/quality-manual.json` é editado à mão. Ao mudar notas:

- Atualize o campo `asOf`.
- Mantenha cada nota em [0, 1] e marque `imputed: true` quando for estimativa.
- Cite a fonte no commit. Dados da Arena exigem a atribuição CC BY 4.0, já presente no [README](README.md#atribuições); não a remova.

## Documentação

A documentação segue [Diátaxis](https://diataxis.fr) e fica em `docs/`, em português do Brasil. Ao mudar um padrão ou limite no código, atualize no mesmo commit a página de referência correspondente (veja o [índice](docs/index.md)). Descreva só o que existe; o que é intenção vai marcado como "planejado".

Estilo: frases diretas, sem adjetivos de propaganda, sem repetir a mesma estrutura de frase em sequência. Prefira um exemplo concreto a uma definição abstrata.

## Commits

Usamos [Conventional Commits](https://www.conventionalcommits.org/pt-br/v1.0.0/), com a descrição em português, no imperativo, sem ponto final:

```text
feat(core): aplicar sobretaxa de troca de modelo no seletor
fix(adapters): aceitar reset em segundos no erro 429
docs: documentar o comando /router
test(core): cobrir limiar de 95% das janelas
```

Tipos: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore`, `ci`. Escopos úteis: `core`, `adapters`, `plugin`, `docs`. Mudança que quebra comportamento documentado leva `!` depois do escopo e um parágrafo `BREAKING CHANGE:` no corpo. Um commit, uma ideia.

## Branches e pull requests

A `main` é protegida: ninguém escreve nela direto. O trabalho entra por pull request curto, vindo de uma branch com prefixo `feat/`, `fix/`, `docs/`, `chore/` ou `sec/`, com **squash merge**, histórico linear, uma aprovação do dono do código (`CODEOWNERS`), conversas resolvidas, branch atualizada e o status `required-checks` verde. O passo a passo, as regras exatas, como tratar PRs do Dependabot, tags e releases estão em [Política de branches e de entrega](docs/guias/politica-de-branches.md).

No PR, preencha o modelo: problema, mudança e como verificou (cole o resumo de `npm run check`). O título do PR vira a mensagem do commit de squash, então escreva-o como Conventional Commit. Se a mudança toca decisões de segurança (chaves, hosts permitidos, política de gasto), diga isso explicitamente e leia o [SECURITY.md](SECURITY.md) antes. Dependência nova: versão exata, justificativa e licença compatível com a AGPL-3.0 (`npm run check:supply`).

Nunca inclua segredos, chaves, e-mails, nomes de usuário ou caminhos pessoais em código, testes, fixtures, documentação ou mensagens de commit.

### Assinatura de commits e DCO

Recomendamos assinar os commits (GPG, SSH ou S/MIME): `git commit -S`. Ainda não é exigido. O squash merge feito pela interface do GitHub já sai assinado pelo GitHub.

O DCO (`Signed-off-by`) é opcional: `git commit -s` acrescenta a linha que afirma que você tem o direito de enviar a contribuição sob a licença do projeto ([developercertificate.org](https://developercertificate.org)).

## Reportar problemas, propor funcionalidades e relatar vulnerabilidades

São três fluxos, cada um com formulário próprio (detalhes em [Abrir uma issue](docs/guias/abrir-issues.md)):

| Quero... | Faça | Público? |
|---|---|---|
| Relatar um defeito | [Issue de problema técnico](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=bug.yml): versões do plugin, do OpenCode e do Node, passos, esperado e obtido, saída de `/router status` **sem segredos** | Sim |
| Propor uma funcionalidade | [Issue de funcionalidade](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=feature.yml): problema, proposta, alternativas, impacto em custo e segurança | Sim |
| Relatar uma vulnerabilidade | [Aviso privado de vulnerabilidade](https://github.com/dandgabr/otimizador-command-code-para-opencode/security/advisories/new). **Nunca em issue pública.** Veja o [SECURITY.md](SECURITY.md) | **Não** |

Dúvidas de uso: [SUPPORT.md](SUPPORT.md). Nunca cole chaves de API, prompts reais nem o conteúdo de `hmac.key` em nenhuma issue.

## Licença

O projeto é distribuído sob a **GNU Affero General Public License v3.0** (arquivo [LICENSE](LICENSE); `AGPL-3.0-only` no `package.json`). Ao contribuir, você concorda que sua contribuição seja distribuída sob essa licença. Dependências novas precisam ter licença compatível: a lista permitida está em `scripts/check-licenses.ts`.
