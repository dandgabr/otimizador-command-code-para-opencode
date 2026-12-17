import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { combinePressure, DEFAULT_PRESSURE, FIVE_HOUR_MS, WEEK_MS, windowPressure, type WindowUsage } from '../../src/core/windows.ts';
import { check } from './helpers.ts';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const FUTURE = NOW + FIVE_HOUR_MS / 2;

describe('janela: limiar de exclusão em 95% do teto', () => {
  it.each([
    [0, false],
    [94, false],
    [94.99, false],
    [94.999999, false],
    [95, true],
    [95.000001, true],
    [99.99, true],
    [100, true],
    [100.01, true],
    [250, true],
  ])('uso %s de cap 100 -> excluded=%s', (used, excluded) => {
    expect(windowPressure({ used, cap: 100, resetAtMs: FUTURE }, FIVE_HOUR_MS, NOW).excluded).toBe(excluded);
  });

  it('o limiar vale também para caps pequenos e fracionários (19/20 e 13,3/14)', () => {
    expect(windowPressure({ used: 19, cap: 20, resetAtMs: FUTURE }, FIVE_HOUR_MS, NOW).excluded).toBe(true);
    expect(windowPressure({ used: 18.99, cap: 20, resetAtMs: FUTURE }, FIVE_HOUR_MS, NOW).excluded).toBe(false);
    expect(windowPressure({ used: 13.2, cap: 14, resetAtMs: FUTURE }, FIVE_HOUR_MS, NOW).excluded).toBe(false);
    expect(windowPressure({ used: 13.4, cap: 14, resetAtMs: FUTURE }, FIVE_HOUR_MS, NOW).excluded).toBe(true);
  });

  it('exclusão devolve o multiplicador máximo', () => {
    expect(windowPressure({ used: 100, cap: 100, resetAtMs: FUTURE }, FIVE_HOUR_MS, NOW)).toEqual({ multiplier: DEFAULT_PRESSURE.max, excluded: true });
  });

  it('uso 0 perto do reset: multiplicador mínimo (generoso), nunca excluído', () => {
    expect(windowPressure({ used: 0, cap: 14, resetAtMs: NOW + 1000 }, FIVE_HOUR_MS, NOW)).toEqual({ multiplier: DEFAULT_PRESSURE.min, excluded: false });
  });
});

