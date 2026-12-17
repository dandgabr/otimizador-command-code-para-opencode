import type { PeakSchedule } from '../../core/types.ts';

/**
 * Regra de pico dos modelos DeepSeek na Command Code.
 * Fonte: página de preços e limites (objeto `timeOfDay`), verificada em 17/12/2026.
 * Pico: 01–04 e 06–10 UTC, seg–sex, preço 2× (inclui cache); vale desde 2026-08-16T16:00Z.
 */
export const DEEPSEEK_PEAK: PeakSchedule = {
  effectiveFrom: '2026-08-16T16:00:00Z',
  windows: [
    { startHourUtc: 1, endHourUtc: 4 },
    { startHourUtc: 6, endHourUtc: 10 },
  ],
  weekdaysUtc: [1, 2, 3, 4, 5],
  multiplier: 2,
};

/** Modelos com preço de pico. Fora desta lista (ex.: `deepseek-v4-flash-fast`, `…-ultrafast`) não há pico. */
export const PEAK_MODEL_IDS: ReadonlySet<string> = new Set([
  'deepseek/deepseek-v4-pro',
  'deepseek/deepseek-v4-flash',
  'deepseek/deepseek-v4-flash-vision-exp',
  'deepseek/deepseek-v4.1-flash',
  'deepseek/deepseek-v4.1-flash-1214',
  'deepseek/deepseek-v4.1-flash-fast',
]);

/**
 * Regra de pico de um modelo.
 *
 * @param modelId - ID do modelo.
 * @returns A regra, ou `undefined` se o modelo não tem preço de pico.
 */
export function peakFor(modelId: string): PeakSchedule | undefined {
  return PEAK_MODEL_IDS.has(modelId) ? DEEPSEEK_PEAK : undefined;
}
