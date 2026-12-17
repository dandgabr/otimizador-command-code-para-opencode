# Documentação do commandcode-router

A documentação segue o modelo [Diátaxis](https://diataxis.fr): cada página responde a um tipo de pergunta e não se mistura com os outros.

## Tutorial

Para quem nunca usou o plugin e quer vê-lo funcionando.

- [Primeira execução](tutorial-primeira-execucao.md): instala, escolhe o modelo `roteamento`, faz um pedido e lê a decisão.

## Guias práticos

Para quem já sabe o que quer fazer e precisa dos passos.

- [Instalar a partir do código-fonte](guias/instalacao-local.md)
- [Configurar o roteador](guias/configuracao.md)
- [Diagnosticar um problema](guias/diagnostico.md)
- [Rodar a esteira localmente](guias/rodar-a-esteira-localmente.md)
- [Abrir uma issue: problema, funcionalidade ou vulnerabilidade](guias/abrir-issues.md)
- [Política de branches e de entrega](guias/politica-de-branches.md): modelo de branches, regras da `main`, Dependabot, correções embargadas, releases.

## Referência

Para consulta. Descrevem o que existe, sem explicar o porquê.

- [Configuração](referencia/configuracao.md): todas as chaves de `commandcode-router.jsonc`, tipos, limites e padrões.
- [Comando `/router`](referencia/comandos-router.md): subcomandos, argumentos e respostas.
- [Erros da Command Code](referencia/erros-command-code.md): como cada erro HTTP é interpretado e o que o roteador faz.
- [Estrutura do código](referencia/estrutura-do-codigo.md): camadas, módulos e constantes que importam.
- [Esteira de CI](referencia/esteira-ci.md): cada job, o que verifica, de onde vem o requisito e se bloqueia o merge.

## Explicação

Para entender as escolhas.

- [Como o roteador decide](explicacao/como-o-roteador-decide.md)
- [Custo, créditos e janelas de uso](explicacao/custo-e-janelas.md)
- [Complexidade por tarefa](explicacao/complexidade-por-tarefa.md)
- [Segurança e privacidade](explicacao/seguranca-e-privacidade.md)
- [Benchmarks e notas de qualidade](explicacao/benchmarks.md)

## Registros de projeto

- [Decisões de projeto](decisoes.md): o que foi decidido no brainstorm e o que cada spike mostrou, com o estado atual de cada decisão.
- [Estratégia de testes](testes.md): convenções, casos obrigatórios, o que já está implementado e o mapa do caderno para os jobs da CI.

Na raiz do repositório: [CONTRIBUTING](../CONTRIBUTING.md), [SECURITY](../SECURITY.md), [CODE_OF_CONDUCT](../CODE_OF_CONDUCT.md) e [SUPPORT](../SUPPORT.md).

## Convenções destas páginas

- Valores padrão e limites citados vêm do código. Quando o código mudar, a página de referência correspondente também deve mudar no mesmo commit.
- "Planejado" significa que não existe no repositório. Se algo está descrito sem essa marca, existe e tem teste.
- "Não confirmado" marca dados que dependem de comportamento não documentado da Command Code.
