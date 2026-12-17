# Guia: instalar a partir do código-fonte

Como colocar o plugin para rodar no OpenCode usando um clone local. Não há instalador, pacote no npm nem bundle copiado ainda (veja [limites conhecidos](../../README.md#limites-conhecidos)). Se você nunca rodou o plugin, o [tutorial](../tutorial-primeira-execucao.md) é um caminho mais guiado.

## Requisitos

- Node 26 ou mais novo. O código roda direto do TypeScript (remoção de tipos do Node, sem build), por isso a versão importa.
- OpenCode v2.5.1. A API de plugins v2 é experimental e os tipos usados estão fixados nessa versão; em outras versões o comportamento pode mudar.
- O provider `commandcode` conectado no OpenCode. O plugin lê a chave por esse provider; se não achar, tenta a variável de ambiente `CMD_API_KEY`.

## Instalar

1. Clone e instale as dependências no próprio clone. O plugin importa `zod` e `jsonc-parser` de `node_modules`, então não dá para mover só a pasta `src/`.

   ```bash
   git clone <url-do-repositorio> commandcode-router
   cd commandcode-router
   npm install
   ```

2. Crie `plugins/ccr.ts` no diretório de configuração do OpenCode. Esse diretório é `~/.config/opencode`, a menos que você use `OPENCODE_CONFIG_DIR`.

   ```ts
   export { default } from '/caminho/absoluto/para/commandcode-router/src/plugin/index.ts';
   ```

   Use caminho absoluto. Mover o clone depois exige editar esse arquivo.

3. Reinicie o OpenCode.

4. Selecione `commandcode/roteamento` na lista de modelos.

## Alternativa: caminho na lista `plugin`

O OpenCode também aceita um caminho local na lista `plugin` do `opencode.json`:

```jsonc
{
  "plugin": ["/caminho/absoluto/para/commandcode-router/src/plugin/index.ts"]
}
```

Esta forma não passou pelos testes ponta a ponta; a do `plugins/ccr.ts` sim. Se usar a alternativa e o modelo não aparecer, volte à primeira.

## Verificar

Dentro do OpenCode, rode `/router`. Se o comando existir e responder `roteador ligado; sem decisão nesta sessão.`, o plugin carregou.

O plugin só cria o modelo virtual se o provider `commandcode` estiver configurado. Sem ele, não faz nada e o OpenCode segue normalmente.

## Desinstalar

Apague `plugins/ccr.ts` (ou a entrada na lista `plugin`) e reinicie. Se alguma sessão antiga estava com `commandcode/roteamento` selecionado, escolha outro modelo; o modelo virtual deixa de existir sem o plugin.

O que o plugin deixou em disco fica em `~/.local/state/commandcode-router/` (ou `$XDG_STATE_HOME/commandcode-router/`): o log `decisions.jsonl` e a chave local `hmac.key`. Pode apagar a pasta inteira. O arquivo `~/.config/opencode/commandcode-router.jsonc`, se você criou, também é seu para apagar. Nada mais foi escrito.

## Atualizar

```bash
cd commandcode-router
git pull
npm install
```

Reinicie o OpenCode em seguida.

## Problemas

Veja o [guia de diagnóstico](diagnostico.md).
