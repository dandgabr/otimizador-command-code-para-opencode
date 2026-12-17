import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { costCredits } from '../../src/core/pricing.ts';
import { pickVariant, qualityFloor, selectModel, type Candidate, type SelectInput } from '../../src/core/selector.ts';
import type { ModelInfo, Profile, Tier } from '../../src/core/types.ts';
import { NEUTRAL_PRESSURE } from '../../src/core/windows.ts';
import { band, check, DEEPSEEK, SONNET, utc } from './helpers.ts';

const AT = utc('2026-12-19T12:00:00Z'); // sábado: sem pico
const USAGE = { input: 20_000, output: 2_000, cacheRead: 0, cacheWrite: 0 };
const HAIKU: ModelInfo = { ...SONNET, id: 'claude-haiku-5-5', priceBands: [band(0, { inputPerM: 0.1, outputPerM: 0.5, cacheReadPerM: 0.01 })], creditFactor: 5, variants: [] };
const OPUS: ModelInfo = { ...SONNET, id: 'claude-opus-5-5', priceBands: [band(0, { inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2 })], creditFactor: 5, includedInPlan: false };

const POOL: Candidate[] = [
  { model: DEEPSEEK, quality: 0.5 },
  { model: HAIKU, quality: 0.4 },
  { model: SONNET, quality: 0.8 },
  { model: OPUS, quality: 0.95 },
];

const input = (over: Partial<SelectInput> = {}): SelectInput => ({
  tier: 2,
  profile: 'equilibrio',
  candidates: POOL,
  usage: USAGE,
  at: AT,
  pressure: NEUTRAL_PRESSURE,
  allowOnDemand: false,
  excludeIds: new Set(),
  contextTokens: 50_000,
  ...over,
});

describe('selectModel: casos do plano', () => {
  it('faixa 1 escolhe o mais barato em créditos (DeepSeek)', () => {
    expect(selectModel(input({ tier: 1 }))?.modelId).toBe('deepseek/deepseek-v4.1-flash');
  });

  it('faixa 3 exige qualidade e escolhe o Sonnet entre os do plano', () => {
    expect(selectModel(input({ tier: 3 }))?.modelId).toBe('claude-sonnet-5-5');
  });

  it('com never (allowOnDemand=false) o Opus nunca é escolhido, nem na faixa 4', () => {
    const s = selectModel(input({ tier: 4, profile: 'qualidade' }));
    expect(s?.modelId).not.toBe('claude-opus-5-5');
    expect(s?.floorUnreachable).toBe(true);
    expect(s?.modelId).toBe('claude-sonnet-5-5');
  });

  it('com on-demand liberado, a faixa 4 pode usar o Opus', () => {
    expect(selectModel(input({ tier: 4, allowOnDemand: true }))?.modelId).toBe('claude-opus-5-5');
  });

  it('a janela esgotada escolhe o mais barato e avisa', () => {
    const s = selectModel(input({ tier: 4, pressure: { multiplier: 3, excluded: true } }));
    expect(s?.modelId).toBe('deepseek/deepseek-v4.1-flash');
    expect(s?.windowExhausted).toBe(true);
  });

  it('a pressão alta reduz o piso e a folga o aumenta', () => {
    expect(qualityFloor(3, 'equilibrio', 3)).toBeLessThan(qualityFloor(3, 'equilibrio', 1));
    expect(qualityFloor(3, 'equilibrio', 0.5)).toBeGreaterThan(qualityFloor(3, 'equilibrio', 1));
  });
});

describe('selectModel: filtros', () => {
  it('exclui modelos sem ferramentas, sem contexto suficiente e os da lista de exclusão', () => {
    const noTools = { ...DEEPSEEK, toolCall: false };
    const tiny = { ...SONNET, contextLimit: 10_000 };
    const r = selectModel(input({ tier: 1, candidates: [{ model: noTools, quality: 1 }, { model: tiny, quality: 1 }, { model: HAIKU, quality: 0.4 }] }));
    expect(r?.modelId).toBe('claude-haiku-5-5');
    expect(selectModel(input({ tier: 1, excludeIds: new Set(['deepseek/deepseek-v4.1-flash']) }))?.modelId).toBe('claude-haiku-5-5');
  });

  it('contexto igual ao limite do modelo é aceito', () => {
    const exact = { ...SONNET, contextLimit: 50_000 };
    expect(selectModel(input({ tier: 3, candidates: [{ model: exact, quality: 0.9 }] }))?.modelId).toBe('claude-sonnet-5-5');
  });

  it('sem elegíveis usa o modelo seguro; sem modelo seguro devolve undefined', () => {
    const all = new Set(POOL.map((c) => c.model.id));
    const fb = selectModel(input({ excludeIds: all, safeFallbackId: 'claude-haiku-5-5' }));
    expect(fb?.modelId).toBe('claude-haiku-5-5');
    expect(fb?.usedFallback).toBe(true);
    expect(selectModel(input({ excludeIds: all }))).toBeUndefined();
    expect(selectModel(input({ candidates: [] }))).toBeUndefined();
  });

  it('empate de créditos é resolvido de forma determinística (maior qualidade, depois id)', () => {
    const a: ModelInfo = { ...HAIKU, id: 'b-model' };
    const b: ModelInfo = { ...HAIKU, id: 'a-model' };
    const r1 = selectModel(input({ tier: 1, candidates: [{ model: a, quality: 0.5 }, { model: b, quality: 0.5 }] }));
    const r2 = selectModel(input({ tier: 1, candidates: [{ model: b, quality: 0.5 }, { model: a, quality: 0.5 }] }));
    expect(r1?.modelId).toBe('a-model');
    expect(r2?.modelId).toBe('a-model');
  });

  it('a sobretaxa de troca favorece manter o modelo atual', () => {
    const cands: Candidate[] = [{ model: HAIKU, quality: 0.5 }, { model: { ...HAIKU, id: 'other', priceBands: [band(0, { inputPerM: 0.09, outputPerM: 0.45, cacheReadPerM: 0.01 })] }, quality: 0.5 }];
    expect(selectModel(input({ tier: 2, candidates: cands }))?.modelId).toBe('other');
    expect(selectModel(input({ tier: 2, candidates: cands, currentModelId: 'claude-haiku-5-5', switchPenalty: 0.5 }))?.modelId).toBe('claude-haiku-5-5');
  });
});

