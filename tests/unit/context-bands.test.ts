import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseCatalog } from '../../src/adapters/commandcode/catalog.ts';
import { costUsd, selectPriceBand } from '../../src/core/pricing.ts';
import type { PriceBand } from '../../src/core/types.ts';
import { band, check, SONNET, utc } from './helpers.ts';

const BANDS: PriceBand[] = [band(0, { inputPerM: 1 }), band(100_000, { inputPerM: 2 }), band(200_000, { inputPerM: 4 })];
const AT = utc('2026-12-19T12:00:00Z'); // sábado, sem pico

describe('faixas de contexto: 100k e 200k ±1 ("acima de N" é estrito)', () => {
  it.each([
    [0, 0],
    [1, 0],
    [99_999, 0],
    [100_000, 0],
    [100_001, 100_000],
    [199_999, 100_000],
    [200_000, 100_000],
    [200_001, 200_000],
    [10_000_000, 200_000],
  ])('contexto %i -> faixa acima de %i', (ctx, over) => {
    expect(selectPriceBand(BANDS, ctx).overContextTokens).toBe(over);
  });

  it('o custo dá o salto exatamente depois do limite (input puro)', () => {
    const m = { ...SONNET, priceBands: BANDS };
    const per = (n: number): number => costUsd(m, { input: n, output: 0, cacheRead: 0, cacheWrite: 0 }, AT) / n;
    expect(per(100_000) * 1e6).toBeCloseTo(1, 9);
    expect(per(100_001) * 1e6).toBeCloseTo(2, 9);
    expect(per(200_000) * 1e6).toBeCloseTo(2, 9);
    expect(per(200_001) * 1e6).toBeCloseTo(4, 9);
  });

  it('cache de leitura e de escrita contam para a faixa, mas a saída não', () => {
    const m = { ...SONNET, priceBands: BANDS };
    const cost = (u: { input: number; output: number; cacheRead: number; cacheWrite: number }): number => costUsd(m, u, AT);
    // 99_999 de input + 1 de cacheRead = 100_000 -> ainda faixa base
    expect(cost({ input: 99_999, output: 0, cacheRead: 1, cacheWrite: 0 })).toBeCloseTo((99_999 * 1 + 0.1) / 1e6, 12);
    // +1 token a mais de cacheWrite empurra para a faixa seguinte
    expect(cost({ input: 99_999, output: 0, cacheRead: 1, cacheWrite: 1 })).toBeCloseTo((99_999 * 2 + 0.1 + 1.25) / 1e6, 12);
    // saída enorme não muda a faixa
    expect(cost({ input: 1, output: 500_000, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo((1 * 1 + 500_000 * 2) / 1e6, 12);
  });

  it('propriedade: a faixa só sobe (nunca desce) quando o contexto cresce', () => {
    check(
      fc.property(fc.nat(500_000), fc.nat(500_000), (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        return selectPriceBand(BANDS, lo).overContextTokens <= selectPriceBand(BANDS, hi).overContextTokens;
      }),
    );
  });
});

describe('faixas vindas do catálogo (contextTiers com maxContext)', () => {
  const rates = (n: number): object => ({ inputCost: n, outputCost: n * 2, cacheReadCost: 0, cacheWriteCost: 0 });
  const catalog = {
    data: [
      {
        id: 'tiered/model',
        minimumPlan: 'individual-go',
        context_length: 1_000_000,
        pricing: { ...rates(1), contextTiers: [{ maxContext: 100_000, rates: rates(1) }, { maxContext: 200_000, rates: rates(2) }, { rates: rates(4) }] },
      },
    ],
  };

  it('converte limites superiores em faixas "acima de N" e respeita ±1', () => {
    const [m] = parseCatalog(catalog, { userPlan: 'individual-go', extraCredits: 0 }).models;
    if (m === undefined) throw new Error('modelo ausente');
    expect(m.priceBands.map((b) => b.overContextTokens)).toEqual([0, 100_000, 200_000]);
    const price = (n: number): number => costUsd(m, { input: n, output: 0, cacheRead: 0, cacheWrite: 0 }, AT) * (1e6 / n);
    expect(price(100_000)).toBeCloseTo(1, 9);
    expect(price(100_001)).toBeCloseTo(2, 9);
    expect(price(200_000)).toBeCloseTo(2, 9);
    expect(price(200_001)).toBeCloseTo(4, 9);
  });

  it('modelo sem reasoningEfforts não tem variantes', () => {
    const [m] = parseCatalog(catalog, { userPlan: 'individual-go', extraCredits: 0 }).models;
    expect(m?.variants).toEqual([]);
  });

  it('contextTiers vazio cai na tabela base', () => {
    const c = { data: [{ ...catalog.data[0], pricing: { ...rates(3), contextTiers: [] } }] };
    const [m] = parseCatalog(c, { userPlan: 'individual-go', extraCredits: 0 }).models;
    expect(m?.priceBands).toHaveLength(1);
    expect(m?.priceBands[0]?.inputPerM).toBe(3);
  });
});
