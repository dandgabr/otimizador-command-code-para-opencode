import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type RouterConfig } from '../../src/adapters/config.ts';
import { make, route } from './engine-harness.ts';

const DEEPSEEK = 'deepseek/deepseek-v4.1-flash';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';

describe('modo cibersegurança: pool e escolha', () => {
  it('nunca escolhe um modelo com controles de segurança quando o modo está ativo', async () => {
    const h = make({}, { securityMode: true, pool: [DEEPSEEK, HAIKU, SONNET] });
    prompt(h, 'refatore o módulo de pagamento em vários arquivos');
    const r = await h.engine.resolve(route('a'));
    expect(r?.id).toBe(DEEPSEEK);
    expect(h.decisions.every((d) => !d.modelId.startsWith('claude-'))).toBe(true);
  });

  it('sem o modo, a mesma tarefa pode usar um modelo Anthropic', async () => {
    const h = make({}, { pool: [DEEPSEEK, HAIKU, SONNET] });
    prompt(h, 'refatore o módulo de pagamento em vários arquivos');
    const r = await h.engine.resolve(route('a'));
    expect(r?.id).toMatch(/^(claude-|deepseek)/);
  });

  it('o modelo seguro bloqueado cai no mais barato do plano que não é bloqueado', async () => {
    const h = make({}, { securityMode: true, pool: [DEEPSEEK, HAIKU], safeFallbackModel: HAIKU });
    const r = await h.engine.resolve(route('sem-tarefa'));
    expect(r?.id).toBe(DEEPSEEK);
  });

  it('sem modo, o modelo seguro é usado como antes', async () => {
    const h = make({}, { pool: [DEEPSEEK, HAIKU], safeFallbackModel: HAIKU });
    const r = await h.engine.resolve(route('sem-tarefa'));
    expect(r?.id).toBe(HAIKU);
  });

  it('pool inteiro bloqueado: nenhum modelo é devolvido, para o gate HTTP barrar a chamada', async () => {
    const h = make({}, { securityMode: true, pool: [HAIKU, SONNET], safeFallbackModel: HAIKU });
    expect(await h.engine.resolve(route('sem-tarefa'))).toBeUndefined();
    prompt(h, 'liste as letras A e B');
    expect(await h.engine.resolve(route('a'))).toBeUndefined();
  });

  it('desligar o roteador no modo cibersegurança também respeita o bloqueio', async () => {
    const h = make({}, { securityMode: true, pool: [DEEPSEEK, HAIKU], safeFallbackModel: HAIKU });
    h.engine.command('x', 'off');
    expect((await h.engine.resolve(route('x')))?.id).toBe(DEEPSEEK);
  });

  it('uma seleção anterior que virou bloqueada é refeita ao ligar o modo no meio da tarefa', async () => {
    const cfg: RouterConfig = { ...DEFAULT_CONFIG, pool: [SONNET], securityMode: false };
    const h = make({ config: () => cfg });
    prompt(h, 'implemente a função de paginação');
    expect((await h.engine.resolve(route('a')))?.id).toBe(SONNET);
    cfg.securityMode = true;
    expect(await h.engine.resolve(route('a'))).toBeUndefined();
  });
});

function prompt(h: ReturnType<typeof make>, text: string): void {
  h.engine.onPrompt({ sessionID: 'a', text, isSubagent: false });
}
