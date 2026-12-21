import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../src/cli/ccr.ts';

const dirs: string[] = [];
const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ccr-cli-'));
  dirs.push(d);
  return d;
};

const makeIo = (env: Record<string, string | undefined>, repoRoot: string, fetchImpl?: typeof fetch) => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (line: string) => { out.push(line); },
      err: (line: string) => { err.push(line); },
      env,
      repoRoot,
      ...(fetchImpl === undefined ? {} : { fetchImpl }),
    },
  };
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('CLI ccr', () => {
  it('help e comando desconhecido', async () => {
    const root = makeDir();
    const h = makeIo({}, root);
    expect(await runCli(['help'], h.io)).toBe(0);
    expect(h.out.join('\n')).toContain('uso: ccr');

    const bad = makeIo({}, root);
    expect(await runCli(['inexistente'], bad.io)).toBe(1);
    expect(bad.err.join('\n')).toContain('comando desconhecido');
  });

  it('install, doctor, stats e uninstall em diretórios isolados', async () => {
    const repo = makeDir();
    mkdirSync(join(repo, 'src', 'plugin'), { recursive: true });
    mkdirSync(join(repo, 'data'), { recursive: true });
    writeFileSync(join(repo, 'src', 'plugin', 'index.ts'), 'export default {};\n');
    writeFileSync(join(repo, 'src', 'plugin', 'tui.ts'), 'export default {};\n');
    writeFileSync(join(repo, 'data', 'quality-manual.json'), readFileSync(new URL('../../data/quality-manual.json', import.meta.url), 'utf8'));
    writeFileSync(join(repo, 'package.json'), '{}');

    const cfg = makeDir();
    const state = makeDir();
    const env = { XDG_CONFIG_HOME: cfg, XDG_STATE_HOME: state };

    const inst = makeIo(env, repo);
    expect(await runCli(['install', '--tui', '--config-dir', join(cfg, 'opencode')], inst.io)).toBe(0);

    const doc = makeIo(env, repo);
    expect(await runCli(['doctor'], doc.io)).toBe(0);
    expect(doc.out.join('\n')).toContain('quality');

    const st = makeIo(env, repo);
    expect(await runCli(['stats'], st.io)).toBe(0);
    expect(st.out.join('\n')).toContain('decisões: 0');

    const un = makeIo(env, repo);
    expect(await runCli(['uninstall', '--config-dir', join(cfg, 'opencode')], un.io)).toBe(0);
    expect(await runCli(['uninstall', '--config-dir', join(cfg, 'opencode')], un.io)).toBe(0);
  });

  it('refresh-benchmarks atualiza com --dry-run e grava sem --dry-run', async () => {
    const repo = makeDir();
    mkdirSync(join(repo, 'data'), { recursive: true });
    const qPath = join(repo, 'data', 'quality-manual.json');
    writeFileSync(qPath, JSON.stringify({ asOf: '2026-12-17', models: {} }));
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(JSON.stringify([{ model: 'm1', rating: 1250 }]), { status: 200 }))) as unknown as typeof fetch;

    const dry = makeIo({}, repo, fetchImpl);
    expect(await runCli(['refresh-benchmarks', '--dry-run'], dry.io)).toBe(0);
    expect(JSON.parse(readFileSync(qPath, 'utf8'))).toEqual({ asOf: '2026-12-17', models: {} });

    const real = makeIo({}, repo, fetchImpl);
    expect(await runCli(['refresh-benchmarks'], real.io)).toBe(0);
    expect((JSON.parse(readFileSync(qPath, 'utf8')) as { models: Record<string, unknown> }).models).toHaveProperty('m1');

    // Quando nenhuma fonte responde, retorna erro e não altera o arquivo.
    const emptyFetch = vi.fn(() => Promise.resolve(new Response('{}', { status: 503 }))) as unknown as typeof fetch;
    const prev = readFileSync(qPath, 'utf8');
    const failed = makeIo({}, repo, emptyFetch);
    expect(await runCli(['refresh-benchmarks'], failed.io)).toBe(1);
    expect(readFileSync(qPath, 'utf8')).toBe(prev);

    // Flag --config-dir sem valor retorna erro claro.
    const badFlag = makeIo({}, repo);
    expect(await runCli(['install', '--config-dir'], badFlag.io)).toBe(1);
    expect(badFlag.err.join('\n')).toContain('exige um valor');
  });
});
