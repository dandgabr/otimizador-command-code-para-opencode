import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { costCredits, costUsd, creditsFor, isPeak, selectPriceBand } from '../../src/core/pricing.ts';
import { band, check, DEEPSEEK, DEEPSEEK_PEAK, SONNET, utc } from './helpers.ts';

const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

describe('isPeak', () => {
  // Segunda 2026-12-14 é dia útil UTC.
  it.each([
    ['2026-12-14T00:59:59Z', false],
    ['2026-12-14T01:00:00Z', true],
    ['2026-12-14T03:59:59Z', true],
    ['2026-12-14T04:00:00Z', false],
    ['2026-12-14T05:59:59Z', false],
    ['2026-12-14T06:00:00Z', true],
    ['2026-12-14T09:59:59Z', true],
    ['2026-12-14T10:00:00Z', false],
  ])('limites de hora em %s => %s', (iso, expected) => {
    expect(isPeak(utc(iso), DEEPSEEK_PEAK)).toBe(expected);
  });

  it('sexta 09:59 está no pico e sábado 01:00 não', () => {
    expect(isPeak(utc('2026-12-18T09:59:00Z'), DEEPSEEK_PEAK)).toBe(true);
    expect(isPeak(utc('2026-12-19T01:00:00Z'), DEEPSEEK_PEAK)).toBe(false);
  });

  it('domingo 06:00 fora; segunda 01:00 dentro', () => {
    expect(isPeak(utc('2026-12-20T06:00:00Z'), DEEPSEEK_PEAK)).toBe(false);
    expect(isPeak(utc('2026-12-21T01:00:00Z'), DEEPSEEK_PEAK)).toBe(true);
  });

  it('sexta 22:00 em São Paulo (UTC-3) é sábado 01:00 UTC e fica fora do pico', () => {
    expect(isPeak(new Date('2026-12-18T22:00:00-03:00'), DEEPSEEK_PEAK)).toBe(false);
  });

  it('respeita a vigência em 2026-08-16T16:00Z (domingo)', () => {
    expect(isPeak(utc('2026-08-16T15:59:59.999Z'), DEEPSEEK_PEAK)).toBe(false);
    expect(isPeak(utc('2026-08-16T16:00:00Z'), DEEPSEEK_PEAK)).toBe(false); // domingo
    expect(isPeak(utc('2026-08-17T01:00:00Z'), DEEPSEEK_PEAK)).toBe(true); // primeira segunda
  });

  it('antes da vigência nunca há pico, mesmo em dia útil e hora de pico', () => {
    expect(isPeak(utc('2026-08-14T02:00:00Z'), DEEPSEEK_PEAK)).toBe(false);
  });

  it('as transições de horário de verão não deslocam a janela UTC', () => {
    for (const iso of ['2026-03-09T01:00:00Z', '2026-11-02T01:00:00Z', '2026-10-26T06:00:00Z']) {
      // após a vigência só interessa 2026-11-02 (segunda); as demais são anteriores
      expect(isPeak(utc(iso), DEEPSEEK_PEAK)).toBe(Date.parse(iso) >= Date.parse(DEEPSEEK_PEAK.effectiveFrom));
    }
  });
});

describe('selectPriceBand', () => {
  const bands = [band(0, { inputPerM: 1 }), band(100_000, { inputPerM: 5 }), band(200_000, { inputPerM: 9 })];

  it.each([
    [0, 1],
    [99_999, 1],
    [100_000, 1], // estritamente acima
    [100_001, 5],
    [199_999, 5],
    [200_000, 5],
    [200_001, 9],
  ])('contexto %i usa a faixa de entrada %i', (ctx, input) => {
    expect(selectPriceBand(bands, ctx).inputPerM).toBe(input);
  });

  it('não depende da ordem das faixas', () => {
    expect(selectPriceBand([...bands].reverse(), 150_000).inputPerM).toBe(5);
  });

  it('lança sem faixa base', () => {
    expect(() => selectPriceBand([band(100_000)], 10)).toThrow(RangeError);
  });

  it('rejeita contexto inválido', () => {
    expect(() => selectPriceBand(bands, -1)).toThrow(RangeError);
    expect(() => selectPriceBand(bands, Number.NaN)).toThrow(RangeError);
  });
});

