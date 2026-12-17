# Política de branches e de entrega

Este documento tem duas partes: o **guia** (como trabalhar dia a dia) e a **referência** (as regras exatas, que o ruleset impõe). Quem só quer contribuir lê o guia; quem mantém o repositório confere a referência e aplica o ruleset.

## Guia

### O modelo em uma frase

Desenvolvimento em tronco (trunk-based): a `main` está sempre pronta para uso, ninguém escreve nela direto, e todo trabalho entra por pull request curto vindo de uma branch de vida curta.

### Passo a passo de uma mudança

1. Sincronize e crie a branch a partir da `main`, com o prefixo certo:

   ```bash
   git switch main && git pull --ff-only
   git switch -c fix/aceitar-reset-em-segundos
   ```

   | Prefixo | Para quê |
   |---|---|
   | `feat/` | funcionalidade nova |
   | `fix/` | correção de defeito |
   | `docs/` | só documentação |
   | `chore/` | dependências, ferramentas, esteira, limpeza |
   | `sec/` | correção de segurança **já pública** (para as embargadas, veja [abaixo](#correção-de-segurança-embargada)) |

2. Faça commits pequenos no padrão [Conventional Commits](https://www.conventionalcommits.org/pt-br/v1.0.0/) (veja o [CONTRIBUTING](../../CONTRIBUTING.md#commits)). Na hora do merge, eles viram um só.
3. Rode `npm run check` antes de subir. A [esteira](../referencia/esteira-ci.md) roda o mesmo e mais, e você pode reproduzi-la com o [guia local](rodar-a-esteira-localmente.md).
4. Abra o PR contra a `main` e preencha o modelo. O título do PR vira a mensagem do commit de squash, então escreva-o como Conventional Commit (`fix(adapters): aceitar reset em segundos no erro 429`).
5. Espere o status `required-checks` ficar verde, responda e **resolva** todas as conversas, e peça a aprovação do dono do código (CODEOWNERS).
6. Se a `main` andou, atualize a branch (botão **Update branch** ou `git rebase origin/main`) e espere a esteira rodar de novo. O merge só libera com a branch em dia.
7. Faça o **squash merge**. A branch é apagada depois (ative **Automatically delete head branches** nas configurações).

Mantenha o PR pequeno: uma ideia, algumas dezenas a poucas centenas de linhas. Branch que passa de alguns dias está grande demais; divida.

### Como tratar PRs do Dependabot

- Chegam semanais, agrupados (produção, desenvolvimento, ações do GitHub e o zizmor), com o prefixo `chore(deps)` ou `chore(ci)`.
- Passam pela mesma esteira e pelas mesmas regras. Não há atalho: o `required-checks` precisa estar verde e o dono precisa aprovar.
- Leia o que mudou antes de aprovar: nota de versão, e para ação do GitHub confira que o SHA do PR corresponde à tag citada. Atualização de dependência que mexe em `scripts` de instalação faz o `check-lockfile` falhar de propósito.
- Atualizações de **segurança** furam o `cooldown` e podem ser aprovadas na hora, mas continuam exigindo a esteira.
- O Dependabot não tem acesso a segredos de Actions comuns e roda com token de leitura; a esteira não precisa de nenhum.
- Se o PR travar por conflito, comente `@dependabot rebase`.

### Correção de segurança embargada

Vulnerabilidade ainda não pública **não** passa por branch pública nem por issue.

1. Quem relata abre um [aviso privado](https://github.com/dandgabr/otimizador-command-code-para-opencode/security/advisories/new).
2. A correção é desenvolvida no **repositório privado temporário** do aviso (botão **Start a temporary private fork**), onde a esteira normal não roda. Rode `npm run check` e, se mexer em `src/core` ou no tratamento de erros, `npm run mutate` localmente.
3. Na publicação, o GitHub abre o PR para a `main` já com a correção; ele passa pela esteira completa e pelas regras de branch como qualquer outro.
4. Depois do merge, publique o aviso (e peça o CVE, se couber). Só então a descrição da falha vira pública. Prazos em [SECURITY.md](../../SECURITY.md#prazos).

Depois de pública, correções complementares seguem o fluxo comum com o prefixo `sec/`.

### Tags e releases

- Tags de versão seguem [SemVer](https://semver.org/lang/pt-BR/) com o prefixo `v` (`v0.2.0`), criadas sempre a partir de um commit da `main` com a esteira verde.
- Prefira tags **anotadas e assinadas** (`git tag -s v0.2.0 -m "..."`).
- Tags `v*` são protegidas pelo ruleset `tags-protection`: não podem ser apagadas, movidas nem reescritas. Se uma tag saiu errada, não a mova: publique a próxima versão.
- Crie o release pela interface (**Releases > Draft a new release > Generate release notes**). As categorias das notas vêm de [`.github/release.yml`](../../.github/release.yml) e dependem das labels dos PRs.
- Antes de qualquer release, faça a [verificação manual pré-release](../testes.md#o-que-não-roda-na-ci-e-por-quê) (E2E com OpenCode real), porque ela não existe na esteira.
- O release não publica no npm nem gera binário (o projeto roda direto do TypeScript). Se isso mudar, o job de publicação entra em workflow próprio, com permissões mínimas, identidade federada (OIDC) e atestado de proveniência.

### Labels sugeridas

Crie as que faltam em **Issues > Labels**. As duas primeiras colunas já existem no repositório.

| Label | Uso |
|---|---|
| `bug`, `enhancement`, `documentation` | tipo do trabalho (padrão do GitHub) |
| `question`, `good first issue`, `help wanted`, `duplicate`, `invalid`, `wontfix` | triagem (padrão do GitHub) |
| `seguranca` | tema de segurança já público |
| `breaking` | quebra de compatibilidade |
| `desempenho` | latência, memória, p99 |
| `esteira` | CI, workflows, regras de branch |
| `dependencies`, `github-actions` | criadas pelo Dependabot |
| `ignorar-nas-notas` | esconde o PR das notas de release |

Um workflow de rotulagem automática (`labeler`) **não** foi adicionado: ele só funciona com `pull_request_target` ou token de escrita em PR de fork, exatamente o que esta esteira proíbe. Rotule à mão na triagem.

## Referência

### Regras da `main` (ruleset `main-protection`)

Arquivo: [`.github/rulesets/main-protection.json`](../../.github/rulesets/main-protection.json).

| Regra | Valor | Efeito |
|---|---|---|
| Alvo | branch padrão (`~DEFAULT_BRANCH`) | vale para a `main` |
| Enforcement | `active` | em vigor |
| Contornos (`bypass_actors`) | nenhum | **administradores incluídos**: ninguém, nem o dono, ignora as regras |
| `deletion` | ligada | a `main` não pode ser apagada |
| `non_fast_forward` | ligada | proíbe force-push |
| `required_linear_history` | ligada | sem commit de merge; histórico linear |
| `pull_request`: aprovações | 1 | pelo menos uma aprovação |
| `pull_request`: `require_code_owner_review` | sim | a aprovação precisa vir de quem está no [CODEOWNERS](../../.github/CODEOWNERS) |
| `pull_request`: `dismiss_stale_reviews_on_push` | sim | novo push derruba aprovações antigas |
| `pull_request`: `require_last_push_approval` | sim | quem fez o último push não aprova o próprio PR |
| `pull_request`: `required_review_thread_resolution` | sim | toda conversa resolvida |
| `pull_request`: `allowed_merge_methods` | `squash` | só squash merge |
| `required_status_checks` | `required-checks` (do app GitHub Actions, id 15368) | o agregador de [todos os jobs da esteira](../referencia/esteira-ci.md) |
| `strict_required_status_checks_policy` | sim | a branch precisa estar atualizada com a `main` |
| `code_scanning` | CodeQL, alertas `errors`, segurança `high_or_higher` | achado novo de gravidade alta bloqueia |

### Regras de tags (`tags-protection`)

Arquivo: [`.github/rulesets/tags-protection.json`](../../.github/rulesets/tags-protection.json). Alvo `refs/tags/v*`: sem deleção, sem reescrita (`non_fast_forward`) e sem atualização (`update`).

### Recomendado e opcional (fora do ruleset padrão)

| Item | Situação | Como ligar |
|---|---|---|
| Commits assinados | **Recomendado** | Acrescente `{ "type": "required_signatures" }` às `rules` quando todas as pessoas que contribuem tiverem chave GPG, SSH ou S/MIME cadastrada. Squash merge feito pela interface é assinado pelo GitHub |
| Merge queue | Opcional | Acrescente a regra `merge_queue`. Os workflows já escutam `merge_group`, então o `required-checks` roda na fila |
| DCO (`Signed-off-by`) | Opcional | Veja o [CONTRIBUTING](../../CONTRIBUTING.md#assinatura-de-commits-e-dco) |
| Excluir a branch após o merge | Recomendado | Settings > General > Pull Requests > **Automatically delete head branches** |
| Só squash merge no repositório | Recomendado | Settings > General > Pull Requests: desmarque merge commit e rebase |
| Código escaneado exigido | Já no ruleset | Depende da configuração padrão do CodeQL estar ligada (está) |

### Mantenedor único

Com uma só pessoa com permissão de escrita, `require_code_owner_review` e `require_last_push_approval` impedem o merge, porque ninguém aprova o próprio PR. Duas saídas:

1. **Recomendada:** convidar uma segunda pessoa de confiança como colaboradora e manter o ruleset padrão.
2. **Enquanto isso:** usar [`main-protection-solo.json`](../../.github/rulesets/main-protection-solo.json). Ele mantém tudo (PR, `required-checks`, linear, sem force-push) e acrescenta o papel *Admin* como `bypass_actors` com modo `pull_request`: o admin pode mesclar o próprio PR **depois** que a esteira passa, mas continua sem poder dar push direto na `main`. Não há contorno que pule a esteira por outra via.

### Como aplicar (ação do dono, manual)

Nada neste repositório aplica as regras sozinho: um workflow não deve ter permissão de administrar o repositório. O dono aplica uma vez, de uma destas formas.

**Pela interface:** Settings > Rules > Rulesets > **New ruleset** > **Import a ruleset** e escolha o JSON. Repita para as tags.

**Pelo script** (`gh` autenticado como admin):

```bash
scripts/apply-branch-protection.sh              # simulação: só lê e mostra o que faria
scripts/apply-branch-protection.sh --apply      # pede para digitar APLICAR dono/repositorio
scripts/apply-branch-protection.sh --apply --solo
```

Notas:

- **Plano.** Rulesets são gratuitos em repositório público. Em repositório **privado** exigem plano pago (GitHub Pro, Team ou Enterprise); no plano gratuito privado o equivalente limitado é a "branch protection" clássica, sem `bypass_actors`, sem regras por tag e sem `code_scanning`. Este repositório é público.
- **Ordem.** Faça uma primeira rodada da esteira na `main` (ou num PR) **antes** de aplicar, para o `required-checks` e o CodeQL já existirem; senão o primeiro PR fica esperando um status que nunca chegou.
- **Contexto do status.** O nome exigido é o do **job**, `required-checks`, não o do workflow. Renomear o job quebra a regra; o teste `tests/unit/ci-workflows.test.ts` protege o nome.
- **CodeQL.** O repositório usa a configuração **padrão** do CodeQL. Não crie também um workflow avançado de CodeQL: os dois conflitam.
- **Conferir depois.** `gh api repos/dandgabr/otimizador-command-code-para-opencode/rulesets` lista o que está em vigor.
