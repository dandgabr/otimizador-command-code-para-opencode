import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QualityLookup } from '../../src/adapters/benchmarks/manual.ts';
import type { AccountState } from '../../src/adapters/commandcode/billing.ts';
import { DEFAULT_CONFIG } from '../../src/adapters/config.ts';
import type { ModelInfo } from '../../src/core/types.ts';
import { PROVIDER_ID } from '../../src/plugin/engine.ts';
import { HAIKU, make, MON_PEAK, OPUS, route, SAT } from './engine-harness.ts';
import { DEEPSEEK, SONNET, utc } from './helpers.ts';

afterEach(() => {
  vi.useRealTimers();
});

/** Qualidade fixa por modelo, independente da categoria, para montar cenários exatos. */
const fixedQuality = (table: Record<string, number>): QualityLookup => ({
  asOf: 'teste',
  get: (id) => ({ score: table[id] ?? 0.1, imputed: false }),
});

const rateLimit = (window: string | undefined, reset?: number): string =>
  JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'limite', rateLimit: { ...(window === undefined ? {} : { window }), ...(reset === undefined ? {} : { reset }) } } });

const prompt = (h: ReturnType<typeof make>, sessionID: string, text: string, extra: { isSubagent?: boolean; forceNew?: boolean } = {}): void => {
  h.engine.onPrompt({ sessionID, text, isSubagent: extra.isSubagent ?? false, ...(extra.forceNew === undefined ? {} : { forceNew: extra.forceNew }) });
};

describe('Engine: memória e limpeza de sessões', () => {
  it('sessões inativas há mais de 24 h são descartadas no próximo prompt', () => {
    const h = make();
    prompt(h, 'velha', 'olá mundo');
    expect(h.engine.sessionCount).toBe(1);
    h.setNow('2026-12-20T13:00:00Z'); // 25 h depois
    prompt(h, 'nova', 'outro assunto');
    expect(h.engine.sessionCount).toBe(1);
  });

  it('o limite de 200 sessões remove as mais antigas, mantendo as mais recentes', async () => {
    const h = make();
    for (let i = 0; i < 205; i++) prompt(h, `s${String(i)}`, 'olá');
    expect(h.engine.sessionCount).toBe(200);
    expect((await h.engine.resolve(route('s0')))?.id).toBe('claude-haiku-5-5'); // sem estado: modelo seguro
    expect(h.decisions).toHaveLength(0);
    await h.engine.resolve(route('s204'));
    expect(h.decisions).toHaveLength(1);
  });
});

describe('Engine.onPrompt: continuação, arquivos, agente e forceNew', () => {
  it('forceNew abre tarefa nova mesmo com texto igual', async () => {
    const h = make();
    prompt(h, 'a', 'implemente a função de paginação em src/page.ts');
    await h.engine.resolve(route('a'));
    prompt(h, 'a', 'implemente a função de paginação em src/page.ts', { forceNew: true });
    await h.engine.resolve(route('a'));
    expect(h.decisions[1]?.taskId).not.toBe(h.decisions[0]?.taskId);
  });

  it('mensagens de continuação acumulam arquivos citados e mantêm a tarefa', async () => {
    const h = make();
    prompt(h, 'a', 'implemente a função de paginação em src/page.ts');
    prompt(h, 'a', 'também ajuste src/list.ts');
    await h.engine.resolve(route('a'));
    expect(h.engine.command('a', 'status')).toContain('tarefa a:1');
    prompt(h, 'a', 'e depois confira src/list.ts de novo por favor');
    await h.engine.resolve(route('a'));
    expect(h.decisions).toHaveLength(1);
  });

  it('o agente plan sobe a tarefa para a faixa 3 e é lembrado na tarefa seguinte', async () => {
    const h = make();
    prompt(h, 'a', 'renomeie foo para bar');
    await h.engine.resolve({ ...route('a'), agent: 'plan' });
    expect(h.decisions[0]?.tier).toBe(3);
    prompt(h, 'a', 'mudando de assunto: renomeie baz para qux em todo o projeto agora');
    await h.engine.resolve(route('a'));
    expect(h.decisions[1]?.tier).toBeGreaterThanOrEqual(3);
  });

  it('/router tier fixado vence o agente plan', async () => {
    const h = make();
    prompt(h, 'a', 'renomeie foo para bar');
    await h.engine.resolve({ ...route('a'), agent: 'plan' });
    h.engine.command('a', 'tier 1');
    await h.engine.resolve({ ...route('a'), agent: 'plan' });
    expect(h.decisions.at(-1)?.tier).toBe(1);
  });

  it('nunca lança, mesmo se o relógio explodir dentro do prompt', () => {
    const h = make({ now: () => { throw new Error('relógio'); } });
    expect(() => { prompt(h, 'a', 'olá'); }).not.toThrow();
  });
});