describe('pickVariant', () => {
  const v = ['low', 'medium', 'high', 'xhigh', 'max'];
  it('sobe com a faixa', () => {
    expect(pickVariant(v, 1, 'equilibrio')).toBe('low');
    expect(pickVariant(v, 4, 'equilibrio')).toBe('max');
  });

  it('economia desce um degrau e qualidade sobe um, sem sair da lista', () => {
    expect(pickVariant(v, 3, 'equilibrio')).toBe('high');
    expect(pickVariant(v, 3, 'economia')).toBe('medium');
    expect(pickVariant(v, 3, 'qualidade')).toBe('xhigh');
    expect(pickVariant(v, 1, 'economia')).toBe('low');
    expect(pickVariant(v, 4, 'qualidade')).toBe('max');
  });

  it('modelo sem variantes devolve undefined', () => {
    expect(pickVariant([], 4, 'qualidade')).toBeUndefined();
  });
});

describe('selectModel: propriedades e oráculo de força bruta', () => {
  const modelArb = fc.record({
    id: fc.stringMatching(/^m[a-z0-9]{1,6}$/),
    inputPerM: fc.double({ min: 0.01, max: 10, noNaN: true }),
    outputPerM: fc.double({ min: 0.01, max: 40, noNaN: true }),
    factor: fc.double({ min: 0.5, max: 20, noNaN: true }),
    plan: fc.boolean(),
    quality: fc.double({ min: 0, max: 1, noNaN: true }),
  });
  const poolArb = fc.uniqueArray(modelArb, { selector: (m) => m.id, minLength: 1, maxLength: 8 }).map((ms): Candidate[] =>
    ms.map((m) => ({
      model: { ...SONNET, id: m.id, priceBands: [band(0, { inputPerM: m.inputPerM, outputPerM: m.outputPerM, cacheReadPerM: 0.01 })], creditFactor: m.factor, includedInPlan: m.plan, variants: [] },
      quality: m.quality,
    })),
  );
  const tierArb = fc.constantFrom<Tier>(1, 2, 3, 4);
  const profileArb = fc.constantFrom<Profile>('economia', 'equilibrio', 'qualidade');

  it('é igual a um oráculo de força bruta (mínimo de créditos com qualidade ≥ piso)', () => {
    check(
      fc.property(poolArb, tierArb, profileArb, fc.boolean(), (pool, tier, profile, allow) => {
        const sel = selectModel(input({ candidates: pool, tier, profile, allowOnDemand: allow }));
        const eligible = pool.filter((c) => c.model.includedInPlan || allow);
        if (eligible.length === 0) return sel === undefined;
        const floor = qualityFloor(tier, profile, 1);
        const ok = eligible.filter((c) => c.quality >= floor);
        if (ok.length === 0) {
          const maxQ = Math.max(...eligible.map((c) => c.quality));
          return sel !== undefined && sel.floorUnreachable && Math.abs(sel.quality - maxQ) < 1e-12;
        }
        const minCredits = Math.min(...ok.map((c) => costCredits(c.model, USAGE, AT)));
        return sel !== undefined && Math.abs(sel.credits - minCredits) < 1e-9 && sel.quality >= floor;
      }),
    );
  });

  it('com on-demand desligado nunca escolhe modelo fora do plano', () => {
    check(
      fc.property(poolArb, tierArb, profileArb, (pool, tier, profile) => {
        const sel = selectModel(input({ candidates: pool, tier, profile, allowOnDemand: false }));
        if (sel === undefined) return true;
        return pool.find((c) => c.model.id === sel.modelId)?.model.includedInPlan === true;
      }),
    );
  });

  it('subir a faixa nunca baixa a qualidade escolhida (mesmo perfil e pressão)', () => {
    check(
      fc.property(poolArb, profileArb, (pool, profile) => {
        let prev = -1;
        for (const tier of [1, 2, 3, 4] as const) {
          const q = selectModel(input({ candidates: pool, tier, profile, allowOnDemand: true }))?.quality ?? prev;
          if (q + 1e-12 < prev) return false;
          prev = q;
        }
        return true;
      }),
    );
  });

  it('os perfis são ordenados em qualidade: qualidade ≥ equilíbrio ≥ economia', () => {
    check(
      fc.property(poolArb, tierArb, (pool, tier) => {
        const q = (p: Profile): number => selectModel(input({ candidates: pool, tier, profile: p, allowOnDemand: true }))?.quality ?? 0;
        return q('qualidade') + 1e-12 >= q('equilibrio') && q('equilibrio') + 1e-12 >= q('economia');
      }),
    );
  });
});
