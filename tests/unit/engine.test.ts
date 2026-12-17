import { describe, expect, it, vi } from 'vitest';
import type { AccountState } from '../../src/adapters/commandcode/billing.ts';
import { DEFAULT_CONFIG } from '../../src/adapters/config.ts';
import type { ModelInfo } from '../../src/core/types.ts';
import { DEEPSEEK, SONNET, utc } from './helpers.ts';
import { HAIKU, make, MON_PEAK, OPUS, route, SAT } from './engine-harness.ts';

describe('Engine.resolve: respeita modelos fixados', () => {
  it('modelo que não é roteamento fica intacto', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 's1', text: 'refatore tudo', isSubagent: false });
    expect(await h.engine.resolve({ sessionID: 's1', kind: 'primary', model: { id: 'claude-haiku-5-5', providerID: 'commandcode' } })).toBeUndefined();
  });

  it('outro provider nunca é tocado, nem em título', async () => {
    const h = make();
    expect(await h.engine.resolve({ sessionID: 's1', kind: 'title', model: { id: 'gpt-6-luna', providerID: 'openai' } })).toBeUndefined();
  });
});

describe('Engine.resolve: título e compactação vão para o mais barato', () => {
  it.each(['title', 'compaction', 'generate'])('%s com modelo caro fixado', async (kind) => {
    const h = make();
    const r = await h.engine.resolve({ sessionID: 's1', kind, model: { id: 'claude-sonnet-5-5', providerID: 'commandcode' } });
    expect(r?.id).toBe('deepseek/deepseek-v4.1-flash');
  });

  it('no pico do DeepSeek, o mais barato passa a ser outro', async () => {
    const MID: ModelInfo = { ...HAIKU, id: 'claude-haiku-5-5', creditFactor: 1, priceBands: [{ overContextTokens: 0, inputPerM: 0.2, outputPerM: 0.5, cacheReadPerM: 0.02, cacheWritePerM: 0.2 }] };
    const h = make({ models: () => [DEEPSEEK, MID, SONNET, OPUS] });
    expect((await h.engine.resolve({ sessionID: 's1', kind: 'title', model: { id: 'claude-sonnet-5-5', providerID: 'commandcode' } }))?.id).toBe('deepseek/deepseek-v4.1-flash');
    h.setNow(MON_PEAK);
    const r = await h.engine.resolve({ sessionID: 's1', kind: 'title', model: { id: 'claude-sonnet-5-5', providerID: 'commandcode' } });
    expect(r?.id).toBe('claude-haiku-5-5');
  });

  it('já no mais barato: não troca', async () => {
    const h = make();
    expect(await h.engine.resolve({ sessionID: 's1', kind: 'title', model: { id: 'deepseek/deepseek-v4.1-flash', providerID: 'commandcode' } })).toBeUndefined();
  });

  it('nunca escolhe modelo fora do plano nem ausente de knownModelIds', async () => {
    const h = make({ knownModelIds: () => new Set(['claude-sonnet-5-5']) });
    const r = await h.engine.resolve({ sessionID: 's1', kind: 'title', model: { id: 'claude-opus-5-5', providerID: 'commandcode' } });
    expect(r?.id).toBe('claude-sonnet-5-5');
  });
});

