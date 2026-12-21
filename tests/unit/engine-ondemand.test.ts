import { describe, expect, it, vi } from 'vitest';
import type { QualityLookup } from '../../src/adapters/benchmarks/manual.ts';
import { HAIKU, make, OPUS, route } from './engine-harness.ts';
import { DEEPSEEK, SONNET } from './helpers.ts';

const STRONG: QualityLookup = {
  asOf: 'teste',
  get: (id) => ({
    score: id === 'claude-opus-5-5' ? 0.95 : id === 'claude-sonnet-5-5' ? 0.6 : 0.3,
    imputed: false,
  }),
};

const askCritical = async (h: ReturnType<typeof make>): Promise<string | undefined> => {
  h.engine.onPrompt({ sessionID: 'c', text: 'projete a arquitetura de segurança', isSubagent: false });
  h.engine.command('c', 'tier 4');
  return (await h.engine.resolve(route('c')))?.id;
};

describe('Engine: modo onDemand confirm e ciclo de aprovações', () => {
  it('aprovação concedida libera o Opus e reaproveita a aprovação enquanto válida', async () => {
    const confirmOnDemand = vi.fn(() => Promise.resolve(true));
    const h = make({ quality: STRONG, confirmOnDemand }, { onDemand: 'confirm', dailyOnDemandCapUsd: 10 });
    expect(await askCritical(h)).toBe('claude-opus-5-5');
    expect(confirmOnDemand).toHaveBeenCalledTimes(1);
    // Refazendo a decisão da mesma tarefa (ex.: comando tier 4), reutiliza a aprovação.
    h.engine.command('c', 'tier 4');
    expect(await h.engine.resolve(route('c'))).toMatchObject({ id: 'claude-opus-5-5' });
    expect(confirmOnDemand).toHaveBeenCalledTimes(1);
    // Após /router new, a aprovação da tarefa anterior é removida.
    h.engine.command('c', 'new');
    expect(await askCritical(h)).toBe('claude-opus-5-5');
    expect(confirmOnDemand).toHaveBeenCalledTimes(2);
  });

  it('recusa ou erro no prompt de confirmação mantém o modelo do plano com aviso', async () => {
    const denied = make({ quality: STRONG, confirmOnDemand: vi.fn(() => Promise.resolve(false)) }, { onDemand: 'confirm', dailyOnDemandCapUsd: 10 });
    expect(await askCritical(denied)).toBe('claude-sonnet-5-5');
    expect(denied.engine.command('c', 'why')).toContain('on-demand recusado pelo usuário: claude-opus-5-5');

    const failed = make({ quality: STRONG, confirmOnDemand: vi.fn(() => Promise.reject(new Error('sem UI'))) }, { onDemand: 'confirm', dailyOnDemandCapUsd: 10 });
    expect(await askCritical(failed)).toBe('claude-sonnet-5-5');
    expect(failed.engine.command('c', 'why')).toContain('on-demand recusado pelo usuário: claude-opus-5-5');
  });

  it('sem confirmOnDemand, confirm age como never e bloqueia', async () => {
    const h = make({ quality: STRONG }, { onDemand: 'confirm', dailyOnDemandCapUsd: 10 });
    expect(await askCritical(h)).toBe('claude-sonnet-5-5');
    expect(h.engine.command('c', 'why')).toContain('sem como pedir confirmação');
  });

  it('aprovação expirada é limpa no próximo prune e não interfere em outra tarefa', async () => {
    const confirmOnDemand = vi.fn(() => Promise.resolve(true));
    const h = make({ quality: STRONG, confirmOnDemand }, { onDemand: 'confirm', dailyOnDemandCapUsd: 10 });
    expect(await askCritical(h)).toBe('claude-opus-5-5');
    // Prune antes do vencimento mantém a aprovação ativa.
    h.engine.onPrompt({ sessionID: 'other', text: 'outra tarefa antes de expirar', isSubagent: false });
    // /router new em outra sessão preserva a aprovação de 'c'.
    h.engine.command('other', 'new');
    h.engine.command('c', 'tier 4');
    expect(await h.engine.resolve(route('c'))).toMatchObject({ id: 'claude-opus-5-5' });
    expect(confirmOnDemand).toHaveBeenCalledTimes(1);
    h.setNow('2026-12-19T13:00:00Z'); // > 30 min depois
    h.engine.onPrompt({ sessionID: 'other', text: 'outra tarefa qualquer', isSubagent: false });
    h.engine.command('c', 'tier 4');
    expect(await h.engine.resolve(route('c'))).toMatchObject({ id: 'claude-opus-5-5' });
    expect(confirmOnDemand).toHaveBeenCalledTimes(2);
  });

  it('/router new sem tarefa prévia não falha', () => {
    const h = make();
    expect(h.engine.command('inexistente', 'new')).toBe('a próxima mensagem abre uma tarefa nova.');
  });

  it('revalida gasto e estado após confirmação assíncrona', async () => {
    let spent = 0;
    const h = make(
      {
        quality: STRONG,
        spentTodayUsd: () => spent,
        confirmOnDemand: () => {
          spent = 10; // teto foi atingido durante a espera
          return Promise.resolve(true);
        },
      },
      { onDemand: 'confirm', dailyOnDemandCapUsd: 10 },
    );
    expect(await askCritical(h)).toBe('claude-sonnet-5-5');
    expect(h.engine.command('c', 'why')).toContain('indisponível após confirmação');
  });

  it('não seleciona outro modelo on-demand diferente do que foi aprovado', async () => {
    const secondOnDemand = {
      id: 'gpt-6.1-sol',
      priceBands: [{ overContextTokens: 0, inputPerM: 0.1, outputPerM: 0.1, cacheReadPerM: 0, cacheWritePerM: 0 }],
      creditFactor: 1,
      contextLimit: 200_000,
      toolCall: true,
      includedInPlan: false,
      securityRestricted: true,
      variants: [],
    };
    const q: QualityLookup = {
      asOf: 'teste',
      get: (id) => ({ score: id === 'claude-opus-5-5' ? 0.95 : id === 'gpt-6.1-sol' ? 0.9 : id === 'claude-sonnet-5-5' ? 0.6 : 0.3, imputed: false }),
    };
    const confirmOnDemand = vi.fn(() => Promise.resolve(true));
    const h = make(
      {
        quality: q,
        confirmOnDemand,
        models: () => [DEEPSEEK, HAIKU, SONNET, OPUS, secondOnDemand],
        knownModelIds: () => new Set(['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'gpt-6.1-sol', 'roteamento']),
      },
      { onDemand: 'confirm', dailyOnDemandCapUsd: 10, pool: ['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'gpt-6.1-sol'] },
    );
    expect(await askCritical(h)).toBe('claude-opus-5-5');
    expect(confirmOnDemand).toHaveBeenCalledWith(expect.objectContaining({ modelId: 'claude-opus-5-5' }));
  });
});
