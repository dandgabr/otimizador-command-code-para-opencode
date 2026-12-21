/**
 * Controles de conteúdo que alguns provedores aplicam a pedidos de segurança da informação.
 *
 * O catálogo público da Command Code não informa política de conteúdo; esta tabela é mantida à
 * mão e versionada aqui. No modo cibersegurança o roteador nunca envia chamadas a um modelo
 * marcado, nem como escolha principal, nem como auxiliar, nem como modelo seguro.
 *
 * A lista é de **prefixos**: `claude-` cobre `claude-haiku-5-5` e `claude-opus-5-5`, por exemplo.
 */

/** Versão da tabela; recalibre quando os provedores mudarem de política. */
export const SECURITY_RESTRICTIONS_VERSION = '2026-12-19';

/** Prefixos (em minúsculas) de modelos com controles sobre ações de segurança da informação. */
export const SECURITY_RESTRICTED_PREFIXES: readonly string[] = [
  'claude-', // Anthropic
  'gpt-', // OpenAI
  'o1-', // OpenAI (IDs de raciocínio avulsos)
  'o3-',
  'o4-',
  'openai/',
  'gemini-', // Google
  'google/',
];

/**
 * Diz se o modelo aplica controles a pedidos de segurança da informação.
 *
 * @param modelId - ID do modelo no provider (ex.: `claude-sonnet-5-5`).
 * @returns `true` se o modelo estiver sob os controles da tabela.
 */
export function blocksSecurityWork(modelId: string): boolean {
  const id = modelId.trim().toLowerCase();
  return SECURITY_RESTRICTED_PREFIXES.some((prefix) => id.startsWith(prefix));
}