describe('Engine: a decisão sem LLM não é refeita sozinha (regressão)', () => {
  it('depois de esvaziar a fila de microtarefas, a mesma tarefa não gera uma segunda decisão', async () => {
    const h = make();
    prompt(h, 'a', 'implemente a função de paginação');
    const first = await h.engine.resolve(route('a'));
    await new Promise<void>((r) => { setImmediate(r); });
    const second = await h.engine.resolve(route('a'));
    expect(second).toEqual(first);
    expect(h.decisions).toHaveLength(1);
  });

  it('com resposta tardia do LLM, a decisão é refeita uma única vez', async () => {
    vi.useFakeTimers();
    const h = make({}, { classifier: { ...DEFAULT_CONFIG.classifier, confidenceThreshold: 1 } });
    let answer: (v: { tier: 4; category: 'seguranca' }) => void = () => undefined;
    h.classify.mockReturnValue(new Promise((r) => { answer = r; }));
    prompt(h, 'a', 'dá uma olhada nisso aí');
    const p = h.engine.resolve(route('a'));
    await vi.advanceTimersByTimeAsync(1600);
    await p;
    expect(h.decisions).toHaveLength(1);
    answer({ tier: 4, category: 'seguranca' });
    await vi.advanceTimersByTimeAsync(0);
    await h.engine.resolve(route('a'));
    await h.engine.resolve(route('a'));
    expect(h.decisions).toHaveLength(2);
  });
});

