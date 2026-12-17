import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decideBoundary } from '../../src/core/complexity/boundary.ts';
import { classifyHeuristic } from '../../src/core/complexity/heuristics.ts';
import { fitLinear } from '../../src/core/quality.ts';
import { selectModel } from '../../src/core/selector.ts';
import { check, DEEPSEEK, SONNET, utc } from './helpers.ts';

describe('heurística: sinais estruturais (arquivos, blocos de código, contexto)', () => {
  const files = (n: number): string => Array.from({ length: n }, (_, i) => `src/mod${String(i)}.ts`).join(' ');

  it('6 ou mais arquivos distintos empurram para as faixas 3 e 4 (empate vence a faixa maior)', () => {
    const r = classifyHeuristic({ text: `altere ${files(6)}` });
    expect(r.reasons).toContain('6 arquivos citados');
    expect(r.tier).toBe(4);
  });

  it('de 3 a 5 arquivos sugerem a faixa 3, com o motivo registrado', () => {
    for (const n of [3, 5]) {
      const r = classifyHeuristic({ text: `altere ${files(n)}` });
      expect(r.reasons).toContain(`${String(n)} arquivos citados`);
      expect(r.tier).toBe(3);
    }
  });

  it('2 arquivos não contam; o mesmo arquivo repetido (e com caixa diferente) conta uma vez', () => {
    expect(classifyHeuristic({ text: `veja ${files(2)}` }).reasons.join()).not.toContain('arquivos citados');
    expect(classifyHeuristic({ text: 'a.ts A.TS a.ts b.ts' }).reasons.join()).not.toContain('arquivos citados');
  });

  it('3 blocos de código somam à faixa 3', () => {
    const block = '```\ncódigo\n```\n';
    const r = classifyHeuristic({ text: `veja ${block.repeat(3)}` });
    expect(r.reasons).toContain('3 blocos de código');
    expect(classifyHeuristic({ text: `veja ${block.repeat(2)}` }).reasons.join()).not.toContain('blocos');
  });

  it('contexto da sessão acima de 150k tokens soma à faixa 3 (150000 exatos não)', () => {
    expect(classifyHeuristic({ text: 'x', sessionContextTokens: 150_001 }).reasons).toContain('contexto da sessão grande');
    expect(classifyHeuristic({ text: 'x', sessionContextTokens: 150_000 }).reasons).not.toContain('contexto da sessão grande');
  });

  it('o agente plan força indícios de planejamento e faixa 3', () => {
    const r = classifyHeuristic({ text: 'faça algo', agent: 'plan' });
    expect(r.tier).toBe(3);
    expect(r.category).toBe('planejamento');
    expect(r.reasons).toContain('agente de planejamento');
  });

  it('texto vazio: faixa 2, confiança baixa e motivo explícito', () => {
    expect(classifyHeuristic({ text: '' })).toMatchObject({ tier: 2, confidence: 0.2, reasons: ['sem indícios claros'] });
  });

  it('é total e a confiança fica em [0,1] para qualquer texto', () => {
    check(fc.property(fc.string({ unit: 'binary', maxLength: 300 }), fc.option(fc.constantFrom('plan', 'build'), { nil: undefined }), (text, agent) => {
      const r = classifyHeuristic({ text, ...(agent === undefined ? {} : { agent }) });
      return r.confidence >= 0 && r.confidence <= 1 && r.tier >= 1 && r.tier <= 4;
    }));
  });
});

describe('fronteira de tarefa: arquivo citado que não é da tarefa atual', () => {
  const base = { isFirstMessage: false, isSubagent: false, previousFiles: new Set(['src/a.ts']), previousText: 'ajuste o parser do arquivo src/a.ts para aceitar vírgula final' };

  it('citar outro arquivo não prende à tarefa: cai na similaridade', () => {
    const d = decideBoundary({ ...base, text: 'configure o pipeline de deploy em infra/deploy.yaml com cache de dependências do projeto' });
    expect(d.reason).toMatch(/similaridade/);
  });

  it('citar um arquivo da tarefa atual mantém a tarefa, mesmo com texto sem relação', () => {
    const d = decideBoundary({ ...base, text: 'mudando completamente de ideia: o que acha de renomear src/a.ts para outra coisa totalmente diferente' });
    expect(d).toEqual({ isNewTask: false, reason: 'cita arquivo da tarefa atual' });
  });
});

describe('fitLinear: entradas degeneradas', () => {
  it('listas vazias dão a reta neutra (0,5)', () => {
    expect(fitLinear([], [])).toEqual({ a: 0.5, b: 0 });
    expect(fitLinear([1, 2], [])).toEqual({ a: 0.5, b: 0 });
  });

  it('usa só o prefixo comum quando os tamanhos diferem', () => {
    const f = fitLinear([0, 1, 2, 99], [1, 3, 5]);
    expect(f.a).toBeCloseTo(1, 10);
    expect(f.b).toBeCloseTo(2, 10);
  });

  it('x constante cai na média de y', () => {
    expect(fitLinear([2, 2, 2], [1, 2, 3])).toEqual({ a: 2, b: 0 });
  });
});

describe('selectModel: candidato cujo custo não pode ser calculado', () => {
  it('é descartado em silêncio e não impede a escolha dos demais', () => {
    const broken = { ...SONNET, id: 'quebrado', creditFactor: 0 };
    const noBand = { ...SONNET, id: 'sem-faixa', priceBands: [] };
    const sel = selectModel({
      tier: 1,
      profile: 'equilibrio',
      candidates: [
        { model: broken, quality: 1 },
        { model: noBand, quality: 1 },
        { model: DEEPSEEK, quality: 0.5 },
      ],
      usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
      at: utc('2026-12-19T12:00:00Z'),
      pressure: { multiplier: 1, excluded: false },
      allowOnDemand: false,
      excludeIds: new Set(),
      contextTokens: 1000,
    });
    expect(sel?.modelId).toBe('deepseek/deepseek-v4.1-flash');
  });

  it('se todos falham, usa o modelo seguro mesmo sem conseguir estimar o custo', () => {
    const broken = { ...SONNET, id: 'seguro', creditFactor: 0 };
    const sel = selectModel({
      tier: 2,
      profile: 'equilibrio',
      candidates: [{ model: broken, quality: 1 }],
      usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
      at: utc('2026-12-19T12:00:00Z'),
      pressure: { multiplier: 1, excluded: false },
      allowOnDemand: false,
      excludeIds: new Set(),
      contextTokens: 1000,
      safeFallbackId: 'seguro',
    });
    expect(sel).toMatchObject({ modelId: 'seguro', usedFallback: true });
    expect(sel?.usd).toBeGreaterThanOrEqual(0);
  });
});
