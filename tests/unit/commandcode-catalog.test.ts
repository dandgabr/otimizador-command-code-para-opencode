import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { creditFactorFor, DEFAULT_CREDIT_FACTOR, mergeAllowances } from '../../src/adapters/commandcode/allowance.ts';
import { parseCatalog, type CatalogContext } from '../../src/adapters/commandcode/catalog.ts';
import { peakFor } from '../../src/adapters/commandcode/peak.ts';
import { isIncluded, planRank } from '../../src/adapters/commandcode/plan.ts';
import { costUsd } from '../../src/core/pricing.ts';
import type { ModelInfo } from '../../src/core/types.ts';
import { utc } from './helpers.ts';

const fixture: unknown = JSON.parse(readFileSync(new URL('../fixtures/catalog.json', import.meta.url), 'utf8'));
const goat: CatalogContext = { userPlan: 'individual-goat' };
const get = (id: string, ctx = goat): ModelInfo | undefined => parseCatalog(fixture, ctx).models.find((m) => m.id === id);
const need = (id: string): ModelInfo => {
  const m = get(id);
  if (m === undefined) throw new Error(`modelo ausente no fixture: ${id}`);
  return m;
};

describe('parseCatalog (catálogo real anonimizado)', () => {
  it('lê os modelos e não rejeita nenhum', () => {
    const r = parseCatalog(fixture, goat);
    expect(r.models.length).toBeGreaterThanOrEqual(15);
    expect(r.rejected).toBe(0);
    expect(r.refreshAfterSeconds).toBe(900);
  });

  it('no GOAT: Sonnet, Haiku, DeepSeek, Muse, GLM e Kimi estão no plano; Opus, Fable, Terra e Sol não', () => {
    for (const id of ['claude-sonnet-5-5', 'claude-haiku-5-5', 'deepseek/deepseek-v4.1-flash', 'meta/muse-ember-1.1', 'zai-org/GLM-5.3', 'moonshotai/Kimi-K3.1-Pro']) {
      expect(get(id)?.includedInPlan, id).toBe(true);
    }
    for (const id of ['claude-opus-5-5', 'claude-fable-5-2', 'gpt-6.1-terra', 'gpt-6.1-sol']) {
      expect(get(id)?.includedInPlan, id).toBe(false);
    }
  });

  it('includedInPlan depende só de userPlan e minimumPlan; plano desconhecido não inclui nada', () => {
    expect(get('claude-opus-5-5', { userPlan: 'individual-goat' })?.includedInPlan).toBe(false);
    expect(get('claude-opus-5-5', { userPlan: 'individual-ultra' })?.includedInPlan).toBe(true);
    expect(get('claude-haiku-5-5', { userPlan: undefined })?.includedInPlan).toBe(false);
  });

  it('faixas de contexto do Haiku: 0,10/0,50 até 100k e acima disso 0,50/2,50', () => {
    const haiku = need('claude-haiku-5-5');
    expect(haiku.priceBands).toHaveLength(2);
    const at = utc('2026-12-19T12:00:00Z');
    const small = costUsd(haiku, { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0 }, at);
    const big = costUsd(haiku, { input: 100_001, output: 0, cacheRead: 0, cacheWrite: 0 }, at);
    expect(small).toBeCloseTo(0.01, 10); // 100k × 0,10 / 1M
    expect(big).toBeCloseTo(0.0500005, 6); // acima de 100k: 0,50
  });

  it('DeepSeek V4.1 Flash: preço do catálogo e pico (dobra em dia útil de pico)', () => {
    const ds = need('deepseek/deepseek-v4.1-flash');
    const u = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
    expect(costUsd(ds, u, utc('2026-12-19T12:00:00Z'))).toBeCloseTo(0.15, 10);
    expect(costUsd(ds, u, utc('2026-12-14T02:00:00Z'))).toBeCloseTo(0.3, 10);
  });

  it('variantes: "off" é descartado e a ordem é mantida', () => {
    expect(get('deepseek/deepseek-v4.1-flash')?.variants).toEqual(['low', 'high', 'max']);
    expect(get('claude-sonnet-5-5')?.variants).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('entradas inválidas são contadas e as ocultas ignoradas, sem derrubar o resto', () => {
    const bad = { data: [{ id: 'x' }, { id: 'y', minimumPlan: 'individual-go', context_length: 10, hidden: true, pricing: { inputCost: 1, outputCost: 1 } }, ...(fixture as { data: unknown[] }).data.slice(0, 2)] };
    const r = parseCatalog(bad, goat);
    expect(r.rejected).toBe(1);
    expect(r.models.find((m) => m.id === 'y')).toBeUndefined();
    expect(r.models).toHaveLength(2);
  });

  it('sem o campo data lança erro de validação', () => {
    expect(() => parseCatalog({}, goat)).toThrow();
    expect(() => parseCatalog(null, goat)).toThrow();
  });
});

describe('modo cibersegurança no catálogo', () => {
  it('marca os modelos com controles de segurança e deixa livres os demais', () => {
    expect(get('claude-sonnet-5-5')?.securityRestricted).toBe(true);
    expect(get('claude-haiku-5-5')?.securityRestricted).toBe(true);
    expect(get('deepseek/deepseek-v4.1-flash')?.securityRestricted).toBe(false);
  });
});

describe('plano', () => {
  it('ordem dos planos e tolerância a sufixos', () => {
    expect(planRank('individual-go')).toBeLessThan(planRank('individual-goat'));
    expect(planRank('individual-goat')).toBeLessThan(planRank('individual-pro'));
    expect(planRank('individual-pro')).toBeLessThan(planRank('individual-provider'));
    expect(planRank('individual-provider')).toBeLessThan(planRank('individual-max'));
    expect(planRank('individual_goat')).toBe(planRank('individual-goat'));
    expect(planRank('individual-goat-2027')).toBe(planRank('individual-goat'));
    expect(planRank('algo-novo')).toBe(Number.POSITIVE_INFINITY);
  });

  it('modelo de plano desconhecido nunca é considerado incluído', () => {
    expect(isIncluded('plano-novo', 'individual-max')).toBe(false);
  });
});

describe('cota por modelo e pico', () => {
  it('Sonnet consome 10× os créditos do DeepSeek Flash por US$', () => {
    expect(creditFactorFor('claude-sonnet-5-5').factor / creditFactorFor('deepseek/deepseek-v4.1-flash').factor).toBeCloseTo(10, 10);
  });

  it.each([0, -3, Number.NaN, Number.POSITIVE_INFINITY, 1e-323])('cota inválida %s cai no padrão', (v) => {
    expect(creditFactorFor('x', { x: v })).toEqual({ factor: DEFAULT_CREDIT_FACTOR, known: false });
  });

  it('modelo desconhecido usa o padrão e marca known=false', () => {
    expect(creditFactorFor('nao/existe')).toEqual({ factor: DEFAULT_CREDIT_FACTOR, known: false });
    expect(creditFactorFor('toString')).toEqual({ factor: DEFAULT_CREDIT_FACTOR, known: false });
  });

  it('mergeAllowances aplica sobrescritas válidas e ignora inválidas ou vazias', () => {
    const merged = mergeAllowances({
      'modelo/novo': 25,
      'claude-sonnet-5-5': 50,
      'invalido/zero': 0,
      'invalido/neg': -5,
      'invalido/inf': Number.POSITIVE_INFINITY,
      '': 10,
    });
    expect(Object.getPrototypeOf(merged)).toBeNull();
    expect(creditFactorFor('modelo/novo', merged)).toEqual({ factor: 4, known: true });
    expect(creditFactorFor('claude-sonnet-5-5', merged)).toEqual({ factor: 2, known: true });
    expect(creditFactorFor('invalido/zero', merged)).toEqual({ factor: DEFAULT_CREDIT_FACTOR, known: false });
    expect(creditFactorFor('toString', merged)).toEqual({ factor: DEFAULT_CREDIT_FACTOR, known: false });
    expect(mergeAllowances(undefined)['claude-sonnet-5-5']).toBe(10);

    const withOverride = get('claude-sonnet-5-5', { userPlan: 'individual-goat', allowances: merged });
    expect(withOverride?.creditFactor).toBe(2);
  });

  it('só os DeepSeek listados têm pico; Fast do V4 e Ultrafast não', () => {
    expect(peakFor('deepseek/deepseek-v4.1-flash')).toBeDefined();
    expect(peakFor('deepseek/deepseek-v4-pro')).toBeDefined();
    expect(peakFor('deepseek/deepseek-v4-flash-fast')).toBeUndefined();
    expect(peakFor('deepseek/deepseek-v4.1-flash-ultrafast')).toBeUndefined();
    expect(peakFor('claude-sonnet-5-5')).toBeUndefined();
  });
});