describe('Engine.resolve: não cria timers depois que a classificação existe', () => {
  it('chamadas repetidas não agendam setTimeout nem chamam o classificador', async () => {
    const h = make();
    prompt(h, 'a', 'implemente a função de paginação');
    await h.engine.resolve(route('a'));
    const spy = vi.spyOn(globalThis, 'setTimeout');
    for (let i = 0; i < 50; i++) await h.engine.resolve(route('a'));
    expect(spy).not.toHaveBeenCalled();
    expect(h.classify).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('enquanto o LLM responde, o timer de espera é cancelado ao resolver (nada pendente)', async () => {
    vi.useFakeTimers();
    const h = make({}, { classifier: { ...DEFAULT_CONFIG.classifier, confidenceThreshold: 1 } });
    h.classify.mockResolvedValue({ tier: 2, category: 'bug' });
    prompt(h, 'a', 'dá uma olhada nisso aí');
    await h.engine.resolve(route('a'));
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('Engine: seleção do mais barato (título, compactação)', () => {
  const aux = { sessionID: 's', kind: 'title', model: { id: 'claude-sonnet-5-5', providerID: PROVIDER_ID } };

  it('modelo com fator de crédito inválido é ignorado em vez de quebrar a escolha', async () => {
    const broken: ModelInfo = { ...DEEPSEEK, creditFactor: 0 };
    const h = make({ models: () => [broken, HAIKU, SONNET, OPUS] });
    expect((await h.engine.resolve(aux))?.id).toBe('claude-haiku-5-5');
  });

  it('empate de custo é resolvido pelo id (determinístico)', async () => {
    const a: ModelInfo = { ...HAIKU, id: 'claude-haiku-5-5' };
    const b: ModelInfo = { ...HAIKU, id: 'deepseek/deepseek-v4.1-flash' };
    const h = make({ models: () => [b, a, SONNET, OPUS] });
    expect((await h.engine.resolve(aux))?.id).toBe('claude-haiku-5-5');
  });

  it('só modelos on-demand na lista: não há "mais barato do plano" e nada muda', async () => {
    const h = make({ models: () => [OPUS] });
    expect(await h.engine.resolve(aux)).toBeUndefined();
  });
});

describe('Engine: gasto on-demand na faixa crítica', () => {
  const STRONG = fixedQuality({ 'deepseek/deepseek-v4.1-flash': 0.3, 'claude-haiku-5-5': 0.3, 'claude-sonnet-5-5': 0.6, 'claude-opus-5-5': 0.95 });
  const critical = async (h: ReturnType<typeof make>): Promise<string | undefined> => {
    prompt(h, 'c', 'projete a arquitetura de segurança');
    h.engine.command('c', 'tier 4');
    return (await h.engine.resolve(route('c')))?.id;
  };

  it('auto dentro do teto libera o Opus de fato', async () => {
    const h = make({ quality: STRONG }, { onDemand: 'auto', dailyOnDemandCapUsd: 5 });
    expect(await critical(h)).toBe('claude-opus-5-5');
    expect(h.decisions.at(-1)?.modelId).toBe('claude-opus-5-5');
  });

  it('auto com gasto de hoje no teto cai no melhor do plano e avisa o usuário', async () => {
    const h = make({ quality: STRONG, spentTodayUsd: () => 5 }, { onDemand: 'auto', dailyOnDemandCapUsd: 5 });
    expect(await critical(h)).toBe('claude-sonnet-5-5');
    expect(h.engine.command('c', 'why')).toContain('aviso: tarefa crítica: claude-opus-5-5');
  });

  it('never: avisa que o Opus renderia mais, mas não o usa', async () => {
    const h = make({ quality: STRONG }, { onDemand: 'never' });
    expect(await critical(h)).toBe('claude-sonnet-5-5');
    expect(h.decisions.at(-1)?.notices.join(' ')).toContain('fora do plano');
  });

  it('on-demand não melhora a qualidade: fica no do plano, sem aviso', async () => {
    const h = make({ quality: fixedQuality({ 'claude-sonnet-5-5': 0.6, 'claude-opus-5-5': 0.5 }) }, { onDemand: 'auto', dailyOnDemandCapUsd: 5 });
    expect(await critical(h)).toBe('claude-sonnet-5-5');
    expect(h.decisions.at(-1)?.notices).toEqual([]);
  });

  it('sem nenhum modelo on-demand na lista: fica no melhor do plano', async () => {
    const h = make({ quality: STRONG, models: () => [DEEPSEEK, HAIKU, SONNET] }, { onDemand: 'auto', dailyOnDemandCapUsd: 5 });
    expect(await critical(h)).toBe('claude-sonnet-5-5');
  });

  it('on-demand com preço não estimável (sem faixa base) é ignorado, sem lançar', async () => {
    const noBase: ModelInfo = { ...OPUS, priceBands: [] };
    const h = make({ quality: STRONG, models: () => [DEEPSEEK, HAIKU, SONNET, noBase] }, { onDemand: 'auto', dailyOnDemandCapUsd: 5 });
    expect(await critical(h)).toBe('claude-sonnet-5-5');
  });

  it('faixa abaixo de 3 nunca considera on-demand', async () => {
    const h = make({ quality: fixedQuality({ 'deepseek/deepseek-v4.1-flash': 0.01, 'claude-haiku-5-5': 0.01, 'claude-sonnet-5-5': 0.01, 'claude-opus-5-5': 0.99 }) }, { onDemand: 'auto', dailyOnDemandCapUsd: 5 });
    prompt(h, 'c', 'renomeie foo para bar');
    h.engine.command('c', 'tier 2');
    expect((await h.engine.resolve(route('c')))?.id).not.toBe('claude-opus-5-5');
  });
});

describe('Engine.resolve: bordas da escolha', () => {
  it('nenhum modelo do pool conhecido pelo OpenCode: devolve o modelo seguro', async () => {
    const h = make({ knownModelIds: () => new Set(['roteamento']) });
    prompt(h, 'a', 'implemente a função');
    expect(await h.engine.resolve(route('a'))).toEqual({ id: 'claude-haiku-5-5' });
    expect(h.decisions).toHaveLength(0);
  });

  it('modelo escolhido sem variantes não devolve variante', async () => {
    const plain: ModelInfo = { ...HAIKU, variants: [] };
    const h = make({ models: () => [DEEPSEEK, plain, SONNET, OPUS] }, { pool: ['claude-haiku-5-5'] });
    prompt(h, 'a', 'implemente a função');
    const r = await h.engine.resolve(route('a'));
    expect(r).toEqual({ id: 'claude-haiku-5-5' });
    expect(h.decisions[0]).not.toHaveProperty('variant');
  });

  it('modelo com variantes devolve a variante junto', async () => {
    const h = make({}, { pool: ['claude-sonnet-5-5'] });
    prompt(h, 'a', 'implemente a função');
    const r = await h.engine.resolve(route('a'));
    expect(r?.variant).toBeTypeOf('string');
    expect(h.decisions[0]?.variant).toBe(r?.variant);
  });

  it('o roteador desligado na configuração devolve o modelo seguro', async () => {
    const h = make({}, { enabled: false });
    prompt(h, 'a', 'implemente a função');
    expect(await h.engine.resolve(route('a'))).toEqual({ id: 'claude-haiku-5-5' });
  });

  it('onDecision que lança não impede a resposta', async () => {
    const h = make({ onDecision: () => { throw new Error('disco cheio'); } });
    prompt(h, 'a', 'implemente a função');
    expect((await h.engine.resolve(route('a')))?.id).toBeTruthy();
  });

  it('modelo escolhido que ficou indisponível força nova decisão', async () => {
    const h = make();
    prompt(h, 'a', 'implemente a função de paginação');
    const first = await h.engine.resolve(route('a'));
    h.engine.onHttpError({ sessionID: 'other', modelId: first?.id ?? '', status: 403, body: '{"error":{"message":"MODEL_NOT_IN_PLAN"}}' });
    const second = await h.engine.resolve(route('a'));
    expect(second?.id).not.toBe(first?.id);
  });
});

describe('Engine.onHttpError: janelas e tipos de erro', () => {
  const longTask = 'refatore o módulo de pagamento em vários arquivos';
  const cheap = ['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5'];

  it('429 sem reset bloqueia a janela de 5 h por 5 h; depois disso volta ao normal', async () => {
    const h = make();
    prompt(h, 'a', longTask);
    const normal = await h.engine.resolve(route('a'));
    h.engine.onHttpError({ sessionID: 'a', modelId: 'claude-sonnet-5-5', status: 429, body: rateLimit(undefined) });
    expect(cheap).toContain((await h.engine.resolve(route('a')))?.id);
    h.setNow('2026-12-19T17:00:01Z'); // > 5 h depois
    h.engine.command('a', 'tier 3');
    expect((await h.engine.resolve(route('a')))?.id).toBe(normal?.id);
  });

  it('429 da janela fiveHour com reset explícito', async () => {
    const h = make();
    prompt(h, 'a', longTask);
    await h.engine.resolve(route('a'));
    h.engine.onHttpError({ sessionID: 'a', modelId: 'claude-sonnet-5-5', status: 429, body: rateLimit('fiveHour', utc(SAT).getTime() + 60_000) });
    expect(cheap).toContain((await h.engine.resolve(route('a')))?.id);
  });

  it.each(['{"error":{"message":"insufficient credits"}}', '{"error":{"code":"USAGE_EXCEEDED","message":"x"}}', '{"error":{"message":"PREMIUM_CREDITS_EXHAUSTED"}}'])('erro de crédito %s torna o modelo indisponível por 1 h', async (body) => {
    const h = make();
    prompt(h, 'a', 'projete a arquitetura de segurança, decisão crítica');
    const first = await h.engine.resolve(route('a'));
    h.engine.onHttpError({ sessionID: 'a', modelId: first?.id ?? '', status: 400, body });
    expect((await h.engine.resolve(route('a')))?.id).not.toBe(first?.id);
    h.setNow('2026-12-19T13:00:01Z');
    h.engine.command('a', 'tier 4');
    expect((await h.engine.resolve(route('a')))?.id).toBe(first?.id);
  });

  it('o erro de uma sessão sem estado só afeta a disponibilidade, sem criar aviso', () => {
    const h = make();
    h.engine.onHttpError({ sessionID: 'fantasma', modelId: 'claude-sonnet-5-5', status: 403, body: '{"error":{"message":"MODEL_NOT_IN_PLAN"}}' });
    expect(h.engine.sessionCount).toBe(0);
  });

  it('janela esgotada informada pela conta (cap, reset passado, reset ausente)', async () => {
    const at = (w: AccountState['fiveHour']): AccountState => ({ planId: 'individual-goat', monthlyCredits: 1, purchasedCredits: 0, freeCredits: 0, fetchedAtMs: 0, fiveHour: w, weekly: undefined });
    const decide = async (acct: AccountState): Promise<string | undefined> => {
      const h = make({}, {}, acct);
      prompt(h, 'a', longTask);
      return (await h.engine.resolve(route('a')))?.id;
    };
    const normal = await decide(at(undefined));
    expect(cheap).toContain(await decide(at({ used: 14, cap: 14, resetAtMs: utc(SAT).getTime() + 3_600_000 })));
    expect(cheap).toContain(await decide(at({ used: 14, cap: 14 }))); // sem reset: ainda excluída
    expect(await decide(at({ used: 14, cap: 14, resetAtMs: utc(SAT).getTime() - 1 }))).toBe(normal); // já renovada
    expect(await decide(at({ used: 5, cap: 0, resetAtMs: utc(SAT).getTime() + 3_600_000 }))).toBe(normal); // cap 0: neutra
  });
});

describe('Engine.command: respostas completas', () => {
  it('on/off e estado em status', () => {
    const h = make();
    expect(h.engine.command('x', 'status')).toBe('roteador ligado; sem decisão nesta sessão.');
    expect(h.engine.command('x', 'OFF')).toContain('desligado');
    expect(h.engine.command('x', '')).toBe('roteador desligado; sem decisão nesta sessão.');
    expect(h.engine.command('x', 'on')).toBe('roteador ligado.');
  });

  it('profile sem tarefa avisa; tier/profile com tarefa confirmam', () => {
    const h = make();
    expect(h.engine.command('a', 'profile economia')).toContain('ainda não há tarefa');
    prompt(h, 'a', 'implemente a função');
    expect(h.engine.command('a', 'tier 3')).toBe('faixa fixada em 3 para esta tarefa.');
    expect(h.engine.command('a', 'profile economia')).toBe('perfil desta sessão: economia.');
    expect(h.engine.command('a', 'tier 0')).toContain('uso');
    expect(h.engine.command('a', 'tier 2.5')).toContain('uso');
    expect(h.engine.command('a', 'tier')).toContain('uso');
  });

  it('why mostra plano, tarefa, modelo com variante, motivos e avisos', async () => {
    const acct: AccountState = { planId: 'individual-goat', monthlyCredits: 1, purchasedCredits: 0, freeCredits: 0, fetchedAtMs: 0, fiveHour: undefined, weekly: undefined };
    const h = make({}, { pool: ['claude-sonnet-5-5', 'claude-haiku-5-5'] }, acct);
    prompt(h, 'a', 'refatore o módulo de pagamento em vários arquivos', { isSubagent: true });
    await h.engine.resolve(route('a'));
    const out = h.engine.command('a', 'why');
    expect(out).toContain('roteador ligado · plano individual-goat');
    expect(out).toMatch(/tarefa a:\d+: faixa \d, categoria \w+ \(confiança [\d.]+\)/);
    expect(out).toMatch(/modelo: [\w./-]+#\w+ · menor custo/);
    expect(out).toContain('motivos: ');
    expect(out).toContain('aviso: subagente: tarefa própria');
  });

  it('why sem variante, sem conta e com o roteador desligado', async () => {
    const plain: ModelInfo = { ...HAIKU, variants: [] };
    const h = make({ models: () => [plain] }, { pool: ['claude-haiku-5-5'] });
    prompt(h, 'a', 'implemente a função');
    await h.engine.resolve(route('a'));
    h.engine.command('a', 'off');
    const out = h.engine.command('a', 'status');
    expect(out).toContain('roteador desligado · plano desconhecido');
    expect(out).toMatch(/modelo: claude-haiku-5-5 · /);
    expect(out).not.toContain('#');
  });

  it('why com classificação LLM ainda pendente mostra "?" e omite os motivos', async () => {
    vi.useFakeTimers();
    const h = make({}, { classifier: { ...DEFAULT_CONFIG.classifier, confidenceThreshold: 1 } });
    h.classify.mockReturnValue(new Promise(() => undefined));
    prompt(h, 'a', 'dá uma olhada nisso aí');
    const p = h.engine.resolve(route('a'));
    await vi.advanceTimersByTimeAsync(1600);
    await p;
    const out = h.engine.command('a', 'why');
    expect(out).toContain('categoria ? (confiança ?)');
    expect(out).not.toContain('motivos:');
  });

  it('why usa a faixa fixada pelo usuário e inclui atribuição Arena apenas quando presente na fonte', async () => {
    const withArena = make({ quality: { asOf: '2026-12-17', source: 'Arena (CC-BY-4.0)', get: () => ({ score: 0.7, imputed: false }) } });
    prompt(withArena, 'a', 'renomeie foo para bar');
    await withArena.engine.resolve(route('a'));
    withArena.engine.command('a', 'tier 4');
    const arenaOut = withArena.engine.command('a', 'why');
    expect(arenaOut).toContain('faixa 4');
    expect(arenaOut).toContain('notas: 2026-12-17 (inclui Chatbot Arena, CC BY 4.0)');

    const withoutArena = make({ quality: { asOf: '2026-12-17', get: () => ({ score: 0.7, imputed: false }) } });
    prompt(withoutArena, 'b', 'renomeie foo para bar');
    await withoutArena.engine.resolve(route('b'));
    const plainOut = withoutArena.engine.command('b', 'why');
    expect(plainOut).toContain('notas: 2026-12-17');
    expect(plainOut).not.toContain('Arena');
  });

  it('atribui falha ao modelo que falhou, sucesso ao encerrar tarefa e exibe histórico em why', async () => {
    const outcomes: { modelId: string; category: string; success: boolean }[] = [];
    const h = make({
      onTaskOutcome: (o) => { outcomes.push(o); },
      historyOf: () => ({ successes: 9, trials: 10 }),
    });
    prompt(h, 'a', 'implemente a função de paginação em src/page.ts');
    const first = await h.engine.resolve(route('a'));
    expect(h.engine.command('a', 'why')).toContain('histórico: 9/10 tarefas');

    // Reclamação atribui falha ao modelo atual (uma vez por modelo/tarefa).
    prompt(h, 'a', 'isso está errado, não funcionou');
    prompt(h, 'a', 'ainda está errado, quebrou de novo');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ modelId: first?.id ?? '', success: false });

    // Troca de tarefa finaliza o modelo final (se não falhou, registra sucesso).
    prompt(h, 'a', 'agora crie um script completamente diferente para migração de banco de dados postgres', { forceNew: true });
    await h.engine.resolve(route('a'));
    h.engine.command('a', 'new');
    expect(outcomes).toHaveLength(2);
    expect(outcomes[1]?.success).toBe(true);

    // afterSlowResponse registra falha no modelo lento; onHttpError de conta NÃO penaliza qualidade.
    prompt(h, 'd', 'implemente a função de paginação em src/page.ts');
    const d1 = await h.engine.resolve(route('d'));
    h.engine.afterSlowResponse('d', d1?.id ?? '', 20_000, 'timeout', false);
    expect(outcomes.at(-1)).toMatchObject({ modelId: d1?.id ?? '', success: false });
    const countBeforeHttpErr = outcomes.length;
    h.engine.onHttpError({ sessionID: 'd', modelId: d1?.id ?? '', status: 429, body: rateLimit('fiveHour') });
    expect(outcomes).toHaveLength(countBeforeHttpErr);

    // Encerrar após falha sem trocar de modelo não duplica registro nem grava sucesso.
    prompt(h, 'e', 'implemente a função de busca em src/find.ts');
    const e1 = await h.engine.resolve(route('e'));
    prompt(h, 'e', 'isso está errado, não funcionou');
    const beforeClose = outcomes.length;
    h.engine.command('e', 'new');
    expect(outcomes).toHaveLength(beforeClose);
    expect(outcomes.at(-1)).toMatchObject({ modelId: e1?.id ?? '', success: false });

    // Reclamação antes de qualquer resolve não grava falha.
    prompt(h, 'f', 'implemente algo');
    const beforeUnresolved = outcomes.length;
    prompt(h, 'f', 'isso está errado, não funcionou');
    expect(outcomes).toHaveLength(beforeUnresolved);

    // Callbacks que lançam não interrompem o motor.
    const broken = make({ onTaskOutcome: () => { throw new Error('disco'); } });
    prompt(broken, 'b', 'implemente a função');
    await broken.engine.resolve(route('b'));
    expect(() => { broken.engine.command('b', 'new'); }).not.toThrow();
    prompt(broken, 'b', 'implemente outra função');
    await broken.engine.resolve(route('b'));
    expect(() => { broken.engine.afterSlowResponse('b', 'deepseek/deepseek-v4.1-flash', 20_000, 'timeout', false); }).not.toThrow();

    // Histórico abaixo do mínimo não exibe linha extra.
    const few = make({ historyOf: () => ({ successes: 3, trials: 5 }) });
    prompt(few, 'c', 'implemente a função');
    await few.engine.resolve(route('c'));
    expect(few.engine.command('c', 'why')).not.toContain('histórico:');
  });
});

describe('Engine: preços no pico mudam a escolha do mais barato', () => {
  it('na segunda de manhã (pico) o DeepSeek deixa de ser o mais barato para tarefas simples', async () => {
    const cheapHaiku: ModelInfo = { ...HAIKU, creditFactor: 1, priceBands: [{ overContextTokens: 0, inputPerM: 0.1, outputPerM: 0.3, cacheReadPerM: 0.01, cacheWritePerM: 0.2 }] };
    const h = make({ models: () => [DEEPSEEK, cheapHaiku, SONNET, OPUS], quality: fixedQuality({ 'deepseek/deepseek-v4.1-flash': 0.9, 'claude-haiku-5-5': 0.9, 'claude-sonnet-5-5': 0.9 }) });
    prompt(h, 'off', 'renomeie foo para bar');
    expect((await h.engine.resolve(route('off')))?.id).toBe('deepseek/deepseek-v4.1-flash');
    h.setNow(MON_PEAK);
    prompt(h, 'on', 'renomeie foo para bar');
    expect((await h.engine.resolve(route('on')))?.id).toBe('claude-haiku-5-5');
  });
});

describe('Engine.resolve: o escolhido some do host depois da decisão', () => {
  it('se o modelo deixa de ser conhecido pelo OpenCode, a chamada seguinte usa o modelo seguro', async () => {
    let known = new Set(['claude-sonnet-5-5', 'claude-haiku-5-5', 'deepseek/deepseek-v4.1-flash', 'roteamento']);
    const h = make({ knownModelIds: () => known }, { pool: ['deepseek/deepseek-v4.1-flash', 'claude-sonnet-5-5'] });
    prompt(h, 'a', 'renomeie foo para bar');
    const first = await h.engine.resolve(route('a'));
    expect(first?.id).toBe('deepseek/deepseek-v4.1-flash');
    known = new Set(['claude-haiku-5-5', 'roteamento']);
    expect(await h.engine.resolve(route('a'))).toEqual({ id: 'claude-haiku-5-5' });
  });
});

describe('Engine: vários candidatos on-demand', () => {
  it('escolhe o de maior qualidade entre os fora do plano', async () => {
    const FABLE: ModelInfo = { ...OPUS, id: 'claude-fable-5-2' };
    const h = make(
      { models: () => [DEEPSEEK, HAIKU, SONNET, OPUS, FABLE], knownModelIds: () => new Set(['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'roteamento']), quality: fixedQuality({ 'deepseek/deepseek-v4.1-flash': 0.3, 'claude-haiku-5-5': 0.3, 'claude-sonnet-5-5': 0.6, 'claude-opus-5-5': 0.9, 'claude-fable-5-2': 0.95 }) },
      { onDemand: 'auto', dailyOnDemandCapUsd: 5, pool: ['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'] },
    );
    prompt(h, 'c', 'projete a arquitetura de segurança');
    h.engine.command('c', 'tier 4');
    expect((await h.engine.resolve(route('c')))?.id).toBe('claude-fable-5-2');
  });
});

describe('Engine: prazo e alternativas de latência', () => {
  const failover = { ...DEFAULT_CONFIG.failover, enabled: true };

  it('usa prazo complexo para Plan e ignora amostra com mais de 30 minutos', async () => {
    const h = make({}, { failover });
    expect(h.engine.firstResponseTimeout('ausente')).toBe(15_000);
    h.engine.observeLatency(DEEPSEEK.id, 500);
    h.setNow('2026-12-19T12:31:00Z');
    prompt(h, 's1', 'liste todas as opções');
    await h.engine.resolve({ ...route(), agent: 'plan' });
    expect(h.engine.firstResponseTimeout('s1')).toBe(30_000);
  });

  it('seleciona alternativa sem variante mesmo sem uma tarefa registrada', () => {
    const h = make({ models: () => [DEEPSEEK, { ...HAIKU, variants: [] }] }, { failover });
    expect(h.engine.afterSlowResponse('ausente', DEEPSEEK.id, 15000, 'tempo limite', true)).toEqual({ id: HAIKU.id });
  });

  it('não recorre ao modelo de emergência quando não sobra alternativa', async () => {
    const h = make({}, { failover, pool: [HAIKU.id] });
    prompt(h, 's1', 'liste as letras A e B');
    expect((await h.engine.resolve(route()))?.id).toBe(HAIKU.id);
    expect(h.engine.afterSlowResponse('s1', HAIKU.id, 15000, 'tempo limite', true)).toBeUndefined();
    expect(h.engine.inCooldown(HAIKU.id)).toBe(true);
  });
});
