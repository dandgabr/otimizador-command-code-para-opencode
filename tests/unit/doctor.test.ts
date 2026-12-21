import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDoctor, summarizeStats } from '../../src/adapters/doctor.ts';
import { createHistoryStore } from '../../src/adapters/history.ts';
import { recordOnDemandSpend } from '../../src/adapters/ledger.ts';

const dirs: string[] = [];
const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ccr-doctor-'));
  dirs.push(d);
  return d;
};

const qualityFixture = readFileSync(new URL('../../data/quality-manual.json', import.meta.url), 'utf8');

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('runDoctor', () => {
  it('reporta ok para instalação saudável (offline e online)', async () => {
    const root = makeDir();
    const stateDir = join(root, 'state');
    const cfgDir = join(root, 'cfg');
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    chmodSync(stateDir, 0o700);
    mkdirSync(join(cfgDir, 'plugins'), { recursive: true });
    writeFileSync(join(cfgDir, 'plugins', 'ccr.ts'), 'export default {};\n');
    const cfgPath = join(cfgDir, 'commandcode-router.jsonc');
    writeFileSync(cfgPath, '{ "pool": ["deepseek/deepseek-v4.1-flash"] }');
    const qualityPath = join(root, 'quality.json');
    writeFileSync(qualityPath, qualityFixture);

    const fetchImpl = vi.fn((url: string) => {
      if (url.includes('/provider/v1/models')) return Promise.resolve(new Response('{}', { status: 200 }));
      if (url.includes('/billing/credits')) return Promise.resolve(new Response(JSON.stringify({ credits: { monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 } }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({ data: { status: 'active', planId: 'individual-goat' } }), { status: 200 }));
    }) as unknown as typeof fetch;

    const checks = await runDoctor({
      nodeVersion: '26.1.0',
      configPath: cfgPath,
      openCodeConfigDir: cfgDir,
      stateDir,
      qualityPath,
      online: true,
      apiKey: 'sk-CANARY-123456',
      fetchImpl,
      now: new Date('2026-12-21T12:00:00Z'),
    });
    expect(checks.every((c) => c.status === 'ok')).toBe(true);
    expect(checks.find((c) => c.name === 'quality')?.detail).toContain('CC BY 4.0');
    expect(JSON.stringify(checks)).not.toContain('sk-CANARY-123456');
  });

  it('sinaliza falhas e avisos (Node antigo, config inválida, permissão aberta, qualidade ruim, rede)', async () => {
    const root = makeDir();
    const stateDir = join(root, 'state');
    mkdirSync(stateDir, { recursive: true });
    chmodSync(stateDir, 0o755);
    const cfgPath = join(root, 'cfg.jsonc');
    writeFileSync(cfgPath, '{ invalido');
    const qualityPath = join(root, 'bad-quality.json');
    writeFileSync(qualityPath, '{ quebrado');

    const badChecks = await runDoctor({
      nodeVersion: '20.0.0',
      configPath: cfgPath,
      openCodeConfigDir: join(root, 'sem-cfg'),
      stateDir,
      qualityPath,
      online: true,
      apiKey: 'sk-CANARY-123456',
      fetchImpl: vi.fn(() => Promise.resolve(new Response('{}', { status: 503 }))),
    });
    expect(badChecks.find((c) => c.name === 'node')?.status).toBe('fail');
    expect(badChecks.find((c) => c.name === 'config')?.status).toBe('warn');
    expect(badChecks.find((c) => c.name === 'state')?.status).toBe('fail');
    expect(badChecks.find((c) => c.name === 'quality')?.status).toBe('fail');
    expect(badChecks.find((c) => c.name === 'loader')?.status).toBe('warn');
    expect(badChecks.find((c) => c.name === 'catalog')?.status).toBe('fail');

    // Estado ausente, config ausente, modelo sem fator de cota e erros de rede.
    const root2 = makeDir();
    const cfg2 = join(root2, 'c.jsonc');
    writeFileSync(cfg2, '{ "pool": ["modelo/desconhecido"] }');
    const q2 = join(root2, 'q.json');
    writeFileSync(q2, qualityFixture);
    const netFail = await runDoctor({
      nodeVersion: '26.0.0',
      configPath: cfg2,
      openCodeConfigDir: root2,
      stateDir: join(root2, 'nao-existe'),
      qualityPath: q2,
      online: true,
      apiKey: 'sk-CANARY-123456',
      fetchImpl: vi.fn(() => Promise.reject(new Error('offline'))),
    });
    expect(netFail.find((c) => c.name === 'state')?.status).toBe('warn');
    expect(netFail.find((c) => c.name === 'allowances')?.status).toBe('warn');
    expect(netFail.find((c) => c.name === 'catalog')?.status).toBe('fail');
    expect(netFail.find((c) => c.name === 'billing')?.status).toBe('fail');

    // Online usando fetch global (sem fetchImpl) e billing sem assinatura ativa (plano desconhecido).
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.includes('/provider/v1/models')) return Promise.resolve(new Response('{}', { status: 200 }));
      if (url.includes('/billing/credits')) return Promise.resolve(new Response(JSON.stringify({ credits: { monthlyCredits: 1, purchasedCredits: 0, freeCredits: 0 } }), { status: 200 }));
      return Promise.resolve(new Response('{}', { status: 404 }));
    }));
    try {
      const noPlan = await runDoctor({
        nodeVersion: '26.0.0',
        configPath: cfg2,
        openCodeConfigDir: root2,
        stateDir: join(root2, 'nao-existe'),
        qualityPath: q2,
        online: true,
        apiKey: 'sk-CANARY-123456',
      });
      expect(noPlan.find((c) => c.name === 'billing')?.detail).toContain('desconhecido');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('funciona sem arquivo de config (usa padrões)', async () => {
    const root = makeDir();
    const q = join(root, 'q.json');
    writeFileSync(q, qualityFixture);
    const checks = await runDoctor({
      nodeVersion: '26.0.0',
      configPath: join(root, 'inexistente.jsonc'),
      openCodeConfigDir: root,
      stateDir: join(root, 'state'),
      qualityPath: q,
    });
    expect(checks.find((c) => c.name === 'config')?.detail).toContain('padrões');

    // Diretório no lugar da config e qualityPath ausente, online sem apiKey.
    const cfgDir = join(root, 'dir-como-config');
    mkdirSync(cfgDir);
    const noKey = await runDoctor({
      nodeVersion: '26.0.0',
      configPath: cfgDir,
      openCodeConfigDir: root,
      stateDir: join(root, 'state'),
      qualityPath: join(root, 'ausente.json'),
      online: true,
      fetchImpl: vi.fn(() => Promise.resolve(new Response('{}', { status: 200 }))),
    });
    expect(noKey.find((c) => c.name === 'quality')?.status).toBe('fail');
    expect(noKey.find((c) => c.name === 'billing')).toBeUndefined();

    // Symlink quebrado em stateDir falha (não aparece como "ainda não criado").
    const brokenState = join(root, 'broken-state');
    symlinkSync(join(root, 'nao-existe-mesmo'), brokenState);
    const broken = await runDoctor({
      nodeVersion: '26.0.0',
      configPath: join(root, 'inexistente.jsonc'),
      openCodeConfigDir: root,
      stateDir: brokenState,
      qualityPath: q,
    });
    expect(broken.find((c) => c.name === 'state')?.status).toBe('fail');

    // Erro diferente de ENOENT (ENOTDIR quando pai de stateDir é arquivo regular).
    const fileParent = join(root, 'arquivo-regular');
    writeFileSync(fileParent, 'x');
    const enotdir = await runDoctor({
      nodeVersion: '26.0.0',
      configPath: join(root, 'inexistente.jsonc'),
      openCodeConfigDir: root,
      stateDir: join(fileParent, 'filho'),
      qualityPath: q,
    });
    expect(enotdir.find((c) => c.name === 'state')?.status).toBe('fail');

    // Qualidade sem campo `source` não atribui Chatbot Arena.
    const qNoSource = join(root, 'q-no-source.json');
    const parsedQ = JSON.parse(qualityFixture) as Record<string, unknown>;
    delete parsedQ.source;
    writeFileSync(qNoSource, JSON.stringify(parsedQ));
    const noSource = await runDoctor({
      nodeVersion: '26.0.0',
      configPath: join(root, 'inexistente.jsonc'),
      openCodeConfigDir: root,
      stateDir: join(root, 'state'),
      qualityPath: qNoSource,
    });
    expect(noSource.find((c) => c.name === 'quality')?.detail).not.toContain('Arena');
  });
});

