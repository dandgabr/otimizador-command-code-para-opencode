import { describe, expect, it, vi } from 'vitest';
import { ARENA_ATTRIBUTION, fetchArenaScores, fetchArtificialAnalysisScores, mergeBenchmarks } from '../../src/adapters/benchmarks/refresh.ts';

const jsonRes = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

describe('fetchArenaScores', () => {
  it('lê e valida pontuações da Arena', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(jsonRes([{ model: 'm1', rating: 1300 }, { model: 'm2', rating: 1200 }]))) as unknown as typeof fetch;
    expect(await fetchArenaScores({ fetchImpl, timeoutMs: 1000 })).toEqual([
      { modelId: 'm1', elo: 1300 },
      { modelId: 'm2', elo: 1200 },
    ]);
  });

  it('usa fetch global quando fetchImpl é omitido', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonRes([{ model: 'm1', rating: 1200 }]))));
    try {
      expect(await fetchArenaScores()).toEqual([{ modelId: 'm1', elo: 1200 }]);
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonRes({ data: [{ slug: 'm1', evaluations: { artificial_analysis_intelligence_index: 50 } }] }))));
      expect(await fetchArtificialAnalysisScores({ apiKey: 'sk-CANARY-123456' })).toEqual([{ modelId: 'm1', intelligenceIndex: 50 }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retorna lista vazia em HTTP não-OK, formato inválido ou erro de rede', async () => {
    expect(await fetchArenaScores({ fetchImpl: vi.fn(() => Promise.resolve(jsonRes({}, 503))) as unknown as typeof fetch })).toEqual([]);
    expect(await fetchArenaScores({ fetchImpl: vi.fn(() => Promise.resolve(jsonRes({ ruim: true }))) as unknown as typeof fetch })).toEqual([]);
    expect(await fetchArenaScores({ fetchImpl: vi.fn(() => Promise.reject(new Error('offline'))) as unknown as typeof fetch })).toEqual([]);
  });
});

describe('fetchArtificialAnalysisScores', () => {
  it('sem chave retorna vazio sem chamar fetch', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await fetchArtificialAnalysisScores({ apiKey: undefined, fetchImpl })).toEqual([]);
    expect(await fetchArtificialAnalysisScores({ apiKey: '', fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('envia chave, lê índice de inteligência e ignora itens sem avaliação', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(jsonRes({
      data: [
        { slug: 'm1', evaluations: { artificial_analysis_intelligence_index: 80 } },
        { slug: 'm2', evaluations: {} },
      ],
    }))) as unknown as typeof fetch;
    expect(await fetchArtificialAnalysisScores({ apiKey: 'sk-CANARY-123456', fetchImpl, timeoutMs: 1000 })).toEqual([
      { modelId: 'm1', intelligenceIndex: 80 },
    ]);
  });

  it('retorna vazio em erro HTTP, schema inválido ou exceção', async () => {
    expect(await fetchArtificialAnalysisScores({ apiKey: 'sk-CANARY-123456', fetchImpl: vi.fn(() => Promise.resolve(jsonRes({}, 401))) })).toEqual([]);
    expect(await fetchArtificialAnalysisScores({ apiKey: 'sk-CANARY-123456', fetchImpl: vi.fn(() => Promise.resolve(jsonRes({}))) })).toEqual([]);
    expect(await fetchArtificialAnalysisScores({ apiKey: 'sk-CANARY-123456', fetchImpl: vi.fn(() => Promise.reject(new Error('rede'))) })).toEqual([]);
  });
});

describe('mergeBenchmarks', () => {
  it('combina Arena e AA, imputa por regressão linear, preserva métricas curadas e atribuição CC BY 4.0', () => {
    const existing = {
      asOf: '2026-12-17',
      models: {
        m1: {
          seguranca: { score: 0.77, metrics: ['cyber', 'aa'], imputed: false },
          bug: null,
        },
        sem_dados: { bug: { score: 0.4, metrics: ['aa'], imputed: false } },
      },
    };
    const merged = mergeBenchmarks({
      existing,
      arena: [
        { modelId: 'm1', elo: 1300 },
        { modelId: 'm2', elo: 1200 },
        { modelId: 'so_arena', elo: 1250 },
        { modelId: 'm3', elo: 1100 }, // lista par exercita mediana média
      ],
      aa: [
        { modelId: 'm1', intelligenceIndex: 90 },
        { modelId: 'm2', intelligenceIndex: 70 },
        { modelId: 'so_aa', intelligenceIndex: 80 },
      ],
      asOf: '2026-12-21',
    });
    expect(merged.asOf).toBe('2026-12-21');
    expect(merged.source).toBe(ARENA_ATTRIBUTION);
    expect(merged.models['m1']?.['seguranca']).toEqual({ score: 0.77, metrics: ['cyber', 'aa'], imputed: false });
    expect(merged.models['m1']?.['bug']?.imputed).toBe(false);
    expect(merged.models['so_arena']?.['bug']?.imputed).toBe(true);
    expect(merged.models['so_aa']?.['bug']?.metrics).toEqual(['aa']);
    expect(merged.models['sem_dados']?.['bug']).toEqual({ score: 0.4, metrics: ['aa'], imputed: false });
  });

  it('funciona mesmo com listas vazias ou menos de 2 pontos em comum', () => {
    const existing = { asOf: '2026-12-17', models: {} };
    const merged = mergeBenchmarks({ existing, arena: [{ modelId: 'm1', elo: 1200 }], aa: [], asOf: '2026-12-21' });
    expect(merged.models['m1']?.['geracao']?.imputed).toBe(false);
    const empty = mergeBenchmarks({ existing, arena: [], aa: [], asOf: '2026-12-21' });
    expect(empty.models).toEqual({});
  });
});