describe('costUsd', () => {
  const usage = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 0 };

  it('fora do pico usa a tabela base (0.15 + 0.60 + 0.003)', () => {
    expect(costUsd(DEEPSEEK, usage, utc('2026-12-19T12:00:00Z'))).toBeCloseTo(0.753, 10);
  });

  it('no pico dobra tudo, inclusive o cache (0.30 / 1.20 / 0.006)', () => {
    expect(costUsd(DEEPSEEK, usage, utc('2026-12-14T02:00:00Z'))).toBeCloseTo(1.506, 10);
  });

  it('modelo sem pico ignora o horário', () => {
    const a = costUsd(SONNET, usage, utc('2026-12-14T02:00:00Z'));
    const b = costUsd(SONNET, usage, utc('2026-12-19T12:00:00Z'));
    expect(a).toBe(b);
  });

  it('tokens de cache contam como contexto para escolher a faixa', () => {
    const tiered = { ...SONNET, priceBands: [band(0, { inputPerM: 1, outputPerM: 0, cacheReadPerM: 0 }), band(100_000, { inputPerM: 4, outputPerM: 0, cacheReadPerM: 0 })] };
    const u = { input: 60_000, output: 0, cacheRead: 40_001, cacheWrite: 0 };
    expect(costUsd(tiered, u, utc('2026-12-19T12:00:00Z'))).toBeCloseTo((60_000 * 4) / 1e6, 10);
  });

  it('rejeita contadores inválidos', () => {
    expect(() => costUsd(SONNET, { ...ZERO, input: -1 }, utc('2026-12-19T00:00:00Z'))).toThrow(RangeError);
    expect(() => costUsd(SONNET, { ...ZERO, output: Number.POSITIVE_INFINITY }, utc('2026-12-19T00:00:00Z'))).toThrow(RangeError);
    expect(() => costUsd(SONNET, { ...ZERO, cacheRead: Number.NaN }, utc('2026-12-19T00:00:00Z'))).toThrow(RangeError);
    expect(() => costUsd(SONNET, { ...ZERO, cacheWrite: -5 }, utc('2026-12-19T00:00:00Z'))).toThrow(RangeError);
  });
});

describe('creditsFor / costCredits', () => {
  it('multiplica pelo fator de cota', () => {
    expect(creditsFor(2, 10)).toBe(20);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('rejeita fator %s', (f) => {
    expect(() => creditsFor(1, f)).toThrow(RangeError);
  });

  it('rejeita usd negativo', () => {
    expect(() => creditsFor(-0.01, 1)).toThrow(RangeError);
  });

  it('1 US$ de Sonnet consome 10× os créditos de 1 US$ de DeepSeek', () => {
    const u = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
    const at = utc('2026-12-19T12:00:00Z');
    expect(costCredits(SONNET, u, at) / costUsd(SONNET, u, at)).toBe(10);
    expect(costCredits(DEEPSEEK, u, at) / costUsd(DEEPSEEK, u, at)).toBe(1);
  });
});

describe('propriedades', () => {
  const tokens = fc.integer({ min: 0, max: 5_000_000 });
  const usageArb = fc.record({ input: tokens, output: tokens, cacheRead: tokens, cacheWrite: tokens });
  const instant = fc.date({ min: new Date('2026-08-17T00:00:00Z'), max: new Date('2027-12-31T00:00:00Z'), noInvalidDate: true });

  it('o custo é sempre ≥ 0', () => {
    check(fc.property(usageArb, instant, (u, at) => costUsd(DEEPSEEK, u, at) >= 0));
  });

  it('é monotônico em cada contador (mesma faixa de contexto)', () => {
    check(
      fc.property(usageArb, instant, tokens, (u, at, extra) => {
        const more = { ...u, output: u.output + extra };
        return costUsd(SONNET, more, at) >= costUsd(SONNET, u, at);
      }),
    );
  });

  it('o pico custa exatamente o dobro do fora de pico', () => {
    check(
      fc.property(usageArb, (u) => {
        const peak = costUsd(DEEPSEEK, u, utc('2026-12-14T02:00:00Z'));
        const off = costUsd(DEEPSEEK, u, utc('2026-12-19T12:00:00Z'));
        return Math.abs(peak - 2 * off) < 1e-9;
      }),
    );
  });

  it('deslocar o relógio 7 dias não muda o preço', () => {
    check(
      fc.property(usageArb, instant, (u, at) => {
        const later = new Date(at.getTime() + 7 * 24 * 3600 * 1000);
        return costUsd(DEEPSEEK, u, at) === costUsd(DEEPSEEK, u, later);
      }),
    );
  });
});