describe('Engine.resolve: modelo roteamento', () => {
  it('tarefa mecânica vai para um modelo barato; tarefa crítica para um forte do plano', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'a', text: 'renomeie a variável foo para bar', isSubagent: false });
    const cheap = await h.engine.resolve(route('a'));
    h.engine.onPrompt({ sessionID: 'b', text: 'projete a arquitetura de segurança da autenticação, é uma decisão crítica e irreversível', isSubagent: false });
    const strong = await h.engine.resolve(route('b'));
    expect(['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5']).toContain(cheap?.id);
    expect(strong?.id).toBe('claude-sonnet-5-5');
  });

  it('with never, nunca devolve modelo on-demand, mesmo quando o piso é inalcançável', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'b', text: 'projete a arquitetura de segurança, decisão crítica e irreversível', isSubagent: false });
    h.engine.command('b', 'tier 4');
    const r = await h.engine.resolve(route('b'));
    expect(r?.id).not.toBe('claude-opus-5-5');
    expect(h.decisions.every((d) => d.modelId !== 'claude-opus-5-5')).toBe(true);
  });

  it('auto com teto libera o on-demand só dentro do teto', async () => {
    const h = make({}, { onDemand: 'auto', dailyOnDemandCapUsd: 5 });
    h.engine.onPrompt({ sessionID: 'b', text: 'projete a arquitetura de segurança, decisão crítica', isSubagent: false });
    h.engine.command('b', 'tier 4');
    const r = await h.engine.resolve(route('b'));
    expect(['claude-opus-5-5', 'claude-sonnet-5-5']).toContain(r?.id);
  });

  it('auto com gasto desconhecido age como teto atingido (fail-safe)', async () => {
    const h = make({ spentTodayUsd: () => undefined }, { onDemand: 'auto', dailyOnDemandCapUsd: 5 });
    h.engine.onPrompt({ sessionID: 'b', text: 'projete a arquitetura de segurança, decisão crítica', isSubagent: false });
    h.engine.command('b', 'tier 4');
    expect((await h.engine.resolve(route('b')))?.id).toBe('claude-sonnet-5-5');
  });

  it('sem prompt registrado ou desligado: usa o modelo seguro', async () => {
    const h = make();
    expect((await h.engine.resolve(route('nova')))?.id).toBe('claude-haiku-5-5');
    h.engine.onPrompt({ sessionID: 'x', text: 'olá', isSubagent: false });
    h.engine.command('x', 'off');
    expect((await h.engine.resolve(route('x')))?.id).toBe('claude-haiku-5-5');
    h.engine.command('x', 'on');
    expect(h.engine.disabled).toBe(false);
  });

  it('a variante do modelo virtual escolhe o perfil', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'a', text: 'escreva testes para o módulo de pagamento', isSubagent: false });
    await h.engine.resolve(route('a', 'qualidade'));
    expect(h.decisions.at(-1)?.profile).toBe('qualidade');
    h.engine.onPrompt({ sessionID: 'c', text: 'escreva testes para o módulo de pagamento', isSubagent: false });
    await h.engine.resolve(route('c', 'default'));
    expect(h.decisions.at(-1)?.profile).toBe('equilibrio');
  });

  it('a decisão fica fixa entre passos da mesma tarefa (sem recalcular nem trocar de modelo)', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'a', text: 'implemente a função de paginação', isSubagent: false });
    const first = await h.engine.resolve(route('a'));
    h.setNow(MON_PEAK);
    const second = await h.engine.resolve(route('a'));
    expect(second).toEqual(first);
    expect(h.decisions).toHaveLength(1);
  });

  it('403 MODEL_NOT_IN_PLAN marca o modelo como indisponível e recalcula', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'b', text: 'projete a arquitetura de segurança, decisão crítica', isSubagent: false });
    const first = await h.engine.resolve(route('b'));
    h.engine.onHttpError({ sessionID: 'b', modelId: first?.id ?? '', status: 403, body: JSON.stringify({ error: { code: 'MODEL_NOT_IN_PLAN', message: 'MODEL_NOT_IN_PLAN: available in pro and above' } }) });
    const second = await h.engine.resolve(route('b'));
    expect(second?.id).not.toBe(first?.id);
  });

  it('retorna só IDs conhecidos; se o escolhido sumiu, cai no seguro', async () => {
    const h = make({ knownModelIds: () => new Set(['claude-haiku-5-5', 'roteamento']) });
    h.engine.onPrompt({ sessionID: 'a', text: 'implemente a função de paginação', isSubagent: false });
    expect((await h.engine.resolve(route('a')))?.id).toBe('claude-haiku-5-5');
  });

  it('nunca lança: dependência que explode devolve o modelo seguro', async () => {
    const h = make({ models: () => { throw new Error('boom'); } });
    h.engine.onPrompt({ sessionID: 'a', text: 'implemente a função', isSubagent: false });
    await expect(h.engine.resolve(route('a'))).resolves.toEqual({ id: 'claude-haiku-5-5' });
    await expect(h.engine.resolve({ sessionID: 'a', kind: 'title', model: { id: 'x', providerID: 'commandcode' } })).resolves.toBeUndefined();
  });
});

