# Política de segurança

## Versões cobertas

| Versão | Recebe correção de segurança |
|---|---|
| `main` (0.1.x, pré-lançamento) | Sim |
| Qualquer outro commit, branch ou tag anterior | Não: atualize para a `main` |

Não há versões publicadas no npm. Só a ponta da branch `main` é corrigida. Quando houver versões estáveis, esta tabela passará a listar as linhas suportadas.

## Como relatar uma vulnerabilidade

**Não abra issue pública com detalhes de exploração.** Use o relato privado de vulnerabilidades do GitHub:

1. Abra o [formulário de aviso privado](https://github.com/dandgabr/otimizador-command-code-para-opencode/security/advisories/new) (aba **Security**, botão **Report a vulnerability**). Só você e quem mantém o projeto veem o conteúdo.
2. Se o formulário não funcionar para você, abra uma issue pelo modelo [Vulnerabilidade de segurança](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=vulnerabilidade.yml) **sem nenhum detalhe técnico** e peça um canal privado. A issue será ocultada ou fechada e a conversa continuará em privado.

Inclua no relato:

- o que acontece e qual o impacto (por exemplo, vazamento de chave, gasto fora do plano, execução de código);
- passos para reproduzir, a versão do plugin (hash do commit), do OpenCode e do Node;
- se possível, uma sugestão de correção.

Não cole chaves de API reais, o conteúdo de `hmac.key` nem logs com dados que não sejam seus. Se uma chave aparecer em algum lugar por engano, revogue-a antes de relatar.

## Prazos

O projeto é mantido sem equipe dedicada e sem contrato de nível de serviço. Estes são **alvos** de boa-fé, não garantias:

| Etapa | Alvo |
|---|---|
| Confirmação de recebimento | até 7 dias corridos |
| Avaliação inicial (é vulnerabilidade? qual a gravidade?) | até 14 dias corridos |
| Correção de gravidade alta ou crítica | até 30 dias corridos após a confirmação |
| Correção de gravidade média ou baixa | na próxima janela de manutenção |
| Divulgação pública coordenada | em até 90 dias após o recebimento, ou antes, quando a correção estiver publicada |

Se um prazo for estourar, você será avisado no próprio aviso privado.

## Divulgação coordenada

- Mantemos o relato em sigilo até existir correção na `main` (ou até o prazo de 90 dias, o que vier primeiro, salvo acordo diferente com quem relatou).
- A correção é preparada no repositório privado temporário do aviso (GitHub Security Advisories), sem expor o código vulnerável antes da hora.
- Ao publicar, emitimos o aviso (e o identificador CVE, se couber) e damos o crédito a quem relatou, se a pessoa quiser.
- Se você precisar divulgar por conta própria, avise com antecedência; combinamos a data.

## Escopo e porto seguro

Pesquisa de boa-fé feita dentro do escopo abaixo não será alvo de ação legal nem de denúncia da nossa parte. Pedimos que você:

- teste só em contas e dados seus, contra cópias locais do plugin; **não** teste contra a API da Command Code ou do OpenCode além do uso normal da sua própria conta;
- não acesse, altere nem apague dados de terceiros, e pare se encontrar dados de outra pessoa;
- não faça ataques de negação de serviço, engenharia social nem testes físicos;
- dê um prazo razoável para a correção antes de divulgar.

Este porto seguro cobre apenas o que depende de nós. Ele não vincula a Command Code, o OpenCode, o GitHub nem terceiros.

## O que consideramos vulnerabilidade

- A chave da Command Code sendo enviada a um host que não seja `api.commandcode.ai`, gravada em disco ou exibida em log ou mensagem de erro (**chave vazando**).
- Contorno da política `onDemand`, ou gasto fora do plano sem a liberação prevista (**bypass de `onDemand`**).
- Seguir redirecionamento, aceitar protocolo diferente de HTTPS ou host fora da lista de permissão.
- Escalada via arquivos do diretório de estado: **link simbólico**, permissões, escrita fora do diretório, dono diferente.
- Prompt que faça o classificador escolher modelo, mudar o perfil ou a política, ou mover a faixa mais de um degrau (**injeção via classificador**).
- Texto de prompt aparecendo no log de decisões.
- Execução de código a partir de dados externos (catálogo, billing, resposta do classificador, configuração).
- Comprometimento da cadeia de suprimentos do próprio repositório: workflow que vaza segredo ou permite escrita a partir de PR de fork, dependência adulterada, ação sem SHA fixo.

## O que não consideramos vulnerabilidade

- Comportamento da API da Command Code ou do OpenCode em si (relate aos respectivos mantenedores).
- Qualquer coisa que exija acesso prévio à conta de usuário do sistema, que já lê o log, a configuração e a memória do processo.
- Notas de qualidade imprecisas na tabela de benchmarks. É um defeito de dados, não de segurança; abra uma issue comum.
- Avisos de `npm audit` ou de outras ferramentas na cadeia de `devDependencies` (por exemplo `glob`, `minimatch`, `qs` e `tar` dentro de `@opencode/plugin` e do Stryker), que não entram no plugin em tempo de execução. As exceções são rastreadas em [`osv-scanner.toml`](osv-scanner.toml) e explicadas na [referência da esteira](docs/referencia/esteira-ci.md#política-de-vulnerabilidades-em-dependências). Se um aviso afetar o código distribuído, relate normalmente.
- Relatórios automáticos sem prova de impacto (saída bruta de scanner), ausência de cabeçalhos de segurança em páginas de documentação e problemas que dependam de o usuário rodar código malicioso por conta própria.

## Limitações conhecidas

Estas já são do nosso conhecimento e estão descritas em [Segurança e privacidade](docs/explicacao/seguranca-e-privacidade.md) e em [Custo, créditos e janelas](docs/explicacao/custo-e-janelas.md):

- Com créditos comprados ou gratuitos na conta, os modelos fora do plano contam como incluídos e `onDemand: "never"` não os bloqueia.
- O identificador da tarefa, que carrega o ID da sessão em claro, é gravado no log de decisões.
- A API de billing da Command Code não é documentada. O plugin só faz `GET` nela.

## Boas práticas para quem usa

- Instale o plugin só de um clone cujo código você revisou. O plugin roda com os privilégios do OpenCode.
- Mantenha `~/.local/state/commandcode-router/` com as permissões que o plugin cria (0700 no diretório, 0600 nos arquivos).
- Para evitar que trechos de prompt sigam para o classificador, use `"classifier": { "enabled": false }`.

## Como o repositório se protege

A esteira de CI roda SAST, varredura de segredos no histórico, análise de dependências, licenças, SBOM e análise dos próprios workflows antes de qualquer mudança entrar na `main`. A lista completa está na [referência da esteira](docs/referencia/esteira-ci.md) e as regras de branch em [Política de branches](docs/guias/politica-de-branches.md).
