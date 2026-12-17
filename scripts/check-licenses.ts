/**
 * Confere as licenças de todas as dependências listadas no `package-lock.json` contra uma lista de permitidas.
 *
 * O projeto é AGPL-3.0. Licenças permissivas (MIT, Apache-2.0, BSD, ISC...) e o copyleft fraco por arquivo
 * (MPL-2.0) são compatíveis. Qualquer outra coisa (GPL-2.0-only, SSPL, BUSL, UNLICENSED, licença ausente)
 * derruba a verificação até um humano decidir. Roda sem dependência externa e sem rede.
 *
 * Uso: `node scripts/check-licenses.ts [caminho/do/package-lock.json]`
 */
import { readFileSync } from 'node:fs';

/** Identificadores SPDX aceitos, todos compatíveis com a AGPL-3.0. */
export const LICENCAS_PERMITIDAS: ReadonlySet<string> = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BlueOak-1.0.0',
  'CC-BY-3.0',
  'CC-BY-4.0',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MPL-2.0',
  'Python-2.0',
  'Unlicense',
  'AFL-2.1',
]);

/**
 * Avalia uma expressão SPDX simples. `OR` basta uma alternativa permitida; `AND` exige todas.
 * Parênteses só no nível externo (é o que aparece no ecossistema npm).
 *
 * @param expressao expressão SPDX, por exemplo `(AFL-2.1 OR BSD-3-Clause)`.
 * @returns `true` se a expressão for aceitável.
 */
export function licencaPermitida(expressao: string): boolean {
  const limpa = expressao.trim().replace(/^\(+/, '').replace(/\)+$/, '').trim();
  if (limpa === '') return false;
  const alternativas = limpa.split(/\s+OR\s+/);
  return alternativas.some((alt) => alt.split(/\s+AND\s+/).every((id) => LICENCAS_PERMITIDAS.has(id.trim())));
}

/** Uma dependência cuja licença não passou. */
export interface Violacao {
  readonly pacote: string;
  readonly licenca: string;
}

/**
 * Percorre o conteúdo de um `package-lock.json` (lockfileVersion 2 ou 3).
 *
 * @param lock objeto já lido do arquivo.
 * @returns dependências com licença ausente ou fora da lista.
 */
export function verificarLock(lock: unknown): Violacao[] {
  const pacotes = (lock as { packages?: Record<string, { license?: unknown }> }).packages ?? {};
  const violacoes: Violacao[] = [];
  for (const [caminho, info] of Object.entries(pacotes)) {
    if (caminho === '') continue; // o próprio projeto
    const licenca = typeof info.license === 'string' ? info.license : '(ausente)';
    if (!licencaPermitida(licenca)) violacoes.push({ pacote: caminho.replace(/^.*node_modules\//, ''), licenca });
  }
  return violacoes;
}

if (import.meta.main) {
  const arquivo = process.argv[2] ?? 'package-lock.json';
  const lock = JSON.parse(readFileSync(arquivo, 'utf8')) as unknown;
  const violacoes = verificarLock(lock);
  if (violacoes.length > 0) {
    for (const v of violacoes) process.stderr.write(`licença não permitida: ${v.pacote} -> ${v.licenca}\n`);
    process.stderr.write(`${String(violacoes.length)} dependência(s) com licença fora da lista (veja scripts/check-licenses.ts).\n`);
    process.exit(1);
  }
  process.stdout.write('Licenças de todas as dependências dentro da lista permitida.\n');
}
