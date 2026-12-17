import { describe, expect, it } from 'vitest';
import { parseProviderError, planFromMessageName, toEpochMs } from '../../src/adapters/commandcode/errors.ts';

const MSG = 'MODEL_NOT_IN_PLAN: Claude Opus 5.5 available in Provider and above plans or extra on demand usage';

describe('MODEL_NOT_IN_PLAN', () => {
  it('formato Anthropic observado no spike', () => {
    const body = JSON.stringify({ type: 'error', error: { type: 'permission_error', message: MSG } });
    expect(parseProviderError(403, body)).toEqual({ kind: 'model_not_in_plan', minimumPlan: 'individual-provider', message: MSG });
  });

  it('formato OpenAI', () => {
    const body = JSON.stringify({ error: { message: 'MODEL_NOT_IN_PLAN: GPT-6.1 Terra available in Pro and above plans or extra on demand usage', type: 'permission_error', code: 'FORBIDDEN' } });
    expect(parseProviderError(403, body)).toMatchObject({ kind: 'model_not_in_plan', minimumPlan: 'individual-pro' });
  });

  it('texto puro, sem JSON', () => {
    expect(parseProviderError(403, MSG)).toMatchObject({ kind: 'model_not_in_plan', minimumPlan: 'individual-provider' });
  });

  it('sem "and above": reconhece o modelo bloqueado, sem inferir o plano', () => {
    const r = parseProviderError(403, 'MODEL_NOT_IN_PLAN: indisponível para seu plano');
    expect(r?.kind).toBe('model_not_in_plan');
    expect(r).not.toHaveProperty('minimumPlan');
  });

  it('plano desconhecido não quebra', () => {
    const r = parseProviderError(403, 'MODEL_NOT_IN_PLAN: X available in Zeta and above plans');
    expect(r).toMatchObject({ kind: 'model_not_in_plan' });
    expect(r).not.toHaveProperty('minimumPlan');
  });

  it.each([
    ['Go', 'individual-go'],
    ['GOAT', 'individual-goat'],
    ['Max 10×', 'individual-max'],
    ['Max 20x', 'individual-max'],
    ['Ultra', 'individual-ultra'],
    ['Team Pro', 'teams-pro'],
  ])('normaliza o plano %s', (name, id) => {
    expect(planFromMessageName(name)).toBe(id);
  });
});

describe('RATE_LIMITED', () => {
  const body = (reset: unknown, window = 'fiveHour') => JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'usage limit for your plan', rateLimit: { window, reset } } });

  it('reset em segundos, milissegundos e ISO', () => {
    expect(parseProviderError(429, body(1_797_516_962))).toMatchObject({ kind: 'rate_limited', window: 'fiveHour', resetAtMs: 1_797_516_962_000 });
    expect(parseProviderError(429, body(1_797_516_962_473))).toMatchObject({ resetAtMs: 1_797_516_962_473 });
    expect(parseProviderError(429, body('2026-12-18T10:00:00Z'))).toMatchObject({ resetAtMs: Date.parse('2026-12-18T10:00:00Z') });
  });

  it('reset ausente ou inválido não define resetAtMs', () => {
    expect(parseProviderError(429, body(undefined))).not.toHaveProperty('resetAtMs');
    expect(parseProviderError(429, body('amanhã'))).not.toHaveProperty('resetAtMs');
  });

  it('janela semanal e diária; janela desconhecida é ignorada', () => {
    expect(parseProviderError(429, body(1, 'weekly'))).toMatchObject({ window: 'weekly' });
    expect(parseProviderError(429, body(1, 'daily'))).toMatchObject({ window: 'daily' });
    expect(parseProviderError(429, body(1, 'mensal'))).not.toHaveProperty('window');
  });

  it('429 sem corpo estruturado, com "resets at" na mensagem', () => {
    const r = parseProviderError(429, 'You hit the usage limit for your plan, resets at 2026-12-18T10:00:00Z');
    expect(r).toMatchObject({ kind: 'rate_limited', resetAtMs: Date.parse('2026-12-18T10:00:00Z') });
  });

  it('o status 429 basta', () => {
    expect(parseProviderError(429, '')?.kind).toBe('rate_limited');
  });
});

describe('créditos e limites', () => {
  it('insufficient credits (400) e RENEWAL_PENDING', () => {
    expect(parseProviderError(400, JSON.stringify({ error: { message: 'Insufficient credits to continue' } }))?.kind).toBe('insufficient_credits');
    expect(parseProviderError(400, JSON.stringify({ error: { code: 'RENEWAL_PENDING', message: 'x' } }))?.kind).toBe('insufficient_credits');
  });

  it('USAGE_EXCEEDED e PREMIUM_CREDITS_EXHAUSTED', () => {
    expect(parseProviderError(403, JSON.stringify({ error: { code: 'USAGE_EXCEEDED', message: 'cap' } }))?.kind).toBe('usage_exceeded');
    expect(parseProviderError(402, 'PREMIUM_CREDITS_EXHAUSTED: acabou')?.kind).toBe('premium_credits_exhausted');
  });
});

describe('robustez', () => {
  it.each(['', 'null', '[]', '"x"', '{', '{"error":null}', '{"error":{"message":42}}'])('corpo %j não lança e não casa', (b) => {
    expect(() => parseProviderError(500, b)).not.toThrow();
    expect(parseProviderError(500, b)).toBeUndefined();
  });

  it('erros comuns de servidor não são tratados como plano ou limite', () => {
    expect(parseProviderError(502, JSON.stringify({ error: { message: 'model_temporarily_unavailable' } }))).toBeUndefined();
  });
});

describe('toEpochMs', () => {
  it.each([
    [1_000, 1_000_000],
    [1_797_516_962, 1_797_516_962_000],
    [1_797_516_962_473, 1_797_516_962_473],
    ['1797516962', 1_797_516_962_000],
  ])('%s => %i', (v, ms) => expect(toEpochMs(v)).toBe(ms));

  it.each([0, -5, Number.NaN, '', 'x', null, undefined, {}])('%s é inválido', (v) => expect(toEpochMs(v)).toBeUndefined());
});
