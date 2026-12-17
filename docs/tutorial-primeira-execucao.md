# Tutorial: primeira execução

Ao final você terá o plugin carregado no OpenCode, uma tarefa roteada e o motivo da escolha na tela. Leva uns dez minutos. Este tutorial segue um caminho só; para variações, veja os [guias](index.md#guias-práticos).

## O que você precisa

- Node 26 ou mais novo (`node --version`).
- OpenCode v2.5.1, com o provider `commandcode` já conectado, ou seja, você consegue usar um modelo da Command Code nele.
- Um plano ativo da Command Code.

## 1. Baixe o código e instale as dependências

```bash
git clone <url-do-repositorio> commandcode-router
cd commandcode-router
npm install
```

O plugin roda direto do TypeScript, sem etapa de build. O `npm install` é necessário porque o código carrega `zod` e `jsonc-parser` de `node_modules`.

Confirme que está tudo certo:

```bash
npm run check
```

O comando roda checagem de tipos, lint e testes com cobertura. Se terminar sem erro, o código está íntegro.

## 2. Aponte o OpenCode para o plugin

Crie o arquivo `plugins/ccr.ts` dentro do diretório de configuração do OpenCode, normalmente `~/.config/opencode`. Troque o caminho pelo do seu clone:

```ts
export { default } from '/caminho/absoluto/para/commandcode-router/src/plugin/index.ts';
```

Esse é o caminho validado nos testes ponta a ponta. Há uma alternativa pela lista `plugin` do `opencode.json`, descrita no [guia de instalação](guias/instalacao-local.md).

## 3. Reinicie o OpenCode e escolha o modelo

Abra o OpenCode de novo. O plugin cria um modelo virtual no provider da Command Code. Na lista de modelos procure `commandcode/roteamento` e selecione. Ele tem três variantes:

| Variante | Efeito |
|---|---|
| `economia` | Aceita notas de qualidade um pouco menores e escolhe variantes de raciocínio mais leves |
| `equilibrio` | O padrão |
| `qualidade` | Exige notas maiores e prefere variantes mais pesadas |

Fique com `equilibrio` por enquanto. Se o modelo `roteamento` não aparecer, vá para o [diagnóstico](guias/diagnostico.md#o-modelo-roteamento-não-aparece).

## 4. Faça um pedido simples

Mande algo que qualquer modelo resolve:

```text
Liste os arquivos de configuração do projeto e resuma cada um.
```

Nesse pedido, "liste" e "resuma" indicam trabalho mecânico (faixa 1). O roteador não precisa chamar nenhum classificador e escolhe o modelo mais barato do plano.

## 5. Veja o que foi decidido

Digite:

```text
/router why
```

A resposta tem este formato (os valores abaixo são um exemplo e vão variar com o seu plano e o horário):

```text
roteador ligado · plano individual-goat
tarefa <id-da-sessao>:1: faixa 1, categoria mecanica (confiança 0.83)
modelo: deepseek/deepseek-v4.1-flash · menor custo com qualidade ≥ 0.00
motivos: palavras da faixa 1: 2
```

Linha a linha: o estado do roteador e o plano lido da conta; a faixa e a categoria da tarefa com a confiança da heurística; o modelo escolhido com o motivo; e as pistas que levaram à faixa. O número depois de `≥` é o piso de qualidade que o modelo precisava atingir.

## 6. Faça um pedido difícil

Na mesma sessão, mande algo de outra natureza:

```text
Agora faça uma auditoria de segurança da autenticação: avalie riscos de injeção, vazamento de sessão e trade-offs entre as alternativas.
```

A palavra "agora" no início marca mudança de assunto, então abre uma tarefa nova. "Segurança", "auditoria", "autenticação" e "trade-off" levam à faixa 4. Rode `/router why` de novo. O piso sobe (0,75 no perfil `equilibrio`) e o modelo escolhido deve ser um dos mais fortes que o seu plano inclui. Com a tabela de notas atual, é comum nenhum modelo do plano atingir 0,75 em segurança. Nesse caso o roteador fica com o de maior nota disponível e o motivo, na linha `modelo:`, diz "ninguém atinge o piso". Isso é esperado e não indica erro.

## 7. Mude o perfil da tarefa

```text
/router profile economia
/router why
```

O piso cai 0,10 e a variante de raciocínio desce um degrau. O ajuste vale só para a tarefa em andamento: quando o roteador abrir uma tarefa nova, volta ao perfil da variante escolhida no modelo (ou ao do arquivo de configuração).

## 8. Olhe o log

Cada decisão fica numa linha de `decisions.jsonl`, em `~/.local/state/commandcode-router/` (ou em `$XDG_STATE_HOME/commandcode-router/`):

```bash
tail -n 2 ~/.local/state/commandcode-router/decisions.jsonl
```

O log guarda faixa, categoria, perfil, modelo, créditos estimados e motivo. Não guarda o texto dos prompts.

## Próximos passos

- Ajustar o comportamento: [Guia de configuração](guias/configuracao.md).
- Entender a escolha por dentro: [Como o roteador decide](explicacao/como-o-roteador-decide.md).
- Algo não saiu como esperado: [Diagnóstico](guias/diagnostico.md).
