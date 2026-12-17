import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  adjustByHistory,
  combineMetrics,
  DEFAULT_HISTORY,
  eloWinProbability,
  fitLinear,
  IMPUTED_WEIGHT_CAP,
  percentileRank,
} from '../../src/core/quality.ts';
import { check } from './helpers.ts';

describe('percentileRank', () => {
  const pool = [10, 20, 30, 40];
  it.each([
    [5, 0],
    [10, 0.25],
    [25, 0.5],
    [40, 1],
    [99, 1],
  ])('valor %i => %f', (v, expected) => expect(percentileRank(v, pool)).toBe(expected));

  it('pool vazio é neutro e valor inválido é 0', () => {
    expect(percentileRank(3, [])).toBe(0.5);
    expect(percentileRank(Number.NaN, pool)).toBe(0);
  });

  it('é estável ao acrescentar modelos fora da faixa relevante? não: depende só do pool fixo', () => {
    expect(percentileRank(25, pool)).toBe(percentileRank(25, [...pool]));
  });

  it('sempre em [0,1] e monotônica', () => {
    check(
      fc.property(fc.array(fc.double({ noNaN: true, min: 0, max: 100 }), { maxLength: 30 }), fc.double({ noNaN: true, min: 0, max: 100 }), fc.double({ noNaN: true, min: 0, max: 50 }), (p, v, d) => {
        const a = percentileRank(v, p);
        const b = percentileRank(v + d, p);
        return a >= 0 && a <= 1 && b >= a;
      }),
    );
  });
});

describe('eloWinProbability', () => {
  it('rating igual à âncora dá 0,5; +400 dá ~0,909', () => {
    expect(eloWinProbability(1500, 1500)).toBeCloseTo(0.5, 10);
    expect(eloWinProbability(1900, 1500)).toBeCloseTo(10 / 11, 10);
  });
});

describe('combineMetrics', () => {
  it('sem métrica utilizável devolve undefined', () => {
    expect(combineMetrics([])).toBeUndefined();
    expect(combineMetrics([{ value: 0.5, weight: 0, ageDays: 0 }, { value: Number.NaN, weight: 1, ageDays: 0 }])).toBeUndefined();
  });

  it('média ponderada simples', () => {
    const r = combineMetrics([
      { value: 1, weight: 1, ageDays: 0 },
      { value: 0, weight: 3, ageDays: 0 },
    ]);
    expect(r?.score).toBeCloseTo(0.25, 10);
    expect(r?.imputed).toBe(false);
  });

  it('o dado velho pesa menos (meia-vida de 90 dias)', () => {
    const r = combineMetrics([
      { value: 1, weight: 1, ageDays: 0 },
      { value: 0, weight: 1, ageDays: 90 },
    ]);
    expect(r?.score).toBeCloseTo(1 / 1.5, 10);
  });

  it('métrica imputada tem peso limitado e marca o resultado', () => {
    const r = combineMetrics([
      { value: 1, weight: 1, ageDays: 0 },
      { value: 0, weight: 10, ageDays: 0, imputed: true },
    ]);
    expect(r?.imputed).toBe(true);
    expect(r?.score).toBeCloseTo(1 / (1 + IMPUTED_WEIGHT_CAP), 10);
  });

  it('limita valores fora de [0,1]', () => {
    expect(combineMetrics([{ value: 7, weight: 1, ageDays: 0 }])?.score).toBe(1);
  });
});

describe('fitLinear', () => {
  it('recupera uma reta exata', () => {
    const f = fitLinear([1, 2, 3], [3, 5, 7]);
    expect(f.a).toBeCloseTo(1, 10);
    expect(f.b).toBeCloseTo(2, 10);
  });

  it('casos degenerados', () => {
    expect(fitLinear([], [])).toEqual({ a: 0.5, b: 0 });
    expect(fitLinear([2, 2], [1, 3])).toEqual({ a: 2, b: 0 });
  });
});

describe('adjustByHistory', () => {
  it('abaixo de 10 tarefas não ajusta (9) e a partir de 10 ajusta', () => {
    expect(adjustByHistory(0.6, { successes: 0, trials: 9 })).toBe(0.6);
    expect(adjustByHistory(0.6, { successes: 0, trials: 10 })).toBeLessThan(0.6);
  });

  it('o ajuste nunca passa de ±20% da nota', () => {
    expect(adjustByHistory(0.5, { successes: 0, trials: 100 })).toBeCloseTo(0.5 * (1 - 0.2), 10);
    expect(adjustByHistory(0.5, { successes: 100, trials: 100 })).toBeCloseTo(0.5 * (1 + 0.2), 10);
  });

  it('taxa igual ao baseline não muda a nota', () => {
    expect(adjustByHistory(0.5, { successes: 15, trials: 20 })).toBeCloseTo(0.5, 10);
  });

  it('propriedade: |ajuste| ≤ 20% e resultado em [0,1]', () => {
    check(
      fc.property(fc.double({ noNaN: true, min: 0, max: 1 }), fc.integer({ min: 0, max: 500 }), fc.integer({ min: 0, max: 500 }), (s, a, b) => {
        const trials = Math.max(a, b);
        const r = adjustByHistory(s, { successes: Math.min(a, b), trials });
        return r >= 0 && r <= 1 && Math.abs(r - s) <= s * DEFAULT_HISTORY.maxAdjustment + 1e-12;
      }),
    );
  });
});
