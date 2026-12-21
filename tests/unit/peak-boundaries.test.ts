import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { costUsd, isPeak } from '../../src/core/pricing.ts';
import type { ModelInfo, PeakSchedule } from '../../src/core/types.ts';
import { check, DEEPSEEK, DEEPSEEK_PEAK, utc } from './helpers.ts';

/**
 * Oráculo independente de `isPeak`: aritmética pura sobre o epoch (sem `Date`, sem fuso).
 * 1970-01-01 foi quinta-feira (dia 4), então `dow = (dias + 4) % 7`.
 */
function peakOracle(ms: number): boolean {
  if (ms < Date.parse('2026-08-16T16:00:00Z')) return false;
  const days = Math.floor(ms / 86_400_000);
  const dow = (days + 4) % 7;
  const hour = Math.floor((ms - days * 86_400_000) / 3_600_000);
  return dow >= 1 && dow <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

const WITHOUT_PEAK: ModelInfo = { id: DEEPSEEK.id, priceBands: DEEPSEEK.priceBands, creditFactor: DEEPSEEK.creditFactor, contextLimit: DEEPSEEK.contextLimit, toolCall: true, includedInPlan: true, securityRestricted: false, variants: [] };

// 2026-12-16 é quarta; 18 sexta; 19 sábado; 20 domingo; 21 segunda.
describe('pico: bordas exatas das janelas 01–04 e 06–10 UTC (quarta)', () => {
  it.each([
    ['2026-12-16T00:59:59.000Z', false],
    ['2026-12-16T00:59:59.999Z', false],
    ['2026-12-16T01:00:00.000Z', true],
    ['2026-12-16T03:59:59.000Z', true],
    ['2026-12-16T03:59:59.999Z', true],
    ['2026-12-16T04:00:00.000Z', false],
    ['2026-12-16T05:59:59.999Z', false],
    ['2026-12-16T06:00:00.000Z', true],
    ['2026-12-16T09:59:59.000Z', true],
    ['2026-12-16T09:59:59.999Z', true],
    ['2026-12-16T10:00:00.000Z', false],
    ['2026-12-16T00:00:00.000Z', false],
    ['2026-12-16T23:59:59.999Z', false],
  ])('%s -> pico=%s', (iso, expected) => {
    expect(isPeak(utc(iso), DEEPSEEK_PEAK)).toBe(expected);
  });
});

describe('pico: viradas de dia da semana', () => {
  it.each([
    ['sexta 09:59:59 ainda é pico', '2026-12-18T09:59:59Z', true],
    ['sexta 10:00:00 já não é', '2026-12-18T10:00:00Z', false],
    ['sexta 23:59:59 não é', '2026-12-18T23:59:59Z', false],
    ['sábado 00:00:00 não é', '2026-12-19T00:00:00Z', false],
    ['sábado 01:00:00 não é (sexta→sábado)', '2026-12-19T01:00:00Z', false],
    ['sábado 06:00:00 não é', '2026-12-19T06:00:00Z', false],
    ['domingo 09:59:59 não é', '2026-12-20T09:59:59Z', false],
    ['domingo 23:59:59 não é', '2026-12-20T23:59:59Z', false],
    ['segunda 00:59:59 não é', '2026-12-21T00:59:59Z', false],
    ['segunda 01:00:00 é (domingo→segunda)', '2026-12-21T01:00:00Z', true],
    ['segunda 09:59:59 é', '2026-12-21T09:59:59Z', true],
  ])('%s', (_name, iso, expected) => {
    expect(isPeak(utc(iso), DEEPSEEK_PEAK)).toBe(expected);
  });

  it('o horário local não conta: sexta 22:30 em São Paulo é sábado 01:30 UTC (fora)', () => {
    expect(isPeak(new Date('2026-12-18T22:30:00-03:00'), DEEPSEEK_PEAK)).toBe(false);
    // e segunda 22:30 local de Nova York é terça 03:30 UTC (dentro, pelo relógio UTC)
    expect(isPeak(new Date('2026-12-14T22:30:00-05:00'), DEEPSEEK_PEAK)).toBe(true);
  });
});

describe('pico: vigência em 2026-08-16T16:00:00Z', () => {
  // O dia 16/08/2026 é domingo, então a regra real nunca dispara nele; uma regra de teste com
  // todos os dias e o dia inteiro isola o instante exato da vigência.
  const always: PeakSchedule = {
    effectiveFrom: DEEPSEEK_PEAK.effectiveFrom,
    windows: [{ startHourUtc: 0, endHourUtc: 24 }],
    weekdaysUtc: [0, 1, 2, 3, 4, 5, 6],
    multiplier: 2,
  };

  it.each([
    ['2026-08-16T15:59:59.999Z', false],
    ['2026-08-16T16:00:00.000Z', true],
    ['2026-08-16T16:00:00.001Z', true],
  ])('%s -> %s', (iso, expected) => {
    expect(isPeak(utc(iso), always)).toBe(expected);
  });

  it('com a regra real: a última segunda antes da vigência está fora e a primeira depois está dentro', () => {
    expect(isPeak(utc('2026-08-10T02:00:00Z'), DEEPSEEK_PEAK)).toBe(false);
    expect(isPeak(utc('2026-08-17T02:00:00Z'), DEEPSEEK_PEAK)).toBe(true);
  });

  it('a vigência nunca é antecipada: nada antes dela é pico, em nenhuma hora', () => {
    check(
      fc.property(fc.integer({ min: Date.parse('2024-01-01T00:00:00Z'), max: Date.parse('2026-08-16T15:59:59Z') }), (ms) => !isPeak(new Date(ms), DEEPSEEK_PEAK)),
    );
  });
});

describe('pico: propriedades', () => {
  it('coincide com o oráculo aritmético em qualquer instante', () => {
    check(fc.property(fc.integer({ min: Date.parse('2026-01-01T00:00:00Z'), max: Date.parse('2028-12-31T23:59:59Z') }), (ms) => isPeak(new Date(ms), DEEPSEEK_PEAK) === peakOracle(ms)));
  });

  it('é periódico em 7 dias (depois da vigência)', () => {
    check(
      fc.property(fc.integer({ min: Date.parse('2026-08-17T00:00:00Z'), max: Date.parse('2027-12-31T00:00:00Z') }), (ms) => isPeak(new Date(ms), DEEPSEEK_PEAK) === isPeak(new Date(ms + 7 * 86_400_000), DEEPSEEK_PEAK)),
    );
  });

  it('o preço no pico é exatamente o dobro do preço fora dele, no mesmo uso', () => {
    check(
      fc.property(
        fc.integer({ min: 1, max: 900_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: Date.parse('2026-09-01T00:00:00Z'), max: Date.parse('2027-06-30T00:00:00Z') }),
        (input, output, ms) => {
          const usage = { input, output, cacheRead: 0, cacheWrite: 0 };
          const base = costUsd(WITHOUT_PEAK, usage, new Date(ms));
          const real = costUsd(DEEPSEEK, usage, new Date(ms));
          return Math.abs(real - base * (peakOracle(ms) ? 2 : 1)) <= 1e-12;
        },
      ),
    );
  });
});
