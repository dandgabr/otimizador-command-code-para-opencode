import type { ModelInfo, PeakSchedule, PriceBand, TokenUsage } from './types.ts';

/** Valida que `value` é finito e não negativo; senão lança `RangeError`. */
function assertNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} deve ser um número finito e não negativo (recebido: ${String(value)})`);
  }
}

/**
 * Diz se um instante cai no pico de preço.
 *
 * Usa sempre o relógio UTC, então o fuso da máquina não influencia o resultado.
 * Antes de `effectiveFrom` nunca há pico.
 *
 * @param at - Instante da chamada.
 * @param peak - Regra de pico do modelo.
 * @returns `true` se o preço de pico se aplica.
 */
export function isPeak(at: Date, peak: PeakSchedule): boolean {
  if (at.getTime() < Date.parse(peak.effectiveFrom)) return false;
  if (!peak.weekdaysUtc.includes(at.getUTCDay())) return false;
  const hour = at.getUTCHours();
  return peak.windows.some((w) => hour >= w.startHourUtc && hour < w.endHourUtc);
}

/**
 * Escolhe a faixa de preço pelo tamanho do contexto.
 *
 * "Acima de N" é estritamente `> N`: um contexto de exatamente N tokens fica na faixa anterior.
 *
 * @param bands - Faixas do modelo (qualquer ordem).
 * @param contextTokens - Tokens de contexto da chamada.
 * @returns A faixa de maior limite que o contexto ultrapassa.
 * @throws {RangeError} Se não houver faixa base (`overContextTokens: 0`).
 */
export function selectPriceBand(bands: readonly PriceBand[], contextTokens: number): PriceBand {
  assertNonNegative('contextTokens', contextTokens);
  let chosen: PriceBand | undefined;
  for (const band of bands) {
    const applies = band.overContextTokens === 0 || contextTokens > band.overContextTokens;
    if (applies && (chosen === undefined || band.overContextTokens > chosen.overContextTokens)) chosen = band;
  }
  if (chosen === undefined) throw new RangeError('o modelo não tem faixa de preço base');
  return chosen;
}

/**
 * Calcula o custo estimado de uma chamada em US$.
 *
 * Os tokens de cache (leitura e escrita) contam como contexto para escolher a faixa.
 * No pico, todos os preços (inclusive o de cache) são multiplicados.
 *
 * @param model - Modelo com faixas de preço e regra de pico.
 * @param usage - Tokens da chamada.
 * @param at - Instante da chamada.
 * @returns Custo em US$ (≥ 0).
 * @throws {RangeError} Se algum contador de tokens for negativo ou não finito.
 */
export function costUsd(model: ModelInfo, usage: TokenUsage, at: Date): number {
  assertNonNegative('input', usage.input);
  assertNonNegative('output', usage.output);
  assertNonNegative('cacheRead', usage.cacheRead);
  assertNonNegative('cacheWrite', usage.cacheWrite);
  const band = selectPriceBand(model.priceBands, usage.input + usage.cacheRead + usage.cacheWrite);
  const base =
    (usage.input * band.inputPerM +
      usage.output * band.outputPerM +
      usage.cacheRead * band.cacheReadPerM +
      usage.cacheWrite * band.cacheWritePerM) /
    1_000_000;
  const peak = model.peak;
  return peak !== undefined && isPeak(at, peak) ? base * peak.multiplier : base;
}

/**
 * Converte US$ em créditos do plano, aplicando o fator de cota do modelo.
 *
 * @param usd - Custo em US$ (≥ 0).
 * @param creditFactor - Créditos por US$ (> 0).
 * @returns Créditos consumidos.
 * @throws {RangeError} Se `usd` for inválido ou `creditFactor` não for finito e positivo.
 */
export function creditsFor(usd: number, creditFactor: number): number {
  assertNonNegative('usd', usd);
  if (!Number.isFinite(creditFactor) || creditFactor <= 0) {
    throw new RangeError(`creditFactor deve ser finito e positivo (recebido: ${String(creditFactor)})`);
  }
  return usd * creditFactor;
}

/**
 * Custo de uma chamada em créditos do plano (atalho de {@link costUsd} + {@link creditsFor}).
 *
 * @param model - Modelo.
 * @param usage - Tokens da chamada.
 * @param at - Instante da chamada.
 * @returns Créditos consumidos.
 */
export function costCredits(model: ModelInfo, usage: TokenUsage, at: Date): number {
  return creditsFor(costUsd(model, usage, at), model.creditFactor);
}
