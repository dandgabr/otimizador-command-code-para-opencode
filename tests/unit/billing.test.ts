import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { fetchAccount, parseAccount } from '../../src/adapters/commandcode/billing.ts';

const read = (n: string): unknown => JSON.parse(readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8')) as unknown;
const credits = read('billing-credits.json');
const sub = read('billing-subscription.json');
const NOW = 1_797_500_000_000;

describe('parseAccount', () => {
  it('lê plano, créditos e janelas do formato real', () => {
    const a = parseAccount(credits, sub, NOW);
    expect(a.planId).toBe('individual-goat');
    expect(a.purchasedCredits).toBe(0);
    expect(a.fiveHour).toEqual({ used: 0.24, cap: 14, resetAtMs: 1_797_516_962_473, exceeded: false });
    expect(a.weekly?.cap).toBe(35);
    expect(a.fetchedAtMs).toBe(NOW);
  });

  it.each(['canceled', 'incomplete', 'unpaid'])('assinatura %s não conta como plano ativo', (status) => {
    const s = { success: true, data: { planId: 'individual-goat', status } };
    expect(parseAccount(credits, s, NOW).planId).toBeUndefined();
  });

  it.each(['active', 'trialing', 'past_due'])('assinatura %s conta', (status) => {
    expect(parseAccount(credits, { data: { planId: 'individual-pro', status } }, NOW).planId).toBe('individual-pro');
  });

  it('assinatura ausente ou inválida deixa o plano indefinido, sem lançar', () => {
    expect(parseAccount(credits, undefined, NOW).planId).toBeUndefined();
    expect(parseAccount(credits, { data: null }, NOW).planId).toBeUndefined();
    expect(parseAccount(credits, 'lixo', NOW).planId).toBeUndefined();
  });

  it('sem janelas (plano sem limite) devolve undefined nas duas', () => {
    const a = parseAccount({ credits: { monthlyCredits: 1 } }, sub, NOW);
    expect(a.fiveHour).toBeUndefined();
    expect(a.weekly).toBeUndefined();
  });

  it('tolera campos novos e exige o formato mínimo', () => {
    expect(() => parseAccount({ ...(credits as object), novo: 1 }, sub, NOW)).not.toThrow();
    expect(() => parseAccount({}, sub, NOW)).toThrow();
    expect(() => parseAccount({ credits: { monthlyCredits: 'x' } }, sub, NOW)).toThrow();
  });
});

describe('fetchAccount', () => {
  const route = (map: Record<string, { status: number; body: unknown }>): typeof fetch =>
    vi.fn((url: string) => {
      const hit = Object.entries(map).find(([k]) => url.includes(k));
      const r = hit?.[1] ?? { status: 404, body: {} };
      return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status }));
    }) as typeof fetch;

  it('lê as duas rotas, sem enviar orgId e usando Bearer só no host da Command Code', async () => {
    const f = route({ '/billing/credits': { status: 200, body: credits }, '/billing/subscriptions': { status: 200, body: sub } });
    const a = await fetchAccount('sk-CANARY-zzzzzz', NOW, f);
    expect(a.planId).toBe('individual-goat');
    const calls = (f as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls;
    expect(calls).toHaveLength(2);
    for (const [url] of calls) {
      expect(url).toMatch(/^https:\/\/api\.commandcode\.ai\/v1\/billing\//);
      expect(url).not.toContain('orgId');
    }
  });

  it('401 em credits lança erro sem vazar a chave', async () => {
    const f = route({ '/billing/credits': { status: 401, body: { error: 'x' } }, '/billing/subscriptions': { status: 401, body: {} } });
    const err = await fetchAccount('sk-CANARY-zzzzzz', NOW, f).catch((e: unknown) => e);
    expect((err as Error).message).toContain('401');
    expect((err as Error).message).not.toContain('CANARY');
  });

  it('assinatura indisponível não derruba a leitura (plano fica indefinido)', async () => {
    const f = route({ '/billing/credits': { status: 200, body: credits }, '/billing/subscriptions': { status: 500, body: {} } });
    const a = await fetchAccount('sk-CANARY-zzzzzz', NOW, f);
    expect(a.planId).toBeUndefined();
    expect(a.weekly?.cap).toBe(35);
  });

  it('corpo que não é JSON vira erro de formato', async () => {
    const f = vi.fn(() => Promise.resolve(new Response('<html>', { status: 200 }))) as unknown as typeof fetch;
    await expect(fetchAccount('sk-CANARY-zzzzzz', NOW, f)).rejects.toThrow();
  });
});
