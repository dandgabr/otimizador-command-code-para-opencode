import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  combinePressure,
  DEFAULT_PRESSURE,
  FIVE_HOUR_MS,
  NEUTRAL_PRESSURE,
  windowPressure,
} from '../../src/core/windows.ts';
import { check } from './helpers.ts';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const HALF_RESET = NOW + FIVE_HOUR_MS / 2; // metade da janela decorrida

describe('windowPressure', () => {
  it('uso igual ao tempo decorrido é neutro', () => {
    const p = windowPressure({ used: 7, cap: 14, resetAtMs: HALF_RESET }, FIVE_HOUR_MS, NOW);
    expect(p.multiplier).toBeCloseTo(1, 10);
    expect(p.excluded).toBe(false);
  });

  it('uso à frente do tempo aumenta o multiplicador; atrás diminui', () => {
    const ahead = windowPressure({ used: 12, cap: 14, resetAtMs: HALF_RESET }, FIVE_HOUR_MS, NOW);
    const behind = windowPressure({ used: 1, cap: 14, resetAtMs: HALF_RESET }, FIVE_HOUR_MS, NOW);
    expect(ahead.multiplier).toBeGreaterThan(1);
    expect(behind.multiplier).toBeLessThan(1);
  });

  it.each([
    [0, false],
    [94.99, false],
    [95, true],
    [100, true],
    [150, true],
  ])('uso de %s%% do teto: excluído = %s', (pct, excluded) => {
    const p = windowPressure({ used: pct, cap: 100, resetAtMs: HALF_RESET }, FIVE_HOUR_MS, NOW);
    expect(p.excluded).toBe(excluded);
  });

  it('cap = 0, negativo ou NaN não divide por zero e é neutro', () => {
    for (const cap of [0, -5, Number.NaN]) {
      expect(windowPressure({ used: 3, cap, resetAtMs: HALF_RESET }, FIVE_HOUR_MS, NOW)).toEqual(NEUTRAL_PRESSURE);
    }
  });

  it('cap inválido mas exceeded=true ainda exclui', () => {
    expect(windowPressure({ used: 1, cap: 0, exceeded: true }, FIVE_HOUR_MS, NOW).excluded).toBe(true);
  });

  it('reset no passado ou agora significa janela renovada', () => {
    expect(windowPressure({ used: 99, cap: 100, resetAtMs: NOW - 1 }, FIVE_HOUR_MS, NOW)).toEqual(NEUTRAL_PRESSURE);
    expect(windowPressure({ used: 99, cap: 100, resetAtMs: NOW }, FIVE_HOUR_MS, NOW)).toEqual(NEUTRAL_PRESSURE);
  });

  it('sem resetAt usa o próprio uso como referência (neutro) mas ainda exclui perto do teto', () => {
    expect(windowPressure({ used: 50, cap: 100 }, FIVE_HOUR_MS, NOW).multiplier).toBeCloseTo(1, 10);
    expect(windowPressure({ used: 96, cap: 100 }, FIVE_HOUR_MS, NOW).excluded).toBe(true);
  });

  it('a flag exceeded exclui mesmo com uso baixo', () => {
    expect(windowPressure({ used: 1, cap: 100, exceeded: true, resetAtMs: HALF_RESET }, FIVE_HOUR_MS, NOW).excluded).toBe(true);
  });

  it('fração decorrida fora de [0,1] é limitada (reset muito distante)', () => {
    const far = NOW + 10 * FIVE_HOUR_MS;
    const p = windowPressure({ used: 50, cap: 100, resetAtMs: far }, FIVE_HOUR_MS, NOW);
    expect(p.multiplier).toBeCloseTo(2, 10); // decorrido limitado a 0: 1 + 2·(0,5 − 0)
  });

  it('o teto max é aplicado quando a fórmula passa dele', () => {
    const p = windowPressure({ used: 94, cap: 100, resetAtMs: NOW + 100 * FIVE_HOUR_MS }, FIVE_HOUR_MS, NOW, {
      ...DEFAULT_PRESSURE,
      k: 10,
    });
    expect(p.multiplier).toBe(DEFAULT_PRESSURE.max);
  });

  it('o multiplicador respeita os limites min/max', () => {
    check(
      fc.property(fc.double({ min: 0, max: 94, noNaN: true }), fc.integer({ min: 0, max: FIVE_HOUR_MS }), (pct, left) => {
        const p = windowPressure({ used: pct, cap: 100, resetAtMs: NOW + left }, FIVE_HOUR_MS, NOW);
        return p.multiplier >= DEFAULT_PRESSURE.min && p.multiplier <= DEFAULT_PRESSURE.max;
      }),
    );
  });

  it('não decresce com o uso (tempo fixo)', () => {
    check(
      fc.property(fc.double({ min: 0, max: 90, noNaN: true }), fc.double({ min: 0, max: 5, noNaN: true }), (a, d) => {
        const lo = windowPressure({ used: a, cap: 100, resetAtMs: HALF_RESET }, FIVE_HOUR_MS, NOW);
        const hi = windowPressure({ used: a + d, cap: 100, resetAtMs: HALF_RESET }, FIVE_HOUR_MS, NOW);
        return hi.multiplier >= lo.multiplier;
      }),
    );
  });
});

describe('combinePressure', () => {
  it('lista vazia é neutra', () => {
    expect(combinePressure([])).toEqual(NEUTRAL_PRESSURE);
  });

  it('usa o maior multiplicador e exclui se qualquer uma excluir', () => {
    const r = combinePressure([
      { multiplier: 1.2, excluded: false },
      { multiplier: 3, excluded: true },
      { multiplier: 0.8, excluded: false },
    ]);
    expect(r).toEqual({ multiplier: 3, excluded: true });
  });
});
