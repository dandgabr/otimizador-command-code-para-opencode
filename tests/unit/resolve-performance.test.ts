import { describe, expect, it, vi } from 'vitest';
import { afterEach } from 'vitest';
import { make, route } from './engine-harness.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

const percentile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
const activeTimers = (): number => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;

describe('Engine.resolve em tarefa já decidida: desempenho e ausência de I/O', () => {
  const N = 10_000;

  async function prepare(): Promise<ReturnType<typeof make>> {
    const h = make();
    h.engine.onPrompt({ sessionID: 's1', text: 'implemente a função de paginação em src/page.ts', isSubagent: false });
    await h.engine.resolve(route('s1')); // primeira chamada decide e grava; as demais só leem
    return h;
  }

  it('não faz I/O: nenhum fetch, nenhuma chamada ao classificador, nenhum timer, uma única decisão', async () => {
    const net = vi.fn(() => Promise.reject(new Error('rede proibida')));
    vi.stubGlobal('fetch', net);
    const h = await prepare();
    const timersBefore = activeTimers();
    for (let i = 0; i < N; i++) await h.engine.resolve(route('s1'));
    expect(net).not.toHaveBeenCalled();
    expect(h.classify).not.toHaveBeenCalled();
    expect(h.decisions).toHaveLength(1);
    expect(activeTimers()).toBe(timersBefore);
  });

  it('p99 abaixo de 2 ms em 10 mil chamadas (tolerante: melhor de 3 tentativas)', async () => {
    const h = await prepare();
    for (let i = 0; i < 500; i++) await h.engine.resolve(route('s1')); // aquecimento do JIT
    const p99s: number[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const times: number[] = [];
      for (let i = 0; i < N; i++) {
        const t0 = performance.now();
        await h.engine.resolve(route('s1'));
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      p99s.push(percentile(times, 0.99));
      if ((p99s.at(-1) ?? Infinity) < 2) break;
    }
    expect(Math.min(...p99s)).toBeLessThan(2);
  });

  it('a latência não cresce com muitas sessões ativas (200 sessões, mesma ordem de grandeza)', async () => {
    const h = make();
    for (let i = 0; i < 200; i++) {
      h.engine.onPrompt({ sessionID: `s${String(i)}`, text: 'implemente a função de paginação', isSubagent: false });
      await h.engine.resolve(route(`s${String(i)}`));
    }
    const times: number[] = [];
    for (let i = 0; i < 2000; i++) {
      const t0 = performance.now();
      await h.engine.resolve(route(`s${String(i % 200)}`));
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(percentile(times, 0.99)).toBeLessThan(5);
  });
});
