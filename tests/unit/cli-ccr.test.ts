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

  it('calibrate audita cotas do plano e sonda monthlyCredits sem vazar a chave', async () => {
    const repo = makeDir();
    const cfg = makeDir();
    mkdirSync(join(cfg, 'opencode'), { recursive: true });
    writeFileSync(join(cfg, 'opencode', 'commandcode-router.jsonc'), '{ "allowanceOverrides": { "modelo/novo": 25 } }');
    const catalog = {
      data: [
        { id: 'claude-sonnet-5-5', minimumPlan: 'individual-goat', context_length: 100000, pricing: { inputCost: 1, outputCost: 2 } },
        { id: 'modelo/novo', minimumPlan: 'individual-goat', context_length: 100000, pricing: { inputCost: 1, outputCost: 2 } },
        { id: 'modelo/sem-cota', minimumPlan: 'individual-goat', context_length: 100000, pricing: { inputCost: 1, outputCost: 2 } },
      ],
    };
    const fetchImpl = vi.fn((url: string) => {
      if (url.includes('/provider/v1/models')) return Promise.resolve(new Response(JSON.stringify(catalog), { status: 200 }));
      if (url.includes('/billing/credits')) return Promise.resolve(new Response(JSON.stringify({ credits: { monthlyCredits: 42, purchasedCredits: 0, freeCredits: 0 } }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({ data: { status: 'active', planId: 'individual-goat' } }), { status: 200 }));
    }) as unknown as typeof fetch;

    const ok = makeIo({ XDG_CONFIG_HOME: cfg, CMD_API_KEY: 'sk-CANARY-CALIBRATE' }, repo, fetchImpl);
    expect(await runCli(['calibrate'], ok.io)).toBe(0);
    const out = ok.out.join('\n');
    expect(out).toContain('plano: individual-goat');
    expect(out).toContain('monthlyCredits: 42');
    expect(out).toContain('modelo/sem-cota');
    expect(out).not.toContain('modelo/novo');
    expect(out).not.toContain('sk-CANARY-CALIBRATE');

    // Modo sonda com duas leituras usa probeBillingSemantics.
    const probeRes = makeIo({ XDG_CONFIG_HOME: cfg, CMD_API_KEY: 'sk-CANARY-CALIBRATE' }, repo, fetchImpl);
    expect(await runCli(['calibrate', '--before-credits', '52', '--model', 'claude-sonnet-5-5', '--usd', '1'], probeRes.io)).toBe(0);
    expect(probeRes.out.join('\n')).toContain('semântica: remaining');
    expect(probeRes.out.join('\n')).toContain('cota implícita US$/100 créd.: 10.00');

    // Config inválida gera aviso em stderr.
    const badCfg = makeDir();
    mkdirSync(join(badCfg, 'opencode'), { recursive: true });
    writeFileSync(join(badCfg, 'opencode', 'commandcode-router.jsonc'), '{ quebrado');
    const warnRes = makeIo({ XDG_CONFIG_HOME: badCfg }, repo, fetchImpl);
    expect(await runCli(['calibrate'], warnRes.io)).toBe(0);
    expect(warnRes.err.join('\n')).toContain('JSONC inválido');

    // Quando billing falha e catálogo retorna 503.
    const failing = vi.fn(() => Promise.resolve(new Response('{}', { status: 503 }))) as unknown as typeof fetch;
    const failRes = makeIo({ XDG_CONFIG_HOME: cfg, CMD_API_KEY: 'sk-CANARY-CALIBRATE' }, repo, failing);
    expect(await runCli(['calibrate', '--plan', 'individual-pro'], failRes.io)).toBe(1);
    expect(failRes.err.join('\n')).not.toContain('sk-CANARY-CALIBRATE');
    expect(failRes.err.join('\n')).toContain('individual-goat');
  });
});
