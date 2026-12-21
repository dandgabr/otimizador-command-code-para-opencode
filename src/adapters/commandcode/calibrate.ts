import type { ModelInfo } from '../../core/types.ts';
import { creditFactorFor, GOAT_ALLOWANCE_USD } from './allowance.ts';

/** Fotografia mínima dos créditos mensais para comparação antes/depois de uma chamada. */
export interface BillingSnapshot {
  /** Valor reportado em `credits.monthlyCredits`. */
  readonly monthlyCredits: number;
}

/** Semântica inferida de `monthlyCredits` com base em duas leituras. */
export type MonthlyCreditsSemantics = 'remaining' | 'used' | 'unknown';

/** Resultado da sonda empírica de `monthlyCredits` e cota implícita. */
export interface BillingProbeResult {
  /** Modelo usado na chamada entre as duas leituras. */
  readonly modelId: string;
  /** `'remaining'` se diminuiu, `'used'` se aumentou, `'unknown'` se não foi possível concluir. */
  readonly monthlyCreditsSemantics: MonthlyCreditsSemantics;
  /** Variação `after.monthlyCredits - before.monthlyCredits`. */
  readonly deltaCredits: number;
  /** Cota implícita em US$ por 100 créditos, ou `undefined` quando inconclusivo. */
  readonly impliedAllowanceUsd: number | undefined;
}

const EPSILON = 1e-9;

/**
 * Infere a semântica de `monthlyCredits` e a cota implícita comparando duas leituras ao redor de
 * uma chamada de custo estimado conhecido.
 *
 * @param before - Leitura anterior à chamada.
 * @param after - Leitura posterior à chamada.
 * @param modelId - ID do modelo testado.
 * @param estimatedUsd - Custo estimado da chamada em US$ (> 0).
 * @returns Semântica inferida, variação de créditos e cota implícita em US$ por 100 créditos.
 */
export function probeBillingSemantics(
  before: BillingSnapshot,
  after: BillingSnapshot,
  modelId: string,
  estimatedUsd: number,
): BillingProbeResult {
  if (
    !Number.isFinite(before.monthlyCredits) ||
    !Number.isFinite(after.monthlyCredits) ||
    !Number.isFinite(estimatedUsd) ||
    estimatedUsd <= 0
  ) {
    return { modelId, monthlyCreditsSemantics: 'unknown', deltaCredits: 0, impliedAllowanceUsd: undefined };
  }
  const delta = after.monthlyCredits - before.monthlyCredits;
  if (!Number.isFinite(delta) || Math.abs(delta) < EPSILON) {
    return { modelId, monthlyCreditsSemantics: 'unknown', deltaCredits: 0, impliedAllowanceUsd: undefined };
  }
  const implied = (estimatedUsd / Math.abs(delta)) * 100;
  return {
    modelId,
    monthlyCreditsSemantics: delta < 0 ? 'remaining' : 'used',
    deltaCredits: delta,
    impliedAllowanceUsd: Number.isFinite(implied) && implied > 0 ? implied : undefined,
  };
}

/**
 * Lista modelos incluídos no plano que ainda não possuem fator de cota conhecido na tabela.
 *
 * @param models - Modelos lidos do catálogo.
 * @param table - Tabela de cotas em US$ por 100 créditos (padrão: GOAT).
 * @returns IDs ordenados sem fator confirmado.
 */
export function auditCatalogAllowances(
  models: readonly Pick<ModelInfo, 'id' | 'includedInPlan'>[],
  table: Readonly<Record<string, number>> = GOAT_ALLOWANCE_USD,
): string[] {
  return [...new Set(models.filter((m) => m.includedInPlan && !creditFactorFor(m.id, table).known).map((m) => m.id))].sort();
}