describe('Engine: classificador LLM', () => {
  it('prompt ambíguo: no máximo 1 chamada por tarefa, mesmo com vários passos', async () => {
    const h = make({}, { classifier: { ...DEFAULT_CONFIG.classifier, confidenceThreshold: 1 } });
    h.classify.mockResolvedValue({ tier: 3, category: 'refatoracao' });
    h.engine.onPrompt({ sessionID: 'a', text: 'dá uma olhada nisso aí', isSubagent: false });
    for (let i = 0; i < 5; i++) await h.engine.resolve(route('a'));
    expect(h.classify).toHaveBeenCalledTimes(1);
  });

  it('classificador lento: o resolve não espera além do limite e usa a heurística', async () => {
    vi.useFakeTimers();
    try {
      const h = make({}, { classifier: { ...DEFAULT_CONFIG.classifier, confidenceThreshold: 1 } });
      h.classify.mockReturnValue(new Promise(() => undefined));
      h.engine.onPrompt({ sessionID: 'a', text: 'dá uma olhada nisso aí', isSubagent: false });
      const p = h.engine.resolve(route('a'));
      await vi.advanceTimersByTimeAsync(1600);
      expect((await p)?.id).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('classificador desligado: nunca chama', async () => {
    const h = make({}, { classifier: { ...DEFAULT_CONFIG.classifier, enabled: false, confidenceThreshold: 1 } });
    h.engine.onPrompt({ sessionID: 'a', text: 'dá uma olhada nisso aí', isSubagent: false });
    await h.engine.resolve(route('a'));
    expect(h.classify).not.toHaveBeenCalled();
  });

  it('classificador que rejeita a promessa não derruba nada', async () => {
    const h = make({}, { classifier: { ...DEFAULT_CONFIG.classifier, confidenceThreshold: 1 } });
    h.classify.mockRejectedValue(new Error('x'));
    h.engine.onPrompt({ sessionID: 'a', text: 'dá uma olhada nisso aí', isSubagent: false });
    expect((await h.engine.resolve(route('a')))?.id).toBeTruthy();
  });
});

describe('Engine: fronteira de tarefa e escalonamento', () => {
  it('mensagem de continuação mantém a tarefa; reclamação sobe a faixa', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'a', text: 'implemente a função de paginação em src/page.ts', isSubagent: false });
    await h.engine.resolve(route('a'));
    h.engine.onPrompt({ sessionID: 'a', text: 'não funcionou, continua dando erro', isSubagent: false });
    await h.engine.resolve(route('a'));
    expect(h.decisions).toHaveLength(2);
    expect(h.decisions[1]?.taskId).toBe(h.decisions[0]?.taskId);
    expect(h.decisions[1]?.tier).toBeGreaterThan(h.decisions[0]?.tier ?? 9);
  });

  it('/router new abre tarefa nova', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'a', text: 'implemente a função de paginação', isSubagent: false });
    await h.engine.resolve(route('a'));
    h.engine.command('a', 'new');
    h.engine.onPrompt({ sessionID: 'a', text: 'implemente a função de paginação', isSubagent: false });
    await h.engine.resolve(route('a'));
    expect(h.decisions[1]?.taskId).not.toBe(h.decisions[0]?.taskId);
  });

  it('subagente é uma tarefa própria', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'sub', text: 'busque onde fica a config', isSubagent: true });
    await h.engine.resolve(route('sub'));
    expect(h.decisions[0]?.notices.join(' ')).toContain('subagente');
  });

  it('memória limitada: milhares de sessões não crescem sem limite', () => {
    const h = make();
    for (let i = 0; i < 1000; i++) h.engine.onPrompt({ sessionID: `s${String(i)}`, text: 'olá', isSubagent: false });
    expect(h.engine.sessionCount).toBeLessThanOrEqual(200);
  });

  it('prompt vazio, enorme, CJK e RTL não lançam', async () => {
    const h = make();
    for (const t of ['', 'a'.repeat(200_000), '重构整个模块并添加测试', 'اكتب اختبارات للوحدة']) {
      h.engine.onPrompt({ sessionID: 'z', text: t, isSubagent: false });
      h.engine.command('z', 'new');
      h.engine.onPrompt({ sessionID: 'z', text: t, isSubagent: false });
      await expect(h.engine.resolve(route('z'))).resolves.toBeDefined();
    }
  });
});

