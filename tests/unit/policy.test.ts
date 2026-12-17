import { describe, expect, it } from 'vitest';
import { decideOnDemand, localDayKey, type OnDemandPolicy, type OnDemandRequest } from '../../src/core/policy.ts';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const req = (over: Partial<OnDemandRequest> = {}): OnDemandRequest => ({
  taskId: 't1',
  modelId: 'claude-opus-5-5',
  estimateUsd: 0.5,
  spentTodayUsd: 0,
  canAsk: true,
  nowMs: NOW,
  ...over,
});
const auto: OnDemandPolicy = { mode: 'auto', dailyCapUsd: 2 };
const confirm: OnDemandPolicy = { mode: 'confirm', dailyCapUsd: 2 };

describe('never', () => {
  it('sempre bloqueia, mesmo com teto e aprovação', () => {
    const approval = { taskId: 't1', modelId: 'claude-opus-5-5', capUsd: 9, expiresAtMs: NOW + 1000 };
    expect(decideOnDemand({ mode: 'never', dailyCapUsd: 100 }, req({ approval })).action).toBe('deny');
  });
});

describe('auto', () => {
  it('libera abaixo do teto', () => {
    expect(decideOnDemand(auto, req({ spentTodayUsd: 1 })).action).toBe('allow');
  });

  it('libera exatamente no teto e bloqueia acima', () => {
    expect(decideOnDemand(auto, req({ spentTodayUsd: 1.5, estimateUsd: 0.5 })).action).toBe('allow');
    expect(decideOnDemand(auto, req({ spentTodayUsd: 1.5, estimateUsd: 0.51 })).action).toBe('deny');
  });

  it('teto zero bloqueia sempre', () => {
    expect(decideOnDemand({ mode: 'auto', dailyCapUsd: 0 }, req()).action).toBe('deny');
  });

  it.each([undefined, Number.NaN, -1])('gasto desconhecido (%s) é falha segura: bloqueia', (spent) => {
    expect(decideOnDemand(auto, req({ spentTodayUsd: spent })).action).toBe('deny');
  });

  it.each([Number.NaN, -0.1, Number.POSITIVE_INFINITY])('estimativa inválida (%s) bloqueia', (e) => {
    expect(decideOnDemand(auto, req({ estimateUsd: e })).action).toBe('deny');
  });

  it('teto inválido bloqueia', () => {
    expect(decideOnDemand({ mode: 'auto', dailyCapUsd: Number.NaN }, req()).action).toBe('deny');
  });
});

describe('confirm', () => {
  const approval = { taskId: 't1', modelId: 'claude-opus-5-5', capUsd: 1, expiresAtMs: NOW + 60_000 };

  it('sem aprovação pergunta, uma vez, quando dá para perguntar', () => {
    expect(decideOnDemand(confirm, req()).action).toBe('ask');
  });

  it('sem como perguntar age como never', () => {
    expect(decideOnDemand(confirm, req({ canAsk: false })).action).toBe('deny');
  });

  it('aprovação válida libera sem perguntar de novo', () => {
    expect(decideOnDemand(confirm, req({ approval })).action).toBe('allow');
  });

  it('a aprovação não vale para outra tarefa nem outro modelo', () => {
    expect(decideOnDemand(confirm, req({ approval, taskId: 't2' })).action).toBe('ask');
    expect(decideOnDemand(confirm, req({ approval, modelId: 'claude-fable-5-2' })).action).toBe('ask');
  });

  it('a aprovação expira (no instante exato já não vale)', () => {
    expect(decideOnDemand(confirm, req({ approval, nowMs: NOW + 59_999 })).action).toBe('allow');
    expect(decideOnDemand(confirm, req({ approval, nowMs: NOW + 60_000 })).action).toBe('ask');
  });

  it('a aprovação não cobre estimativa maior que o valor aprovado', () => {
    expect(decideOnDemand(confirm, req({ approval, estimateUsd: 1.01 })).action).toBe('ask');
  });

  it('o teto diário também vale em confirm', () => {
    expect(decideOnDemand(confirm, req({ approval, spentTodayUsd: 1.9, estimateUsd: 0.5 })).action).toBe('deny');
  });
});

describe('localDayKey', () => {
  it('usa o fuso local: dia só vira à meia-noite local', () => {
    expect(localDayKey(new Date(2026, 11, 17, 23, 59, 59))).toBe('2026-12-17');
    expect(localDayKey(new Date(2026, 11, 18, 0, 0, 0))).toBe('2026-12-18');
  });
});
