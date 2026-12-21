import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { QualityLookup } from '../../src/adapters/benchmarks/manual.ts';
import { createHistoryStore, HISTORY_FILE, wrapQualityWithHistory } from '../../src/adapters/history.ts';

const dirs: string[] = [];
const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ccr-history-'));
  dirs.push(d);
  return d;
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('createHistoryStore', () => {
  it('registra sucessos e falhas, persiste em 0600 e recarrega em nova instância', () => {
    const dir = makeDir();
    const store = createHistoryStore(dir);
    expect(store.get('m1', 'bug')).toBeUndefined();
    store.record('m1', 'bug', true);
    store.record('m1', 'bug', false);
    store.record('m1', 'bug', true);
    expect(store.get('m1', 'bug')).toEqual({ successes: 2, trials: 3 });
    expect(statSync(join(dir, HISTORY_FILE)).mode & 0o777).toBe(0o600);

    const reloaded = createHistoryStore(dir);
    expect(reloaded.get('m1', 'bug')).toEqual({ successes: 2, trials: 3 });
  });

  it('funciona apenas em memória quando dir é undefined e ignora erro de disco', () => {
    const mem = createHistoryStore(undefined);
    mem.record('m1', 'geracao', true);
    expect(mem.get('m1', 'geracao')).toEqual({ successes: 1, trials: 1 });

    const missing = join(makeDir(), 'sem-pai');
    const broken = createHistoryStore(missing);
    broken.record('m1', 'geracao', false);
    expect(broken.get('m1', 'geracao')).toEqual({ successes: 0, trials: 1 });
  });

  it('descarta entradas inválidas, corrompidas, symlinks e diretórios sem sobrescrever o arquivo', () => {
    const dir = makeDir();
    const p = join(dir, HISTORY_FILE);
    writeFileSync(p, '{ invalido');
    const bad = createHistoryStore(dir);
    expect(bad.get('m1', 'bug')).toBeUndefined();
    bad.record('m1', 'bug', true);
    expect(bad.get('m1', 'bug')).toEqual({ successes: 1, trials: 1 });
    expect(readFileSync(p, 'utf8')).toBe('{ invalido');

    writeFileSync(p, JSON.stringify({ m1: { bug: { successes: -1, trials: 1 } } }));
    const badSchema = createHistoryStore(dir);
    expect(badSchema.get('m1', 'bug')).toBeUndefined();
    badSchema.record('m1', 'bug', true);
    expect(JSON.parse(readFileSync(p, 'utf8'))).toEqual({ m1: { bug: { successes: -1, trials: 1 } } });

    // successes > trials e categorias desconhecidas são ignorados; modelo sem entradas válidas é omitido.
    writeFileSync(p, JSON.stringify({
      m1: { bug: { successes: 5, trials: 2 }, inexistente: { successes: 1, trials: 1 } },
      m2: { bug: { successes: 1, trials: 2 } },
    }));
    const partial = createHistoryStore(dir);
    expect(partial.get('m1', 'bug')).toBeUndefined();
    expect(partial.get('m2', 'bug')).toEqual({ successes: 1, trials: 2 });

    // Chave "__proto__" não polui protótipo nem sobrevive à validação do Zod na recarga.
    const protoDir = makeDir();
    createHistoryStore(protoDir).record('__proto__', 'bug', true);
    expect(({} as Record<string, unknown>)['bug']).toBeUndefined();
    expect(createHistoryStore(protoDir).get('__proto__', 'bug')).toBeUndefined();

    const dir2 = makeDir();
    const target = join(dir2, 'alvo.json');
    writeFileSync(target, JSON.stringify({ m1: { bug: { successes: 1, trials: 1 } } }));
    symlinkSync(target, join(dir2, HISTORY_FILE));
    const sym = createHistoryStore(dir2);
    expect(sym.get('m1', 'bug')).toBeUndefined();
    sym.record('m1', 'bug', true);
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ m1: { bug: { successes: 1, trials: 1 } } });

    const dir3 = makeDir();
    mkdirSync(join(dir3, HISTORY_FILE));
    expect(createHistoryStore(dir3).get('m1', 'bug')).toBeUndefined();

    // Verifica que o conteúdo em disco não guarda nada além de contadores numéricos.
    const dir4 = makeDir();
    createHistoryStore(dir4).record('m1', 'testes', true);
    expect(JSON.parse(readFileSync(join(dir4, HISTORY_FILE), 'utf8'))).toEqual({ m1: { testes: { successes: 1, trials: 1 } } });
  });
});

describe('wrapQualityWithHistory', () => {
  const base: QualityLookup = {
    asOf: '2026-12-17',
    get: () => ({ score: 0.5, imputed: true }),
  };

  it('mantém a nota original sem histórico ou abaixo do mínimo e ajusta a partir de minTrials', () => {
    const store = createHistoryStore(undefined);
    const wrapped = wrapQualityWithHistory(base, store);
    expect(wrapped.asOf).toBe('2026-12-17');
    expect(wrapped.get('m1', 'bug')).toEqual({ score: 0.5, imputed: true });

    for (let i = 0; i < 9; i++) store.record('m1', 'bug', true);
    expect(wrapped.get('m1', 'bug')).toEqual({ score: 0.5, imputed: true });

    store.record('m1', 'bug', true); // 10/10 = 1.0 -> +0.20 sobre baseline 0.75
    expect(wrapped.get('m1', 'bug').score).toBeCloseTo(0.6, 10);
    expect(wrapped.get('m1', 'bug').imputed).toBe(true);
    expect(wrapped.source).toBeUndefined();

    const withSource = wrapQualityWithHistory({ ...base, source: 'Arena (CC-BY-4.0)' }, store);
    expect(withSource.source).toBe('Arena (CC-BY-4.0)');
  });
});