describe('Engine: janelas', () => {
  const acct = (used: number): AccountState => ({
    planId: 'individual-goat', monthlyCredits: 1, purchasedCredits: 0, freeCredits: 0, fetchedAtMs: 0,
    fiveHour: { used, cap: 14, resetAtMs: utc(SAT).getTime() + 3 * 3600 * 1000 },
    weekly: undefined,
  });

  it('janela de 5h esgotada: prefere o modelo mais barato mesmo em tarefa difícil', async () => {
    const h = make({}, {}, acct(14));
    h.engine.onPrompt({ sessionID: 'a', text: 'refatore o módulo de pagamento em vários arquivos', isSubagent: false });
    const r = await h.engine.resolve(route('a'));
    expect(['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5']).toContain(r?.id);
  });

  it('429 de janela semanal bloqueia até o reset e é usado nas decisões seguintes', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'a', text: 'refatore o módulo de pagamento em vários arquivos', isSubagent: false });
    await h.engine.resolve(route('a'));
    h.engine.onHttpError({ sessionID: 'a', modelId: 'claude-sonnet-5-5', status: 429, body: JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'x', rateLimit: { window: 'weekly', reset: Date.parse(SAT) + 3_600_000 } } }) });
    const r = await h.engine.resolve(route('a'));
    expect(['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5']).toContain(r?.id);
  });

  it('erro HTTP com corpo ilegível é ignorado', () => {
    const h = make();
    expect(() => { h.engine.onHttpError({ sessionID: 'a', modelId: 'm', status: 500, body: '<html>' }); }).not.toThrow();
  });
});

describe('Engine.command', () => {
  it('tier e profile validam a entrada', () => {
    const h = make();
    expect(h.engine.command('a', 'tier 9')).toContain('uso');
    expect(h.engine.command('a', 'tier 2')).toContain('ainda não há tarefa');
    expect(h.engine.command('a', 'profile xx')).toContain('uso');
    expect(h.engine.command('a', 'lixo')).toContain('uso');
  });

  it('status explica a decisão e nunca mostra segredo', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'a', text: 'implemente a função de paginação', isSubagent: false });
    await h.engine.resolve(route('a'));
    const out = h.engine.command('a', 'status');
    expect(out).toContain('modelo:');
    expect(out).not.toMatch(/sk-|bearer/i);
  });

  it('/router tier fixa a faixa e profile troca o perfil da sessão', async () => {
    const h = make();
    h.engine.onPrompt({ sessionID: 'a', text: 'renomeie foo para bar', isSubagent: false });
    await h.engine.resolve(route('a'));
    h.engine.command('a', 'tier 4');
    h.engine.command('a', 'profile qualidade');
    await h.engine.resolve(route('a'));
    expect(h.decisions.at(-1)).toMatchObject({ tier: 4, profile: 'qualidade' });
  });
});
