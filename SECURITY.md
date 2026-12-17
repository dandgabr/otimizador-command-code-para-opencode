# Política de segurança

## Versões cobertas

O projeto está na versão 0.1.0, pré-lançamento. Só a versão mais recente da branch principal recebe correções.

## Como relatar uma vulnerabilidade

Não abra uma issue pública com detalhes de exploração.

1. Use o relato privado de vulnerabilidades do host do repositório. No GitHub, é a aba **Security**, botão **Report a vulnerability**, quando estiver habilitado.
2. Se o recurso não estiver disponível, abra uma issue pública que diga apenas que há um problema de segurança e peça um canal privado. Não inclua o conteúdo da falha.

Inclua no relato:

- o que acontece e qual o impacto (por exemplo, vazamento de chave, gasto fora do plano, execução de código);
- passos para reproduzir, versão do plugin, do OpenCode e do Node;
- se possível, uma sugestão de correção.

Não cole chaves de API reais, o conteúdo de `hmac.key` nem logs com dados que não sejam seus. Se uma chave aparecer em algum lugar por engano, revogue-a antes de relatar.

Este é um projeto mantido sem equipe dedicada e sem prazo contratual de resposta. Relatos de boa-fé serão lidos e respondidos o quanto antes, e a correção será creditada a quem relatou, se a pessoa quiser.

## O que consideramos vulnerabilidade

- A chave da Command Code sendo enviada a um host que não seja `api.commandcode.ai`, gravada em disco ou exibida em log ou mensagem de erro.
- Contorno da política `onDemand`, ou gasto fora do plano sem a liberação prevista.
- Seguir redirecionamento, aceitar protocolo diferente de HTTPS ou host fora da lista de permissão.
- Escalada via arquivos do diretório de estado (links simbólicos, permissões, escrita fora do diretório).
- Prompt que faça o classificador escolher modelo, mudar o perfil ou a política, ou mover a faixa mais de um degrau.
- Texto de prompt aparecendo no log de decisões.
- Execução de código a partir de dados externos (catálogo, billing, resposta do classificador, configuração).

## Fora do escopo

- Comportamento da API da Command Code ou do OpenCode em si (relate aos respectivos mantenedores).
- Qualquer coisa que exija acesso prévio à conta de usuário do sistema, que já lê o log, a configuração e a memória do processo.
- Notas de qualidade imprecisas na tabela de benchmarks. É um defeito de dados, não de segurança; abra uma issue comum.
- Avisos de `npm audit` na cadeia de `devDependencies` (por exemplo `glob` e `minimatch` dentro de `@opencode/plugin`), que não entram no plugin em tempo de execução. Se um aviso afetar o código distribuído, relate normalmente.

## Limitações conhecidas

Estas já são do nosso conhecimento e estão descritas em [Segurança e privacidade](docs/explicacao/seguranca-e-privacidade.md) e em [Custo, créditos e janelas](docs/explicacao/custo-e-janelas.md):

- Com créditos comprados ou gratuitos na conta, os modelos fora do plano contam como incluídos e `onDemand: "never"` não os bloqueia.
- O identificador da tarefa, que carrega o ID da sessão em claro, é gravado no log de decisões.
- A API de billing da Command Code não é documentada. O plugin só faz `GET` nela.

## Boas práticas para quem usa

- Instale o plugin só de um clone cujo código você revisou. O plugin roda com os privilégios do OpenCode.
- Mantenha `~/.local/state/commandcode-router/` com as permissões que o plugin cria (0700 no diretório, 0600 nos arquivos).
- Para evitar que trechos de prompt sigam para o classificador, use `"classifier": { "enabled": false }`.
