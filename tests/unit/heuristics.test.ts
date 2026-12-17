import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { classifyHeuristic, normalize } from '../../src/core/complexity/heuristics.ts';
import { check } from './helpers.ts';

const run = (text: string, extra: { agent?: string; sessionContextTokens?: number } = {}) =>
  classifyHeuristic({ text, ...extra });

describe('classifyHeuristic: exemplos do plano', () => {
  it('"renomeie a variável x" é faixa 1 com confiança suficiente', () => {
    const r = run('renomeie a variável x');
    expect(r.tier).toBe(1);
    expect(r.category).toBe('mecanica');
    expect(r.confidence).toBeGreaterThanOrEqual(0.6);
  });

  it('"projete a arquitetura de autenticação" é faixa 4', () => {
    const r = run('projete a arquitetura de autenticação');
    expect(r.tier).toBe(4);
    expect(r.confidence).toBeGreaterThanOrEqual(0.6);
  });

  it('"refatore os serviços em vários arquivos" é faixa 3 e refatoração', () => {
    const r = run('refatore os serviços em vários arquivos');
    expect(r.tier).toBe(3);
    expect(r.category).toBe('refatoracao');
  });

  it('funciona em inglês', () => {
    expect(run('rename this variable').tier).toBe(1);
    expect(run('review the security of the authentication flow').tier).toBe(4);
  });

  it('ignora acentos e caixa', () => {
    expect(run('SEGURANÇA da API').tier).toBe(4);
    expect(run('seguranca da api').tier).toBe(4);
  });
});

describe('classifyHeuristic: sem indício e prompt curto difícil', () => {
  it.each(['', '   ', 'ok', 'continue', 'hmm'])('%j tem confiança baixa e faixa 2', (t) => {
    const r = run(t);
    expect(r.tier).toBe(2);
    expect(r.confidence).toBeLessThan(0.6);
  });

  it('"por que isso trava?" vai para faixa 3 e categoria bug', () => {
    const r = run('por que isso trava?');
    expect(r.tier).toBe(3);
    expect(r.category).toBe('bug');
  });
});

describe('classifyHeuristic: sinais estruturais', () => {
  it('3 ou mais arquivos citados sobem para a faixa 3', () => {
    const r = run('olhe src/a.ts, src/b.ts e src/c.ts');
    expect(r.tier).toBe(3);
    expect(r.reasons.join(' ')).toContain('3 arquivos');
  });

  it('o agente plan puxa para faixa 3 e planejamento', () => {
    const r = run('vamos ver', { agent: 'plan' });
    expect(r.tier).toBe(3);
    expect(r.category).toBe('planejamento');
  });

  it('contexto grande da sessão reforça a faixa 3', () => {
    const base = run('ajuste o endpoint');
    const big = run('ajuste o endpoint', { sessionContextTokens: 200_000 });
    expect(big.reasons.join(' ')).toContain('contexto da sessão grande');
    expect(base.reasons.join(' ')).not.toContain('contexto da sessão grande');
  });

  it('muitos blocos de código reforçam a faixa 3', () => {
    const block = '```ts\nx\n```\n';
    expect(run(`ajuste ${block}${block}${block}`).reasons.join(' ')).toContain('3 blocos');
  });
});

describe('classifyHeuristic: entradas hostis', () => {
  it('aguenta 1 MB de texto sem lançar e sem demorar', () => {
    const t0 = Date.now();
    const r = run('refatore '.repeat(130_000));
    expect(r.tier).toBe(3);
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it.each([
    ['emoji', '🚀🔥 renomeie isso 😀'],
    ['CJK', '请重命名这个变量 とても難しい'],
    ['árabe RTL', 'مرحبا بالعالم'],
    ['largura zero', 're\u200bnome\u200bie'],
    ['NUL', 'renomeie\u0000 x'],
  ])('%s não quebra', (_n, text) => {
    expect(() => run(text)).not.toThrow();
  });

  it('é total: nunca lança e a confiança fica em [0,1]', () => {
    check(
      fc.property(fc.string({ unit: 'binary' }), (s) => {
        const r = run(s);
        return r.confidence >= 0 && r.confidence <= 1 && [1, 2, 3, 4].includes(r.tier);
      }),
    );
  });

  it('espaço em branco extra não muda a faixa', () => {
    check(
      fc.property(fc.constantFrom('renomeie a variavel', 'arquitetura de seguranca', 'refatore varios arquivos'), (t) => {
        return run(t).tier === run(`  ${t.replace(/ /g, '   ')}\n\n`).tier;
      }),
    );
  });
});

describe('normalize', () => {
  it('remove acentos, controle e colapsa espaços', () => {
    expect(normalize('  Ação\u0000   rápida ')).toBe('acao rapida ');
  });
});
