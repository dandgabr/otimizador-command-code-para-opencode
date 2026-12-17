# Abrir uma issue: problema técnico, funcionalidade ou vulnerabilidade

Há três caminhos, cada um com um formulário próprio. O repositório não aceita issue em branco: a escolha do tipo aparece em **Issues > New issue**.

| Você quer... | Caminho | Público? |
|---|---|---|
| Relatar um defeito: erro, comportamento errado, modelo escolhido que não devia | [Problema técnico (bug)](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=bug.yml) | Sim |
| Propor algo novo ou mudar um comportamento | [Funcionalidade](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=feature.yml) | Sim |
| Relatar uma falha de segurança | [Aviso privado de vulnerabilidade](https://github.com/dandgabr/otimizador-command-code-para-opencode/security/advisories/new) | **Não** |

Dúvida de uso não é issue: veja o [SUPPORT.md](../../SUPPORT.md).

## Problema técnico

Antes de abrir, leia o [guia de diagnóstico](diagnostico.md) e procure uma issue igual. O formulário pede:

- versão do plugin (campo `version` do `package.json` ou o hash do commit), do OpenCode e do Node, e o sistema operacional;
- passos numerados para reproduzir, com prompts de exemplo **inventados**;
- o que você esperava e o que aconteceu;
- a saída de `/router status`, depois de conferir que não tem chave nem identificador seu.

**Não cole** chaves de API, o conteúdo de `hmac.key`, prompts reais nem trechos do seu código. Se uma chave aparecer na issue, revogue-a e peça para a issue ser editada.

## Funcionalidade

Descreva o **problema** antes da solução. O formulário pede o problema, a proposta, as alternativas e o impacto em custo (créditos do plano) e em segurança. Mudanças grandes (novo modo, nova fonte de dados, mudança no cálculo do piso) devem começar aqui, antes de qualquer código; as [decisões já tomadas](../decisoes.md) mostram o que está assentado.

## Vulnerabilidade (privado)

**Nunca em issue pública.** Detalhes de exploração em issue pública expõem todos os usuários antes da correção.

1. Abra o [aviso privado](https://github.com/dandgabr/otimizador-command-code-para-opencode/security/advisories/new). Só você e quem mantém o projeto veem o conteúdo.
2. Descreva o impacto, os passos para reproduzir e as versões. Não inclua chaves reais.
3. Aguarde a confirmação (alvo de 7 dias) e a avaliação (14 dias). A correção é feita num repositório privado temporário e a divulgação é coordenada.

O que conta como vulnerabilidade (chave vazando, contorno de `onDemand`, injeção via classificador, link simbólico no estado e o resto), o que não conta, os prazos e o porto seguro estão no [SECURITY.md](../../SECURITY.md). Se o formulário privado não abrir para você, o modelo [Vulnerabilidade de segurança](https://github.com/dandgabr/otimizador-command-code-para-opencode/issues/new?template=vulnerabilidade.yml) serve só para pedir um canal privado, sem nenhum detalhe técnico.

## Depois de abrir

- Quem mantém classifica com labels (veja [as sugeridas](politica-de-branches.md#labels-sugeridas)) e pode pedir mais informação. Issues sem resposta por 30 dias após um pedido podem ser fechadas.
- Quer corrigir você mesmo? Comente na issue antes, para evitar trabalho duplicado, e siga o [CONTRIBUTING](../../CONTRIBUTING.md) e a [política de branches](politica-de-branches.md).
