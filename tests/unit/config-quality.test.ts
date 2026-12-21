import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createQualityLookup, IMPUTATION_DISCOUNT, UNKNOWN_MODEL_SCORE } from '../../src/adapters/benchmarks/manual.ts';
import { DEFAULT_CONFIG, loadConfig } from '../../src/adapters/config.ts';
import { CATEGORIES } from '../../src/core/types.ts';

describe('loadConfig', () => {
  it('ausente ou vazio usa os padrões, sem aviso, com on-demand desligado', () => {
    for (const t of [undefined, '', '   \n']) {
      const r = loadConfig(t);
      expect(r.config).toEqual(DEFAULT_CONFIG);
      expect(r.warnings).toEqual([]);
    }
    expect(DEFAULT_CONFIG.onDemand).toBe('never');
    expect(DEFAULT_CONFIG.dailyOnDemandCapUsd).toBe(0);
    expect(DEFAULT_CONFIG.telemetry.logPrompts).toBe(false);
  });

  it('aceita JSONC com comentários e vírgula final', () => {
    const r = loadConfig(`{
      // gasto
      "onDemand": "confirm", "dailyOnDemandCapUsd": 2,
      "allowanceOverrides": { "claude-sonnet-5-5": 15 },
      /* perfil */ "profile": "economia",
    }`);
    expect(r.warnings).toEqual([]);
    expect(r.config).toMatchObject({ onDemand: 'confirm', dailyOnDemandCapUsd: 2, profile: 'economia', allowanceOverrides: { 'claude-sonnet-5-5': 15 } });
  });

  it.each([
    ['JSONC quebrado', '{ "onDemand": '],
    ['valor inválido', '{"onDemand":"always"}'],
    ['teto negativo', '{"onDemand":"auto","dailyOnDemandCapUsd":-1}'],
    ['chave desconhecida', '{"onDemandd":"auto"}'],
    ['logPrompts true é proibido', '{"telemetry":{"logPrompts":true}}'],
    ['limiar fora da faixa', '{"classifier":{"confidenceThreshold":2}}'],
    ['cota sobrescrita não positiva', '{"allowanceOverrides":{"m":0}}'],
    ['cota sobrescrita subnormal', '{"allowanceOverrides":{"m":0.001}}'],
    ['não é objeto', '[1,2]'],
  ])('%s: cai em TODOS os padrões (on-demand never) com aviso', (_n, text) => {
    const r = loadConfig(text);
    expect(r.config).toEqual(DEFAULT_CONFIG);
    expect(r.config.onDemand).toBe('never');
    expect(r.warnings).toHaveLength(1);
  });

  it('um valor inválido de gasto não vaza o on-demand de um arquivo parcialmente bom', () => {
    expect(loadConfig('{"onDemand":"auto","dailyOnDemandCapUsd":"muito"}').config.onDemand).toBe('never');
  });
});

describe('qualidade manual', () => {
  const json: unknown = JSON.parse(readFileSync(new URL('../../data/quality-manual.json', import.meta.url), 'utf8'));
  const q = createQualityLookup(json);

  it('todas as notas ficam em [0,1] para todos os modelos e categorias', () => {
    const models = Object.keys((json as { models: Record<string, unknown> }).models);
    expect(models.length).toBeGreaterThanOrEqual(10);
    for (const m of models) {
      for (const c of CATEGORIES) {
        const s = q.get(m, c).score;
        expect(s, `${m}/${c}`).toBeGreaterThanOrEqual(0);
        expect(s, `${m}/${c}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('reflete as conclusões do levantamento: Sonnet bem acima de DeepSeek e Haiku em refatoração', () => {
    expect(q.get('claude-sonnet-5-5', 'refatoracao').score).toBeGreaterThan(q.get('deepseek/deepseek-v4.1-flash', 'refatoracao').score + 0.3);
    expect(q.get('claude-sonnet-5-5', 'refatoracao').score).toBeGreaterThan(q.get('claude-haiku-5-5', 'refatoracao').score + 0.3);
    expect(q.get('claude-opus-5-5', 'planejamento').score).toBeGreaterThan(q.get('claude-sonnet-5-5', 'planejamento').score);
  });

  it('categoria sem dado é imputada pela média das outras com desconto', () => {
    const r = q.get('zai-org/GLM-5.3', 'mecanica');
    expect(r.imputed).toBe(true);
    expect(r.score).toBeGreaterThan(0);
    expect(r.score).toBeLessThan(0.5 / IMPUTATION_DISCOUNT);
  });

  it('modelo desconhecido recebe a nota conservadora e fica marcado como imputado', () => {
    expect(q.get('nao/existe', 'bug')).toEqual({ score: UNKNOWN_MODEL_SCORE, imputed: true });
  });

  it('tabela sem nenhuma categoria preenchida cai na nota conservadora', () => {
    const empty = createQualityLookup({ asOf: '2026-01-01', models: { x: Object.fromEntries(CATEGORIES.map((c) => [c, null])) } });
    expect(empty.get('x', 'bug').score).toBe(UNKNOWN_MODEL_SCORE);
    expect(empty.source).toBeUndefined();
    expect(q.source).toContain('Arena');
  });

  it('arquivo mal formado é rejeitado', () => {
    expect(() => createQualityLookup({ models: {} })).toThrow();
    expect(() => createQualityLookup({ asOf: 'x', models: { m: { bug: { score: 2, metrics: [], imputed: false } } } })).toThrow();
  });
});