describe('janela: cap zero, inválido ou ausente', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('cap %s sem exceeded é neutra', (cap) => {
    expect(windowPressure({ used: 5, cap, resetAtMs: FUTURE }, FIVE_HOUR_MS, NOW)).toEqual({ multiplier: 1, excluded: false });
  });

  it('cap 0 com exceeded=true ainda exclui; exceeded=false não exclui', () => {
    expect(windowPressure({ used: 0, cap: 0, exceeded: true }, FIVE_HOUR_MS, NOW).excluded).toBe(true);
    expect(windowPressure({ used: 0, cap: 0, exceeded: false }, FIVE_HOUR_MS, NOW).excluded).toBe(false);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('used %s é tratado como dado inválido (neutro)', (used) => {
    expect(windowPressure({ used, cap: 10, resetAtMs: FUTURE }, FIVE_HOUR_MS, NOW)).toEqual({ multiplier: 1, excluded: false });
  });
});

describe('janela: resetAt no passado, agora ou ausente', () => {
  const heavy: WindowUsage = { used: 100, cap: 100, exceeded: true };

  it('reset no passado: renovada, mesmo com uso esgotado e exceeded=true', () => {
    expect(windowPressure({ ...heavy, resetAtMs: NOW - 1 }, FIVE_HOUR_MS, NOW)).toEqual({ multiplier: 1, excluded: false });
  });

  it('reset exatamente agora conta como renovada; 1 ms depois ainda não', () => {
    expect(windowPressure({ ...heavy, resetAtMs: NOW }, FIVE_HOUR_MS, NOW).excluded).toBe(false);
    expect(windowPressure({ ...heavy, resetAtMs: NOW + 1 }, FIVE_HOUR_MS, NOW).excluded).toBe(true);
  });

  it('reset ausente: usa o próprio uso como referência (multiplicador 1) e ainda exclui no teto', () => {
    expect(windowPressure({ used: 50, cap: 100 }, FIVE_HOUR_MS, NOW)).toEqual({ multiplier: 1, excluded: false });
    expect(windowPressure({ used: 96, cap: 100 }, FIVE_HOUR_MS, NOW).excluded).toBe(true);
  });

  it('reset NaN é tratado como ausente (não como passado)', () => {
    expect(windowPressure({ used: 50, cap: 100, resetAtMs: Number.NaN }, FIVE_HOUR_MS, NOW)).toEqual({ multiplier: 1, excluded: false });
  });

  it('duração zero ou negativa não divide por zero: cai na referência do uso', () => {
    expect(windowPressure({ used: 50, cap: 100, resetAtMs: FUTURE }, 0, NOW)).toEqual({ multiplier: 1, excluded: false });
    expect(windowPressure({ used: 50, cap: 100, resetAtMs: FUTURE }, -5, NOW)).toEqual({ multiplier: 1, excluded: false });
  });

  it('janela semanal: mesma fórmula com a duração da semana', () => {
    const half = NOW + WEEK_MS / 2;
    expect(windowPressure({ used: 50, cap: 100, resetAtMs: half }, WEEK_MS, NOW).multiplier).toBeCloseTo(1, 10);
    expect(windowPressure({ used: 80, cap: 100, resetAtMs: half }, WEEK_MS, NOW).multiplier).toBeCloseTo(1.6, 10);
  });
});

describe('janela: propriedades', () => {
  const usage = fc.record({
    used: fc.double({ min: 0, max: 500, noNaN: true }),
    cap: fc.double({ min: 0.001, max: 500, noNaN: true }),
    resetAtMs: fc.integer({ min: NOW + 1, max: NOW + WEEK_MS * 2 }),
  });

  it('o multiplicador fica sempre em [min, max] e é finito, para qualquer entrada', () => {
    check(
      fc.property(
        fc.record({ used: fc.double(), cap: fc.double(), resetAtMs: fc.option(fc.double(), { nil: undefined }), exceeded: fc.option(fc.boolean(), { nil: undefined }) }),
        fc.constantFrom(0, FIVE_HOUR_MS, WEEK_MS),
        (u, d) => {
          const base = { used: u.used, cap: u.cap, ...(u.resetAtMs === undefined ? {} : { resetAtMs: u.resetAtMs }), ...(u.exceeded === undefined ? {} : { exceeded: u.exceeded }) };
          const p = windowPressure(base, d, NOW);
          return Number.isFinite(p.multiplier) && p.multiplier >= DEFAULT_PRESSURE.min && p.multiplier <= DEFAULT_PRESSURE.max;
        },
      ),
    );
  });

  it('excluded ⇔ (exceeded ou used/cap ≥ 0,95) quando os dados são válidos e o reset está à frente', () => {
    check(
      fc.property(usage, fc.boolean(), (u, exceeded) => {
        const p = windowPressure({ ...u, exceeded }, FIVE_HOUR_MS, NOW);
        return p.excluded === (exceeded || u.used / u.cap >= 0.95);
      }),
    );
  });

  it('combinar nunca reduz o multiplicador nem desfaz uma exclusão', () => {
    check(
      fc.property(fc.array(fc.record({ multiplier: fc.double({ min: 0.5, max: 3, noNaN: true }), excluded: fc.boolean() }), { minLength: 1, maxLength: 6 }), (ps) => {
        const c = combinePressure(ps);
        return ps.every((p) => c.multiplier >= p.multiplier) && (!ps.some((p) => p.excluded) || c.excluded);
      }),
    );
  });
});