describe('summarizeStats', () => {
  it('resume decisões, gasto do dia e histórico descartando linhas corrompidas', () => {
    const dir = makeDir();
    const now = new Date(2026, 11, 21, 12, 0, 0);
    writeFileSync(
      join(dir, 'decisions.jsonl'),
      [
        JSON.stringify({ modelId: 'm1', tier: 2 }),
        JSON.stringify({ modelId: 'm1', tier: 2 }),
        JSON.stringify({ modelId: 'm2', tier: 3 }),
        '{ quebrado',
        'null',
        '',
        JSON.stringify({ outro: true }),
      ].join('\n'),
    );
    recordOnDemandSpend(dir, 1.25, now);
    const hist = createHistoryStore(dir);
    hist.record('m1', 'bug', true);
    hist.record('m1', 'bug', false);
    const stats = summarizeStats(dir, now);
    expect(stats.decisions).toBe(4);
    expect(stats.models).toEqual({ m1: 2, m2: 1 });
    expect(stats.tiers).toEqual({ 2: 2, 3: 1 });
    expect(stats.todaySpentUsd).toBeCloseTo(1.25, 10);
    expect(stats.historyTrials).toBe(2);
    expect(stats.historySuccesses).toBe(1);
  });

  it('suporta diretório vazio e histórico JSON corrompido', () => {
    const dir = makeDir();
    expect(summarizeStats(dir)).toMatchObject({ decisions: 0, todaySpentUsd: 0, historyTrials: 0 });
    writeFileSync(join(dir, 'quality-history.json'), '{ quebrado');
    expect(summarizeStats(dir).historyTrials).toBe(0);
    // Entrada com categoria inválida é ignorada pelo HistoryStore.
    writeFileSync(join(dir, 'quality-history.json'), JSON.stringify({ m1: { invalida: { successes: 1, trials: 1 } } }));
    expect(summarizeStats(dir).historyTrials).toBe(0);
  });
});
