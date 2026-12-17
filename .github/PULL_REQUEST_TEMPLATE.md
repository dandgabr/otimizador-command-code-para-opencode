## O que muda e por quê

<!-- O problema, a mudança e como você verificou. Cole o resumo de `npm run check`. -->

Fecha #

## Tipo

- [ ] `feat`: funcionalidade nova
- [ ] `fix`: correção
- [ ] `docs`: só documentação
- [ ] `test` / `refactor` / `perf`
- [ ] `chore` / `ci`: dependências, esteira, ferramentas
- [ ] `sec`: segurança (se for vulnerabilidade ainda não pública, NÃO use este PR: veja o SECURITY.md)

## Verificação

- [ ] `npm run check` passa (tipos, lint e testes com cobertura de 100% em `src/**`).
- [ ] Escrevi o teste que falhava antes da mudança (TDD) e cobri os casos de borda.
- [ ] Se toca `src/core/**` ou `src/adapters/commandcode/errors.ts`: `npm run mutate` fica em 85% ou mais.
- [ ] Se toca horários, janelas ou pico: `npm run test:tz` passa.
- [ ] Os testes usam relógio e `fetch` falsos; nenhum exige credencial da Command Code.

## Documentação

- [ ] Atualizei a página de referência ou o guia afetado (e `docs/testes.md`, se a estratégia de testes mudou).
- [ ] Atualizei o README ou a documentação de configuração se houve mudança de configuração.

## Segurança e privacidade

- [ ] Não mexe em chave, hosts permitidos, política de gasto, classificador, estado em disco ou logs.
- [ ] Mexe, e expliquei abaixo o risco e a mitigação (li o [SECURITY.md](https://github.com/dandgabr/otimizador-command-code-para-opencode/blob/main/SECURITY.md)).
- [ ] Nenhum segredo, e-mail, identificador de conta ou caminho pessoal em código, testes, fixtures, docs ou commits.

## Compatibilidade

- [ ] Não muda configuração nem comportamento documentado.
- [ ] Muda configuração ou quebra compatibilidade (`!` no commit e `BREAKING CHANGE:` no corpo). Descrevi a migração.

## Dependências

- [ ] Não adiciona nem atualiza dependências.
- [ ] Adiciona ou atualiza: versão exata, justificativa abaixo, licença compatível com AGPL-3.0 (`node scripts/check-licenses.ts`), `package-lock.json` atualizado com `npm install --ignore-scripts`.

## Notas para quem revisa

<!-- Onde olhar primeiro, o que ficou de fora de propósito, riscos. -->
