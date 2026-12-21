import * as fc from 'fast-check';
import type { ModelInfo, PeakSchedule, PriceBand } from '../../src/core/types.ts';

/** Regra de pico do DeepSeek na Command Code (01–04 e 06–10 UTC, seg–sex, 2×). */
export const DEEPSEEK_PEAK: PeakSchedule = {
  effectiveFrom: '2026-08-16T16:00:00Z',
  windows: [
    { startHourUtc: 1, endHourUtc: 4 },
    { startHourUtc: 6, endHourUtc: 10 },
  ],
  weekdaysUtc: [1, 2, 3, 4, 5],
  multiplier: 2,
};

/** Cria uma faixa de preço com valores padrão. */
export function band(over: number, p: Partial<PriceBand> = {}): PriceBand {
  return { overContextTokens: over, inputPerM: 1, outputPerM: 2, cacheReadPerM: 0.1, cacheWritePerM: 1.25, ...p };
}

/** DeepSeek V4.1 Flash (0.15 / 0.60 / 0.003), com pico. */
export const DEEPSEEK: ModelInfo = {
  id: 'deepseek/deepseek-v4.1-flash',
  priceBands: [{ overContextTokens: 0, inputPerM: 0.15, outputPerM: 0.6, cacheReadPerM: 0.003, cacheWritePerM: 0 }],
  peak: DEEPSEEK_PEAK,
  creditFactor: 1,
  contextLimit: 1_000_000,
  toolCall: true,
  includedInPlan: true,
  securityRestricted: false,
  variants: ['low', 'high', 'max'],
};

/** Claude Sonnet 5.5 (2 / 10 / 0.1 / 2.5), sem pico. */
export const SONNET: ModelInfo = {
  id: 'claude-sonnet-5-5',
  priceBands: [{ overContextTokens: 0, inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5 }],
  creditFactor: 10,
  contextLimit: 1_000_000,
  toolCall: true,
  includedInPlan: true,
  securityRestricted: true,
  variants: ['low', 'medium', 'high', 'xhigh', 'max'],
};

/** Constrói um instante UTC a partir de uma string ISO. */
export const utc = (iso: string): Date => new Date(iso);

/**
 * Executa uma propriedade síncrona do fast-check.
 *
 * `fc.assert` é tipado como `void | Promise<void>`; aqui as propriedades são síncronas,
 * então o resultado é descartado explicitamente.
 */
export function check<Ts extends unknown[]>(property: fc.Property<Ts>): void {
  void fc.assert(property);
}
