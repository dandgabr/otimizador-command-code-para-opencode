/**
 * Fator de cota por modelo: quantos créditos do plano cada US$ de uso consome.
 *
 * **Não confirmado.** Vem da página de preços e limites da Command Code (`planAllowanceUsd`):
 * com 100 créditos no GOAT, o Sonnet rende US$ 10 de uso e o DeepSeek Flash US$ 100, então
 * `fator = 100 / cota`. A tabela é versionada aqui e deve ser recalibrada com `ccr doctor`.
 */
export const ALLOWANCE_VERSION = '2026-12-17';

/** Cota em US$ de uso por 100 créditos, no plano GOAT. */
export const GOAT_ALLOWANCE_USD: Readonly<Record<string, number>> = {
  'claude-sonnet-5-5': 10,
  'claude-haiku-5-5': 20,
  'meta/muse-ember-1.1': 20,
  'claude-opus-5-5': 20,
  'claude-fable-5-2': 20,
  'moonshotai/Kimi-K3.1-Pro': 60,
  'zai-org/GLM-5.3': 60,
  'deepseek/deepseek-v4.1-flash': 100,
};

/** Fator usado quando o modelo não consta na tabela (equivale a uma cota de US$ 20). */
export const DEFAULT_CREDIT_FACTOR = 5;

/** Fator de crédito de um modelo e se ele veio da tabela. */
export interface CreditFactor {
  /** Créditos por US$ (> 0). */
  readonly factor: number;
  /** `false` quando foi usado o valor padrão. */
  readonly known: boolean;
}

/**
 * Mescla a tabela padrão GOAT com sobrescritas válidas do usuário em um objeto sem protótipo.
 *
 * Entradas inválidas (não finitas ou `<= 0`) são ignoradas sem sobrescrever o valor padrão.
 *
 * @param overrides - Cotas personalizadas em US$ por 100 créditos.
 * @returns Tabela combinada e segura contra chaves de protótipo.
 */
export function mergeAllowances(overrides?: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  const out = Object.create(null) as Record<string, number>;
  for (const [k, v] of Object.entries(GOAT_ALLOWANCE_USD)) out[k] = v;
  if (overrides !== undefined) {
    for (const [k, v] of Object.entries(overrides)) {
      if (k !== '' && Number.isFinite(v) && v > 0 && Number.isFinite(100 / v)) out[k] = v;
    }
  }
  return out;
}

/**
 * Fator de crédito de um modelo.
 *
 * @param modelId - ID do modelo no provider.
 * @param table - Tabela de cotas (padrão: GOAT).
 * @returns Fator e se é conhecido; valores inválidos na tabela caem no padrão.
 */
export function creditFactorFor(modelId: string, table: Readonly<Record<string, number>> = GOAT_ALLOWANCE_USD): CreditFactor {
  const allowance = Object.hasOwn(table, modelId) ? table[modelId] : undefined;
  const factor = allowance === undefined ? Number.NaN : 100 / allowance;
  if (allowance === undefined || !Number.isFinite(allowance) || allowance <= 0 || !Number.isFinite(factor) || factor <= 0) {
    return { factor: DEFAULT_CREDIT_FACTOR, known: false };
  }
  return { factor, known: true };
}
