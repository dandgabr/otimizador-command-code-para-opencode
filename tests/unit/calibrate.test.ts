import { describe, expect, it } from 'vitest';
import { auditCatalogAllowances, probeBillingSemantics } from '../../src/adapters/commandcode/calibrate.ts';

describe('probeBillingSemantics', () => {
  it('detecta monthlyCredits como remaining quando diminui após uso', () => {
    const r = probeBillingSemantics({ monthlyCredits: 100 }, { monthlyCredits: 90 }, 'claude-sonnet-5-5', 1);
    expect(r).toEqual({
      modelId: 'claude-sonnet-5-5',
      monthlyCreditsSemantics: 'remaining',
      deltaCredits: -10,
      impliedAllowanceUsd: 10,
    });
  });

  it('detecta monthlyCredits como used quando aumenta após uso', () => {
    const r = probeBillingSemantics({ monthlyCredits: 20 }, { monthlyCredits: 25 }, 'claude-haiku-5-5', 1);
    expect(r).toEqual({
      modelId: 'claude-haiku-5-5',
      monthlyCreditsSemantics: 'used',
      deltaCredits: 5,
      impliedAllowanceUsd: 20,
    });
  });

  it.each([
    ['sem variação', { monthlyCredits: 50 }, { monthlyCredits: 50 }, 1],
    ['variação desprezível', { monthlyCredits: 50 }, { monthlyCredits: 50 + 1e-12 }, 1],
    ['custo zero', { monthlyCredits: 50 }, { monthlyCredits: 40 }, 0],
    ['custo negativo', { monthlyCredits: 50 }, { monthlyCredits: 40 }, -1],
    ['antes NaN', { monthlyCredits: Number.NaN }, { monthlyCredits: 40 }, 1],
    ['depois Infinity', { monthlyCredits: 50 }, { monthlyCredits: Number.POSITIVE_INFINITY }, 1],
    ['overflow no delta', { monthlyCredits: -1e308 }, { monthlyCredits: 1e308 }, 1],
  ])('retorna unknown em caso inconclusivo: %s', (_n, before, after, usd) => {
    expect(probeBillingSemantics(before, after, 'm1', usd)).toEqual({
      modelId: 'm1',
      monthlyCreditsSemantics: 'unknown',
      deltaCredits: 0,
      impliedAllowanceUsd: undefined,
    });
  });

  it('omite impliedAllowanceUsd quando o cálculo estoura para Infinity', () => {
    const r = probeBillingSemantics({ monthlyCredits: 0 }, { monthlyCredits: 1e-8 }, 'm1', 1e308);
    expect(r.monthlyCreditsSemantics).toBe('used');
    expect(r.impliedAllowanceUsd).toBeUndefined();
  });
});

describe('auditCatalogAllowances', () => {
  it('lista em ordem alfabética e sem duplicatas apenas modelos no plano sem fator conhecido', () => {
    const models = [
      { id: 'claude-sonnet-5-5', includedInPlan: true },
      { id: 'zeta/novo', includedInPlan: true },
      { id: 'alpha/novo', includedInPlan: true },
      { id: 'alpha/novo', includedInPlan: true },
      { id: 'fora/plano', includedInPlan: false },
    ];
    expect(auditCatalogAllowances(models)).toEqual(['alpha/novo', 'zeta/novo']);
    expect(auditCatalogAllowances(models, { 'claude-sonnet-5-5': 10, 'alpha/novo': 20, 'zeta/novo': 50 })).toEqual([]);
  });
});
