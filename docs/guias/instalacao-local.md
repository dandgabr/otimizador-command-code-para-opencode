# Guia: instalar a partir do código-fonte

Como colocar o plugin para rodar no OpenCode usando um clone local ou o pacote npm (a primeira publicação no npmjs.com ainda está pendente; veja [limites conhecidos](../../README.md#limites-conhecidos)). Se você nunca rodou o plugin, o [tutorial](../tutorial-primeira-execucao.md) é um caminho mais guiado.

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

2. Use o instalador da CLI `ccr` para criar `plugins/ccr.ts` (e `plugins/ccr-tui.ts` com `--tui`) no diretório de configuração do OpenCode (`~/.config/opencode`, ou `$XDG_CONFIG_HOME/opencode`):

   ```bash
   npm run ccr -- install --tui
   ```

   Opções úteis:
   - `--dry-run`: apenas mostra o que faria, sem escrever em disco.
   - `--copy`: copia `src/` (ou `dist/` no pacote npm), `data/quality-manual.json`, `package.json` e o marcador `.ccr-managed` para `plugins/commandcode-router/` em vez de referenciar o clone (não copia `node_modules`).
   - `--config-dir <dir>`: usa outro diretório de configuração do OpenCode.

   Arquivos pré-existentes que não foram criados pelo roteador recebem backup `.bak` antes da sobrescrita; links simbólicos nos destinos são recusados.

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

Use o desinstalador gerenciado:

```bash
npm run ccr -- uninstall
```

Ele remove apenas `plugins/ccr.ts`, `plugins/ccr-tui.ts` e (se existir) `plugins/commandcode-router/` criados pelo roteador. Reinicie o OpenCode em seguida e troque o modelo em sessões que usavam `commandcode/roteamento`.

O estado em disco fica em `~/.local/state/commandcode-router/` (ou `$XDG_STATE_HOME/commandcode-router/`): `decisions.jsonl`, `on-demand-ledger.json`, `quality-history.json`, `notifications.jsonl` e `hmac.key`. Pode apagar a pasta inteira. O arquivo `~/.config/opencode/commandcode-router.jsonc`, se você criou, também é seu para apagar.

## Atualizar

```bash
cd commandcode-router
git pull
npm install
```

Reinicie o OpenCode em seguida.

## Problemas

Veja o [guia de diagnóstico](diagnostico.md).
