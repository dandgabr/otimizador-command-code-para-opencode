const MAX_CHARS = 20_000;
const FILE_RE = /\b[\w./-]+\.(?:ts|tsx|js|jsx|mjs|py|go|rs|java|kt|c|cpp|h|cs|rb|php|sh|json|ya?ml|toml|md|sql|css|html)\b/gi;

/**
 * Extrai os nomes de arquivo citados num texto, em minúsculas e sem repetição.
 *
 * @param text - Texto bruto (só os primeiros 20 mil caracteres são analisados).
 * @returns Conjunto de nomes de arquivo.
 */
export function extractFiles(text: string): Set<string> {
  return new Set((text.slice(0, MAX_CHARS).match(FILE_RE) ?? []).map((f) => f.toLowerCase()));
}
