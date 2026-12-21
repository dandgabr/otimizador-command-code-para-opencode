import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANARY, fakeCtx, fakeEditor, fakeFetch, flush, jsonResponse, type CtxOptions, type FakeModel, type FetchPlan } from './plugin-harness.ts';

const sys = vi.hoisted(() => ({ failQuality: false, home: undefined as string | undefined }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    readFileSync: ((path: unknown, ...rest: unknown[]) => {
      if (sys.failQuality && String(path).endsWith('quality-manual.json')) throw new Error('ENOENT simulado');
      return (actual.readFileSync as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof actual.readFileSync,
  };
});
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: (): string => sys.home ?? actual.homedir() };
});

const FAKE_TIMER = { unref: () => FAKE_TIMER, ref: () => FAKE_TIMER };
const SAT_NOON = '2026-12-19T12:00:00Z';

let tmp: string;
let configFile: string;
let stateDir: string;
let tick: (() => void) | undefined;
let cleared: unknown[];

beforeEach(() => {
  sys.failQuality = false;
  sys.home = undefined;
  tmp = mkdtempSync(join(tmpdir(), 'ccr-plugin-'));
  configFile = join(tmp, 'config', 'opencode', 'commandcode-router.jsonc');
  stateDir = join(tmp, 'state', 'commandcode-router');
  vi.stubEnv('XDG_CONFIG_HOME', join(tmp, 'config'));
  vi.stubEnv('XDG_STATE_HOME', join(tmp, 'state'));
  vi.stubEnv('CMD_API_KEY', undefined);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(SAT_NOON));
  tick = undefined;
  cleared = [];
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
    if (ms === 60_000) {
      tick = fn;
      return FAKE_TIMER;
    }
    return realSet(fn, ms);
  }) as unknown as typeof setInterval);
  vi.spyOn(globalThis, 'clearInterval').mockImplementation(((t: Parameters<typeof clearInterval>[0]) => {
    cleared.push(t);
    if (t !== (FAKE_TIMER as unknown)) realClear(t);
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(tmp, { recursive: true, force: true });
});

const lastText = (b: { h: { synthetic: { mock: { calls: unknown[][] } } } }): string => (b.h.synthetic.mock.calls.at(-1) as unknown as [{ text: string }])[0].text;

const writeConfig = (text: string): void => {
  mkdirSync(join(tmp, 'config', 'opencode'), { recursive: true });
  writeFileSync(configFile, text);
};

interface Booted {
  h: ReturnType<typeof fakeCtx>;
  net: ReturnType<typeof fakeFetch>;
  cleanup: (() => void) | undefined;
  hook: (name: string) => (...a: unknown[]) => Promise<unknown>;
}

/** Carrega um módulo novo do plugin e executa `setup` com um host e uma rede falsos. */
async function boot(ctxOpts: CtxOptions = {}, plan: FetchPlan = {}): Promise<Booted> {
  const net = fakeFetch(plan);
  vi.stubGlobal('fetch', net.fetch);
  const h = fakeCtx(ctxOpts);
  vi.resetModules();
  const plugin = (await import('../../src/plugin/index.ts')).default;
  const cleanup = (await plugin.setup(h.ctx as never)) as (() => void) | undefined;
  const hook = (name: string): ((...a: unknown[]) => Promise<unknown>) => {
    const entry = h.hooks.get(name);
    if (entry === undefined) throw new Error(`hook não registrado: ${name}`);
    return async (...a) => (await (entry.fn as unknown as (...x: unknown[]) => unknown)(...a));
  };
  return { h, net, cleanup, hook };
}

const fullModel = (context: number): FakeModel => ({ capabilities: { toolcall: true }, cost: { input: 1 }, limit: { context, output: 8000 }, variants: [] });
const routed = (id = 'roteamento'): { sessionID: string; sessions: Record<string, { model: { id: string } }> } => ({ sessionID: 's1', sessions: { s1: { model: { id } } } });

describe('plugin: setup e hooks registrados', () => {
  it('registra os quatro hooks, o modelo virtual, o comando e devolve a limpeza', async () => {
    const b = await boot(routed());
    expect([...b.h.hooks.keys()].sort()).toEqual(['experimental.idle', 'experimental.model.resolve', 'http.request', 'http.response', 'model.request', 'prompt', 'retry']);
    expect(b.h.hooks.get('experimental.model.resolve')?.opts).toEqual({ providerID: 'commandcode' });
    b.h.runCommandTransform();
    expect(b.h.commands.map((c) => c.name)).toEqual(['router']);
    expect(b.cleanup).toBeTypeOf('function');
    expect(tick).toBeTypeOf('function');
  });

  it('lê catálogo e billing com a chave da conexão e só fala com api.commandcode.ai', async () => {
    const b = await boot(routed());
    expect(b.net.count('/provider/v1/models')).toBe(1);
    expect(b.net.count('/v1/billing/credits')).toBe(1);
    expect(b.net.count('/v1/billing/subscriptions')).toBe(1);
    for (const c of b.net.calls) {
      expect(new URL(c.url).hostname).toBe('api.commandcode.ai');
      expect(c.method).toBe('GET');
    }
    const billing = b.net.calls.filter((c) => c.url.includes('/billing/'));
    expect(billing.every((c) => c.headers['authorization'] === `Bearer ${CANARY}`)).toBe(true);
  });

  it('a limpeza cancela o temporizador de atualização', async () => {
    const b = await boot(routed());
    b.cleanup?.();
    expect(cleared).toContain(FAKE_TIMER);
  });

  it('sem a tabela de qualidade mantém a proteção HTTP e evita carregar o roteador', async () => {
    sys.failQuality = true;
    const b = await boot(routed());
    expect(b.cleanup).toBeUndefined();
    expect([...b.h.hooks.keys()]).toEqual(['http.request']);
    expect(b.net.calls).toHaveLength(0);
  });

  it('o caminho padrão da configuração e do estado vem do diretório pessoal quando XDG não existe', async () => {
    const home = join(tmp, 'home');
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
    writeFileSync(join(home, '.config', 'opencode', 'commandcode-router.jsonc'), '{ "profile": "economia" }');
    sys.home = home;
    vi.stubEnv('XDG_CONFIG_HOME', undefined);
    vi.stubEnv('XDG_STATE_HOME', undefined);
    const b = await boot(routed());
    b.h.runCommandTransform();
    await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router' } });
    expect(b.h.synthetic).toHaveBeenCalled();
    expect(existsSync(join(home, '.local', 'state', 'commandcode-router', 'hmac.key'))).toBe(true);
  });
});

describe('plugin: uso exclusivo da cota GOAT', () => {
  const request = (
    id = 'claude-haiku-5-5',
    headers: Record<string, string> = { authorization: `Bearer ${CANARY}` },
    url = 'https://api.commandcode.ai/provider/v1/chat/completions',
    payload: unknown = { model: id },
  ): { model: { id: string }; request: Request; response?: Response } => ({
    model: { id: 'alias-local' },
    request: new Request(url, { method: 'POST', headers, body: JSON.stringify(payload) }),
  });
  const available = { used: 1, cap: 14 };
  const credits = (balance = 10, fiveHour: unknown = available, weekly: unknown = available, purchasedCredits = 0, freeCredits = 0): Response =>
    jsonResponse({ credits: { monthlyCredits: balance, purchasedCredits, freeCredits }, windowLimits: { fiveHour, weekly } });

  it('deixa o OpenCode enviar a geração principal do modelo fixado na sessão', async () => {
    writeConfig('{ "goatQuotaOnly": true, "failover": { "enabled": true } }');
    const model = { providerID: 'commandcode', id: 'deepseek/deepseek-v4-flash' };
    const sessions = { s1: { model }, child: { model, parentID: 's1' }, other: { model: { ...model, providerID: 'outro' } } };
    const b = await boot({ sessions });
    for (const sessionID of ['s1', 'child', 'other', 'missing']) {
      await b.hook('experimental.model.resolve')({ sessionID, kind: 'primary', model, agent: 'build' });
    }
    const send = async (sessionID: string, kind: string, id = model.id) => {
      const event = { ...request(id), sessionID, kind, model: { ...model, id } };
      await b.hook('http.request')(event);
      return event.response;
    };
    expect(await send('s1', 'primary')).toBeUndefined();
    expect(b.net.count('/billing/credits')).toBe(1);
    for (const kind of ['title', 'compaction', 'generate']) {
      expect(await send('s1', kind)).toMatchObject({ status: 403 });
    }
    expect(await send('s1', 'primary', 'outro-modelo')).toMatchObject({ status: 403 });
    expect(await send('child', 'primary')).toMatchObject({ status: 403 });
    expect(await send('other', 'primary')).toMatchObject({ status: 403 });
    expect(await send('missing', 'primary')).toMatchObject({ status: 403 });
    sessions.s1.model = { ...model, id: 'roteamento' };
    expect(await send('s1', 'primary')).toMatchObject({ status: 403 });
    expect(await send('s1', 'primary', 'roteamento')).toMatchObject({ status: 403 });
    sessions.s1.model = model;
    await b.hook('experimental.idle')({ sessionID: 's1' });
    expect(await send('s1', 'primary')).toMatchObject({ status: 403 });
  });

  it('continua verificando a cota se a sessão fixar o modelo depois da resolução roteada', async () => {
    writeConfig('{ "goatQuotaOnly": true }');
    const sessions = { s1: { model: { providerID: 'commandcode', id: 'roteamento' } } };
    const b = await boot({ sessions });
    const resolution = { sessionID: 's1', kind: 'primary', model: sessions.s1.model, agent: 'build' };
    await b.hook('experimental.model.resolve')(resolution);
    expect(resolution.model.id).not.toBe('roteamento');
    sessions.s1.model = resolution.model;
    const event = { ...resolution, ...request(resolution.model.id), model: resolution.model };
    await b.hook('http.request')(event);
    expect(event.response).toBeUndefined();
    expect(b.net.count('/billing/credits')).toBe(2);
  });

  it('respeita a seleção direta quando a tabela de qualidade está indisponível', async () => {
    writeConfig('{ "goatQuotaOnly": true }');
    sys.failQuality = true;
    const model = { providerID: 'commandcode', id: 'deepseek/deepseek-v4-flash' };
    const virtual = { ...model, id: 'roteamento' };
    const b = await boot({ sessions: { s1: { model }, other: { model: virtual } } });
    const manual = { ...request(model.id), sessionID: 's1', kind: 'primary', model };
    const routed = { ...request(virtual.id), sessionID: 'other', kind: 'primary', model: virtual };
    await b.hook('http.request')(manual);
    await b.hook('http.request')(routed);
    expect(manual.response).toBeUndefined();
    expect(routed.response).toMatchObject({ status: 403 });
  });

  it('mantém o gate de política de modelo numa seleção manual e a cota se a sessão falhar', async () => {
    writeConfig('{ "goatQuotaOnly": true, "securityMode": true }');
    const model = { providerID: 'commandcode', id: 'claude-haiku-5-5' };
    const b = await boot({ sessions: { s1: { model } } });
    const blocked = { ...request(model.id), sessionID: 's1', kind: 'primary', model };
    await b.hook('experimental.model.resolve')({ ...blocked, agent: 'build' });
    await b.hook('http.request')(blocked);
    expect(await blocked.response?.text()).toContain('security_mode_blocked');
    const unconfirmed = await boot({ sessionGetThrows: true });
    const id = 'deepseek/deepseek-v4-flash';
    const event = { ...request(id), sessionID: 's1', kind: 'primary', model: { ...model, id } };
    await unconfirmed.hook('experimental.model.resolve')({ ...event, agent: 'build' });
    await unconfirmed.hook('http.request')(event);
    expect(await event.response?.text()).toContain('goat_quota_required');
  });

  it('autoriza apenas um modelo com cota GOAT e consulta o saldo novamente na requisição', async () => {
    writeConfig('{ "goatQuotaOnly": true }');
    let balance = 10;
    const b = await boot(routed(), { credits: () => credits(balance) });
    const allowed = request();
    await b.hook('http.request')(allowed);
    expect(allowed.response).toBeUndefined();
    expect(b.net.count('/billing/credits')).toBe(2);
    balance = 0;
    const denied = request();
    await b.hook('http.request')(denied);
    expect(denied.response?.status).toBe(403);
    expect(await denied.response?.text()).toContain('cota mensal');
    const unknown = request('claude-fable-5-2');
    await b.hook('http.request')(unknown);
    expect(unknown.response?.status).toBe(403);
    expect(await unknown.response?.text()).toContain('modelo sem cota');
  });

  it.each([
    ['janela de 5 h cheia', () => credits(10, { used: 14, cap: 14 })],
    ['janela semanal excedida', () => credits(10, available, { ...available, exceeded: true })],
    ['janela ausente', () => credits(10, null)],
    ['janela inválida', () => credits(10, { used: -1, cap: 14 })],
    ['saldo comprado', () => credits(10, available, available, 1)],
    ['saldo gratuito', () => credits(10, available, available, 0, 1)],
    ['saldo omitido', () => jsonResponse({ credits: { monthlyCredits: 10 }, windowLimits: { fiveHour: available, weekly: available } })],
    ['janela global excedida', () => jsonResponse({ credits: { monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 }, windowLimits: { exceeded: 'weekly', fiveHour: available, weekly: available } })],
    ['billing indisponível', () => jsonResponse({}, 500)],
  ] as const)('bloqueia quando há %s', async (_name, getCredits) => {
    writeConfig('{ "goatQuotaOnly": true }');
    const b = await boot(routed(), { credits: getCredits });
    const event = request();
    await b.hook('http.request')(event);
    expect(event.response?.status).toBe(403);
  });

  it('confere a conta que assinou a requisição e bloqueia destinos ou payloads divergentes', async () => {
    writeConfig('{ "goatQuotaOnly": true }');
    const b = await boot(routed());
    const otherKey = 'sk-SYNTHETIC-other-key';
    const signed = request(undefined, { 'x-api-key': otherKey });
    await b.hook('http.request')(signed);
    expect(signed.response).toBeUndefined();
    const calls = b.net.calls.filter((call) => call.url.includes('/billing/credits'));
    expect(calls.at(-1)?.headers['authorization']).toBe(`Bearer ${otherKey}`);
    for (const event of [
      request(undefined, undefined, 'https://other.test/provider/v1/chat/completions'),
      request(undefined, undefined, 'https://api.commandcode.ai/provider/v1/chat/completions?orgId=other'),
      request(undefined, undefined, 'https://api.commandcode.ai/chat/completions'),
      request(undefined, undefined, undefined, 'modelo'),
      request(undefined, undefined, undefined, null),
      request(undefined, undefined, undefined, {}),
    ]) {
      await b.hook('http.request')(event);
      expect(event.response?.status).toBe(403);
    }
  });

  it.each([
    [{ connection: 'none' } as const, 'individual-goat'],
    [{}, 'individual-pro'],
    [{}, 'plano-desconhecido'],
  ] as const)('bloqueia quando a assinatura GOAT não pode ser confirmada (%j, %s)', async (opts, planId) => {
    writeConfig('{ "goatQuotaOnly": true }');
    const b = await boot({ ...routed(), ...opts }, {
      subscriptions: () => jsonResponse({ data: { status: 'active', planId } }),
    });
    const event = 'connection' in opts ? request(undefined, {}) : request();
    await b.hook('http.request')(event);
    expect(await event.response?.text()).toContain('assinatura GOAT');
  });

  it('bloqueia com catálogo indisponível e evita a chamada do classificador', async () => {
    writeConfig('{ "goatQuotaOnly": true }');
    const b = await boot(routed(), { catalog: () => jsonResponse({}, 503) });
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'dá uma olhada nisso aí' } });
    await flush();
    expect(b.net.count('/chat/completions')).toBe(0);
    const event = request();
    await b.hook('http.request')(event);
    expect(event.response?.status).toBe(403);
  });

  it('mantém o comportamento sem restrição e pode ativar a cota ao recarregar', async () => {
    const b = await boot(routed());
    const normal = request('outro');
    await b.hook('http.request')(normal);
    expect(normal.response).toBeUndefined();
    writeConfig('{ "goatQuotaOnly": true }');
    tick?.();
    await flush();
    const strict = request('outro');
    await b.hook('http.request')(strict);
    expect(strict.response?.status).toBe(403);
    writeConfig('{ inválido');
    tick?.();
    await flush();
    const invalid = request('outro');
    await b.hook('http.request')(invalid);
    expect(invalid.response?.status).toBe(403);
  });
});

describe('plugin: chave de API (conexão, ambiente, ausência)', () => {
  it.each(['none', 'throws', 'not-key', 'empty-key'] as const)('conexão %s cai na variável CMD_API_KEY', async (connection) => {
    vi.stubEnv('CMD_API_KEY', 'sk-ENV-aaaaaaaaaaaa');
    const b = await boot({ ...routed(), connection });
    const billing = b.net.calls.filter((c) => c.url.includes('/billing/credits'));
    expect(billing).toHaveLength(1);
    expect(billing[0]?.headers['authorization']).toBe('Bearer sk-ENV-aaaaaaaaaaaa');
  });

  it('sem chave alguma: não consulta o billing (nem envia nada) mas o catálogo público é lido', async () => {
    const b = await boot({ ...routed(), connection: 'none' });
    expect(b.net.count('/billing/')).toBe(0);
    expect(b.net.count('/provider/v1/models')).toBe(1);
  });

  it('CMD_API_KEY vazia é ignorada', async () => {
    vi.stubEnv('CMD_API_KEY', '');
    const b = await boot({ ...routed(), connection: 'none' });
    expect(b.net.count('/billing/')).toBe(0);
  });

  it('a chave é resolvida uma vez e reaproveitada', async () => {
    const b = await boot(routed());
    const resolve = vi.spyOn((b.h.ctx as { integration: { connection: { resolve: () => Promise<unknown> } } }).integration.connection, 'resolve');
    vi.setSystemTime(Date.now() + 6 * 60_000);
    tick?.();
    await flush();
    expect(resolve).not.toHaveBeenCalled();
    expect(b.net.count('/billing/credits')).toBe(2);
  });
});

describe('plugin: atualização periódica e falhas de rede', () => {
  it('a cada minuto recarrega a configuração; billing a cada 5 min e catálogo a cada 15 min', async () => {
    const b = await boot(routed());
    tick?.();
    await flush();
    expect(b.net.count('/billing/credits')).toBe(1); // dentro do TTL
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    tick?.();
    await flush();
    expect(b.net.count('/billing/credits')).toBe(2);
    expect(b.net.count('/provider/v1/models')).toBe(1);
    vi.setSystemTime(Date.now() + 15 * 60_000);
    tick?.();
    await flush();
    expect(b.net.count('/provider/v1/models')).toBe(2);
  });

  it('a configuração editada vale no próximo ciclo e o aviso aparece no /router', async () => {
    const b = await boot(routed());
    b.h.runCommandTransform();
    const run = async (): Promise<string> => {
      await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router status' } });
      return lastText(b);
    };
    expect(await run()).not.toContain('aviso:');
    writeConfig('{ "profile": "turbo" }');
    tick?.();
    await flush();
    expect(await run()).toContain('aviso: configuração inválida');
    writeConfig('{ "profile": "qualidade" }');
    tick?.();
    await flush();
    expect(await run()).not.toContain('aviso:');
  });

  it('billing que falha 3 vezes abre o disjuntor: nenhuma nova tentativa por 30 min', async () => {
    const b = await boot(routed(), { credits: () => jsonResponse({ error: 'x' }, 500) });
    for (let i = 0; i < 2; i++) {
      vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
      tick?.();
      await flush();
    }
    expect(b.net.count('/billing/credits')).toBe(3);
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
      tick?.();
      await flush();
    }
    expect(b.net.count('/billing/credits')).toBe(3); // aberto
    vi.setSystemTime(Date.now() + 30 * 60_000);
    tick?.();
    await flush();
    expect(b.net.count('/billing/credits')).toBe(4); // reabriu
  });

  it.each([
    ['catálogo com 500', { catalog: () => jsonResponse({}, 500) }],
    ['catálogo com JSON inválido', { catalog: () => new Response('<html>', { status: 200 }) }],
    ['catálogo sem modelos', { catalog: () => jsonResponse({ data: [] }) }],
    ['catálogo com formato errado', { catalog: () => jsonResponse({ outro: 1 }) }],
  ] satisfies [string, FetchPlan][])('%s: o plugin sobe e roteia para o modelo seguro', async (_n, plan) => {
    const b = await boot(routed(), plan);
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'implemente a função de paginação' } });
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).toBe('claude-haiku-5-5');
  });

  it('um catálogo que muda para inválido preserva o último bom', async () => {
    let bad = false;
    const b = await boot(routed(), { catalog: () => (bad ? jsonResponse({}, 500) : jsonResponse(JSON.parse(readFileSync(new URL('../fixtures/catalog.json', import.meta.url), 'utf8')) as unknown)) });
    bad = true;
    vi.setSystemTime(Date.now() + 16 * 60_000);
    tick?.();
    await flush();
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'implemente a função de paginação' } });
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).not.toBe('roteamento');
    expect(['claude-sonnet-5-5', 'claude-haiku-5-5', 'deepseek/deepseek-v4.1-flash']).toContain(e.model.id);
  });

  it('lista de modelos do host que falha mantém a anterior e o plugin continua', async () => {
    const b = await boot({ ...routed(), models: 'throws' });
    expect(b.cleanup).toBeTypeOf('function');
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'implemente a função' } });
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).toBe('claude-haiku-5-5'); // nada conhecido: modelo seguro
  });
});

describe('plugin: fluxo completo prompt → resolve → log', () => {
  const resolveEvent = (variant?: string): { sessionID: string; agent: string; kind: string; model: { providerID: string; id: string; variant?: string } } => ({
    sessionID: 's1',
    agent: 'build',
    kind: 'primary',
    model: { providerID: 'commandcode', id: 'roteamento', ...(variant === undefined ? {} : { variant }) },
  });

  it('troca o modelo virtual por um real do pool, grava a decisão com 0600 e sessão pseudonimizada', async () => {
    const b = await boot(routed());
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'refatore o módulo de pagamento em vários arquivos' } });
    const e = resolveEvent('qualidade');
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.providerID).toBe('commandcode');
    expect(['claude-sonnet-5-5', 'claude-haiku-5-5', 'deepseek/deepseek-v4.1-flash']).toContain(e.model.id);
    const log = join(stateDir, 'decisions.jsonl');
    expect(statSync(log).mode & 0o777).toBe(0o600);
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    const rec = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(rec['session']).toMatch(/^[0-9a-f]{16}$/);
    expect(rec).not.toHaveProperty('sessionID');
    expect(lines[0]).not.toContain('s1"');
    expect(rec['profile']).toBe('qualidade');
  });

  it('modelo que não é o virtual, ou de outro provider, fica intacto', async () => {
    const b = await boot(routed('claude-sonnet-5-5'));
    const e = resolveEvent();
    e.model.id = 'claude-sonnet-5-5';
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).toBe('claude-sonnet-5-5');
  });

  it('roteia a primeira tarefa quando o OpenCode usa o padrão sem gravar um modelo na sessão', async () => {
    const b = await boot({ sessions: { s1: {} } });
    const log = join(stateDir, 'decisions.jsonl');
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'liste as letras A e B' } });
    const title = { ...resolveEvent(), kind: 'title' };
    await b.hook('experimental.model.resolve')(title);
    expect(existsSync(log)).toBe(false);
    const e = resolveEvent();
    await b.hook('experimental.model.resolve')(e);
    expect(JSON.parse(readFileSync(log, 'utf8'))).toMatchObject({ tier: 1, modelId: e.model.id });
  });

  it('limita a fila de prompts sem seleção e só os usa no modelo virtual', async () => {
    const ids = Array.from({ length: 129 }, (_, i) => `s${String(i)}`);
    const b = await boot({ sessions: Object.fromEntries(ids.map((id) => [id, {}])) });
    for (const sessionID of ids) {
      await b.hook('prompt')({ sessionID, prompt: { text: 'liste as letras A e B' } });
    }
    const fixed = resolveEvent();
    fixed.model.id = 'claude-sonnet-5-5';
    await b.hook('experimental.model.resolve')(fixed);
    expect(fixed.model.id).toBe('claude-sonnet-5-5');
    for (const sessionID of ['s0', 's1']) {
      await b.hook('experimental.model.resolve')({ ...resolveEvent(), sessionID });
    }
    expect(existsSync(join(stateDir, 'decisions.jsonl'))).toBe(false);
  });

  it('descarta prompts pendentes vencidos durante a resolução e no ciclo de limpeza', async () => {
    const b = await boot({ sessions: { s1: {}, s2: {}, s3: {} } });
    for (const sessionID of ['s1', 's2']) {
      await b.hook('prompt')({ sessionID, prompt: { text: 'liste as letras A e B' } });
    }
    vi.setSystemTime(Date.now() + 60_000);
    await b.hook('experimental.model.resolve')(resolveEvent());
    await b.hook('prompt')({ sessionID: 's3', prompt: { text: 'liste as letras A e B' } });
    tick?.();
    await flush();
    await b.hook('experimental.model.resolve')({ ...resolveEvent(), sessionID: 's2' });
    expect(existsSync(join(stateDir, 'decisions.jsonl'))).toBe(false);
    await b.hook('experimental.model.resolve')({ ...resolveEvent(), sessionID: 's3' });
    expect(existsSync(join(stateDir, 'decisions.jsonl'))).toBe(true);
  });

  it('sessão que não usa o roteamento: o prompt é ignorado e o resolve cai no modelo seguro', async () => {
    const b = await boot({ sessions: { s1: { model: { id: 'claude-sonnet-5-5' } } } });
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'refatore tudo' } });
    const e = resolveEvent();
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).toBe('claude-haiku-5-5');
    expect(existsSync(join(stateDir, 'decisions.jsonl'))).toBe(false);
  });

  it('subagente herda o roteamento do pai (até 3 níveis) e vira tarefa própria', async () => {
    const sessions = {
      pai: { model: { id: 'roteamento' } },
      f1: { parentID: 'pai' },
      f2: { parentID: 'f1' },
      f3: { parentID: 'f2' },
      f4: { parentID: 'f3' },
    };
    const b = await boot({ sessions });
    for (const id of ['f2', 'f4']) await b.hook('prompt')({ sessionID: id, prompt: { text: 'busque onde fica a configuração' } });
    const fromChild = { ...resolveEvent(), sessionID: 'f2' };
    await b.hook('experimental.model.resolve')(fromChild);
    expect(fromChild.model.id).not.toBe('roteamento');
    const log = readFileSync(join(stateDir, 'decisions.jsonl'), 'utf8');
    expect(log).toContain('subagente: tarefa própria');
    // f4 está além do limite de profundidade: não é considerado roteado
    const tooDeep = { ...resolveEvent(), sessionID: 'f4' };
    await b.hook('experimental.model.resolve')(tooDeep);
    expect(tooDeep.model.id).toBe('claude-haiku-5-5');
  });

  it('classificador LLM: prompt ambíguo chama o chat com a chave e ZDR, uma vez', async () => {
    const b = await boot(routed());
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'dá uma olhada nisso aí' } });
    await b.hook('experimental.model.resolve')(resolveEvent());
    await b.hook('experimental.model.resolve')(resolveEvent());
    const chats = b.net.calls.filter((c) => c.url.includes('/chat/completions'));
    expect(chats).toHaveLength(1);
    expect(chats[0]?.method).toBe('POST');
    expect(chats[0]?.headers['x-cmd-zdr']).toBe('1');
    expect(chats[0]?.headers['authorization']).toBe(`Bearer ${CANARY}`);
    expect(new URL(chats[0]?.url ?? '').hostname).toBe('api.commandcode.ai');
  });

  it('classificador sem chave: não chama nada e a heurística decide', async () => {
    const b = await boot({ ...routed(), connection: 'none' });
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'dá uma olhada nisso aí' } });
    const e = resolveEvent();
    await b.hook('experimental.model.resolve')(e);
    expect(b.net.count('/chat/completions')).toBe(0);
    expect(e.model.id).not.toBe('roteamento');
  });
});

describe('plugin: hooks de requisição e resposta', () => {
  it('model.request liga a retenção zero só para o provider commandcode', async () => {
    const b = await boot(routed());
    const mine = { model: { providerID: 'commandcode' }, headers: {} as Record<string, string> };
    const other = { model: { providerID: 'outro' }, headers: {} as Record<string, string> };
    await b.hook('model.request')(mine);
    await b.hook('model.request')(other);
    expect(mine.headers['x-cmd-zdr']).toBe('1');
    expect(other.headers).toEqual({});
  });

  it('http.response 403 MODEL_NOT_IN_PLAN torna o modelo indisponível e a próxima decisão muda', async () => {
    const b = await boot(routed());
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'projete a arquitetura de segurança, decisão crítica' } });
    const first = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(first);
    const body = JSON.stringify({ error: { code: 'MODEL_NOT_IN_PLAN', message: 'MODEL_NOT_IN_PLAN: available in pro and above' } });
    await b.hook('http.response')({ sessionID: 's1', model: { providerID: 'commandcode', id: first.model.id }, response: new Response(body, { status: 403 }) });
    const second = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(second);
    expect(second.model.id).not.toBe(first.model.id);
  });

  it('http.response ok ou de outro provider é ignorado; o corpo original continua legível', async () => {
    const b = await boot(routed());
    const ok = new Response('{"ok":true}', { status: 200 });
    await b.hook('http.response')({ sessionID: 's1', model: { providerID: 'commandcode', id: 'x' }, response: ok });
    expect(await ok.text()).toBe('{"ok":true}');
    const foreign = new Response('MODEL_NOT_IN_PLAN', { status: 403 });
    await b.hook('http.response')({ sessionID: 's1', model: { providerID: 'outro', id: 'x' }, response: foreign });
    expect(await foreign.text()).toBe('MODEL_NOT_IN_PLAN');
  });

  it('erro HTTP que não consegue ser lido não derruba o hook', async () => {
    const b = await boot(routed());
    const broken = { ok: false, status: 500, clone: () => ({ text: () => Promise.reject(new Error('stream quebrado')) }) };
    await expect(b.hook('http.response')({ sessionID: 's1', model: { providerID: 'commandcode', id: 'x' }, response: broken })).resolves.toBeUndefined();
  });
});

describe('plugin: falhas silenciosas dos hooks', () => {
  it('prompt: sessão indisponível, evento malformado e erro interno nunca lançam', async () => {
    const b = await boot({ sessionGetThrows: true });
    await expect(b.hook('prompt')({ sessionID: 's1', prompt: { text: 'x' } })).resolves.toBeUndefined();
    await expect(b.hook('prompt')({})).resolves.toBeUndefined();
    const c = await boot(routed());
    await expect(c.hook('prompt')({ sessionID: 's1' })).resolves.toBeUndefined(); // prompt ausente
  });

  it('resolve: evento malformado mantém o modelo original', async () => {
    const b = await boot(routed());
    await expect(b.hook('experimental.model.resolve')({})).resolves.toBeUndefined();
    const weird = { sessionID: Symbol('x'), agent: 'a', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await expect(b.hook('experimental.model.resolve')(weird)).resolves.toBeUndefined();
  });

  it('o log de decisões indisponível não impede o roteamento', async () => {
    mkdirSync(join(tmp, 'state'), { recursive: true });
    writeFileSync(join(tmp, 'state', 'commandcode-router'), 'sou um arquivo, não um diretório');
    const b = await boot(routed());
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'implemente a função de paginação' } });
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).not.toBe('roteamento');
    expect(statSync(join(tmp, 'state', 'commandcode-router')).isFile()).toBe(true);
  });

  it('falha ao gravar uma linha do log (diretório removido) não derruba a decisão', async () => {
    const b = await boot(routed());
    rmSync(stateDir, { recursive: true, force: true });
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'implemente a função de paginação' } });
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).not.toBe('roteamento');
  });
});

describe('plugin: modelo virtual (ctx.model.transform)', () => {
  const real = (context: number): Record<string, FakeModel> => ({
    'commandcode/claude-sonnet-5-5': fullModel(context),
    'commandcode/claude-haiku-5-5': fullModel(context * 2),
  });

  it('cria "roteamento" copiando o modelo seguro e limitando o contexto ao menor do pool', async () => {
    const b = await boot(routed());
    const { editor, store } = fakeEditor(real(500_000));
    b.h.runModelTransform(editor);
    const m = store.get('commandcode/roteamento');
    expect(m?.name).toBe('Roteamento');
    expect(m?.modelID).toBe('claude-haiku-5-5');
    expect(m?.limit.context).toBe(500_000);
    expect(m?.limit.output).toBe(8000);
    expect(m?.variants?.map((v) => v.id)).toEqual(['economia', 'equilibrio', 'qualidade']);
    expect(m?.capabilities).toEqual({ toolcall: true });
    expect(m?.capabilities).not.toBe(store.get('commandcode/claude-haiku-5-5')?.capabilities); // cópia, não referência
  });

  it('sem nenhum modelo do provider configurado, não cria nada', async () => {
    const b = await boot(routed());
    const { editor, store } = fakeEditor({});
    b.h.runModelTransform(editor);
    expect(store.size).toBe(0);
  });

  it('sem limites de contexto válidos mantém o limite do modelo seguro', async () => {
    const b = await boot(routed());
    const { editor, store } = fakeEditor({ 'commandcode/claude-haiku-5-5': fullModel(0) });
    b.h.runModelTransform(editor);
    expect(store.get('commandcode/roteamento')?.limit.context).toBe(0);
  });

  it('usa o primeiro modelo do pool quando o seguro não existe', async () => {
    const b = await boot(routed());
    const { editor, store } = fakeEditor({ 'commandcode/claude-sonnet-5-5': fullModel(300_000) });
    b.h.runModelTransform(editor);
    expect(store.get('commandcode/roteamento')?.limit.context).toBe(300_000);
  });

  it('erro do editor é engolido', async () => {
    const b = await boot(routed());
    const boom = { get: () => fullModel(1), update: () => { throw new Error('editor quebrado'); } };
    expect(() => { b.h.runModelTransform(boom); }).not.toThrow();
  });
});

describe('plugin: comando /router', () => {
  it('executa o subcomando e responde por mensagem sintética sem retomar a sessão', async () => {
    const b = await boot(routed());
    b.h.runCommandTransform();
    const cmd = b.h.commands[0];
    expect(cmd?.description).toContain('status');
    await cmd?.execute({ sessionID: 's1', prompt: { text: '/router off' } });
    expect(b.h.synthetic).toHaveBeenLastCalledWith({ sessionID: 's1', text: expect.stringContaining('desligado') as string, resume: false });
    await cmd?.execute({ sessionID: 's1', prompt: { text: 'router on' } });
    expect(b.h.synthetic).toHaveBeenLastCalledWith({ sessionID: 's1', text: 'roteador ligado.', resume: false });
    await cmd?.execute({ sessionID: 's1', prompt: { text: '' } });
    expect(lastText(b)).toContain('roteador');
  });

  it('subcomando desconhecido mostra o uso', async () => {
    const b = await boot(routed());
    b.h.runCommandTransform();
    await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router xyz' } });
    expect(lastText(b)).toContain('uso:');
  });

  it('erro interno vira mensagem amigável, sem expor detalhes', async () => {
    const b = await boot(routed());
    b.h.runCommandTransform();
    const hostile = { toString: (): string => { throw new Error(`segredo ${CANARY}`); } };
    await b.h.commands[0]?.execute({ sessionID: hostile, prompt: { text: '/router status' } });
    const sent = (b.h.synthetic.mock.calls.at(-1) as unknown as [{ text: string }])[0].text;
    expect(sent).toBe('erro interno do roteador (ignorado).');
  });
});

describe('plugin: gasto on-demand com ledger e confirmação', () => {
  const setupCritical = async (configJson: string, opts: { permissionAssert?: 'allow' | 'deny' | 'none' } = {}) => {
    writeConfig(configJson);
    const models = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'deepseek/deepseek-v4.1-flash', 'claude-opus-5-5', 'roteamento'].map((id) => ({ providerID: 'commandcode', id }));
    const b = await boot({ ...routed(), models, ...opts });
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'planeje a arquitetura do roadmap, decisão crítica e irreversível' } });
    b.h.runCommandTransform();
    await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router tier 4' } });
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento', variant: 'qualidade' } };
    return { b, e };
  };

  it('ledger corrompido ou diretório de estado indisponível falham seguro e bloqueiam o Opus', async () => {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(stateDir, 'on-demand-ledger.json'), '{ corrompido');
    const { b, e } = await setupCritical('{ "onDemand": "auto", "dailyOnDemandCapUsd": 100, "classifier": { "enabled": false } }');
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).not.toBe('claude-opus-5-5');
    expect(e.model.id).not.toBe('roteamento');
    await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router why' } });
    expect(lastText(b)).toContain('tarefa crítica: claude-opus-5-5 renderia mais');

    // Quando stateDir não é utilizável (dir === undefined), spentTodayUsd retorna undefined.
    rmSync(stateDir, { recursive: true, force: true });
    writeFileSync(stateDir, 'bloqueio');
    const noDir = await setupCritical('{ "onDemand": "auto", "dailyOnDemandCapUsd": 100, "classifier": { "enabled": false } }');
    await noDir.b.hook('experimental.model.resolve')(noDir.e);
    expect(noDir.e.model.id).not.toBe('claude-opus-5-5');
  });

  it('onDemand=auto libera o Opus dentro do teto, ignora modelo do plano sem clonar corpo e grava gasto real', async () => {
    const { b, e } = await setupCritical('{ "onDemand": "auto", "dailyOnDemandCapUsd": 5, "classifier": { "enabled": false } }');
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).toBe('claude-opus-5-5');
    // Modelo incluído no plano: não deve clonar nem ler o corpo da resposta OK.
    const inPlanResp = new Response('{}', { status: 200 });
    const cloneSpy = vi.spyOn(inPlanResp, 'clone');
    await b.hook('http.response')({
      sessionID: 's1',
      model: { providerID: 'commandcode', id: 'claude-sonnet-5-5' },
      response: inPlanResp,
    });
    expect(cloneSpy).not.toHaveBeenCalled();

    await b.hook('http.response')({
      sessionID: 's1',
      model: { providerID: 'commandcode', id: 'claude-opus-5-5' },
      response: new Response(JSON.stringify({ usage: { prompt_tokens: 100_000, completion_tokens: 100_000 } }), { status: 200 }),
    });
    const afterFirst = (JSON.parse(readFileSync(join(stateDir, 'on-demand-ledger.json'), 'utf8')) as { spentUsd: number }).spentUsd;
    expect(afterFirst).toBeGreaterThan(0);

    // Sem usage no corpo, usa fallback conservador (TYPICAL_USAGE).
    await b.hook('http.response')({
      sessionID: 's1',
      model: { providerID: 'commandcode', id: 'claude-opus-5-5' },
      response: new Response('{}', { status: 200 }),
    });
    const afterSecond = (JSON.parse(readFileSync(join(stateDir, 'on-demand-ledger.json'), 'utf8')) as { spentUsd: number }).spentUsd;
    expect(afterSecond).toBeGreaterThan(afterFirst);

    // Outra chamada fora do provider é ignorada e não altera o ledger.
    await b.hook('http.response')({
      sessionID: 's1',
      model: { providerID: 'outro', id: 'claude-opus-5-5' },
      response: new Response('{}', { status: 200 }),
    });
    const afterOther = (JSON.parse(readFileSync(join(stateDir, 'on-demand-ledger.json'), 'utf8')) as { spentUsd: number }).spentUsd;
    expect(afterOther).toBe(afterSecond);
  });

  it('onDemand=confirm pede permissão via ctx.permission.assert e respeita recusa/ausência', async () => {
    const allowed = await setupCritical('{ "onDemand": "confirm", "dailyOnDemandCapUsd": 10, "classifier": { "enabled": false } }', { permissionAssert: 'allow' });
    await allowed.b.hook('experimental.model.resolve')(allowed.e);
    expect(allowed.e.model.id).toBe('claude-opus-5-5');

    const denied = await setupCritical('{ "onDemand": "confirm", "dailyOnDemandCapUsd": 10, "classifier": { "enabled": false } }', { permissionAssert: 'deny' });
    await denied.b.hook('experimental.model.resolve')(denied.e);
    expect(denied.e.model.id).not.toBe('claude-opus-5-5');

    const none = await setupCritical('{ "onDemand": "confirm", "dailyOnDemandCapUsd": 10, "classifier": { "enabled": false } }', { permissionAssert: 'none' });
    await none.b.hook('experimental.model.resolve')(none.e);
    expect(none.e.model.id).not.toBe('claude-opus-5-5');
  });

  it('persiste desfecho da tarefa no quality-history.json ao encerrar com /router new', async () => {
    const b = await boot(routed());
    b.h.runCommandTransform();
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'implemente a função de paginação' } });
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(e);
    await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router new' } });
    const hist = JSON.parse(readFileSync(join(stateDir, 'quality-history.json'), 'utf8')) as Record<string, Record<string, { successes: number; trials: number }>>;
    const modelHist = hist[e.model.id];
    expect(modelHist).toBeDefined();
    expect(Object.values(modelHist ?? {})[0]).toEqual({ successes: 1, trials: 1 });
  });

  it('publica notificações em notifications.jsonl e respeita ui.toast=false', async () => {
    writeConfig('{ inválido');
    await boot(routed());
    const initial = readFileSync(join(stateDir, 'notifications.jsonl'), 'utf8');
    expect(initial).toContain('configuração com JSONC inválido');

    rmSync(stateDir, { recursive: true, force: true });
    writeConfig('{ "ui": { "toast": false } }');
    const quiet = await boot(routed());
    await quiet.hook('prompt')({ sessionID: 's1', prompt: { text: 'implemente a função' } });
    await quiet.hook('experimental.model.resolve')({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } });
    await quiet.hook('prompt')({ sessionID: 's1', prompt: { text: 'isso está errado, não funcionou' } });
    await quiet.hook('experimental.model.resolve')({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } });
    expect(existsSync(join(stateDir, 'notifications.jsonl'))).toBe(false);

    writeConfig('{ "ui": { "toast": true } }');
    const loud = await boot(routed());
    await loud.hook('prompt')({ sessionID: 's1', prompt: { text: 'implemente a função' } });
    await loud.hook('experimental.model.resolve')({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } });
    await loud.hook('prompt')({ sessionID: 's1', prompt: { text: 'isso está errado, não funcionou' } });
    await loud.hook('experimental.model.resolve')({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } });
    expect(readFileSync(join(stateDir, 'notifications.jsonl'), 'utf8')).toContain('Escalonamento');
    // Nova decisão na mesma tarefa (ex.: /router profile) não reemite o mesmo escalonamento.
    loud.h.runCommandTransform();
    await loud.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router profile qualidade' } });
    await loud.hook('experimental.model.resolve')({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } });
    const raw = readFileSync(join(stateDir, 'notifications.jsonl'), 'utf8');
    expect(raw.match(/Escalonamento/g)).toHaveLength(1);
    expect(raw).not.toContain(CANARY);
    expect(raw).not.toContain('não funcionou');
    // Aviso repetido de configuração inválida na recarga não é reemitido.
    writeConfig('{ inválido');
    tick?.();
    tick?.();
    await flush();
    expect(readFileSync(join(stateDir, 'notifications.jsonl'), 'utf8').match(/configuração com JSONC inválido/g)).toHaveLength(1);
  });
});

describe('plugin: segredo-canário nunca vaza', () => {
  const listFiles = (dir: string): string[] => {
    if (!existsSync(dir)) return [];
    const out: string[] = [];
    const walk = (d: string): void => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else out.push(p);
      }
    };
    walk(dir);
    return out;
  };

  it('com falhas em todas as rotas que ecoam a chave, nada é impresso, gravado ou devolvido ao usuário', async () => {
    const logged: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
    }
    const echo = (status: number): Response => new Response(JSON.stringify({ error: { message: `chave inválida: Bearer ${CANARY}`, key: CANARY } }), { status });
    const b = await boot(routed(), { credits: () => echo(401), subscriptions: () => echo(401), catalog: () => echo(500), chat: () => echo(429) });
    b.h.runCommandTransform();
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'dá uma olhada nisso aí' } });
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(e);
    const body = JSON.stringify({ error: { code: 'RATE_LIMITED', message: `limite para ${CANARY}`, rateLimit: { window: 'fiveHour' } } });
    await b.hook('http.response')({ sessionID: 's1', model: { providerID: 'commandcode', id: e.model.id }, response: new Response(body, { status: 429 }) });
    const e2 = { ...e, model: { providerID: 'commandcode', id: 'roteamento' } };
    await b.hook('experimental.model.resolve')(e2);
    for (const cmd of ['status', 'why', 'tier 3', 'profile qualidade', 'off', 'on', 'new', 'lixo']) {
      await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: `/router ${cmd}` } });
    }
    tick?.();
    await flush();

    const surfaces = [
      ...logged,
      ...b.h.synthetic.mock.calls.map((c) => JSON.stringify(c)),
      JSON.stringify(e),
      JSON.stringify(e2),
      ...listFiles(tmp).filter((f) => !f.endsWith('hmac.key')).map((f) => readFileSync(f, 'utf8')),
    ];
    expect(surfaces.length).toBeGreaterThan(5);
    for (const s of surfaces) {
      expect(s).not.toContain(CANARY);
      expect(s).not.toContain('CANARY');
    }
    expect(b.net.calls.length).toBeGreaterThan(0);
  });

  it('a chave só aparece no cabeçalho Authorization, nunca em URL, corpo ou outros cabeçalhos', async () => {
    const b = await boot(routed());
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'dá uma olhada nisso aí' } });
    await b.hook('experimental.model.resolve')({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } });
    for (const c of b.net.calls) {
      expect(c.url).not.toContain(CANARY);
      expect(c.body ?? '').not.toContain(CANARY);
      for (const [k, v] of Object.entries(c.headers)) {
        if (k.toLowerCase() !== 'authorization') expect(v).not.toContain(CANARY);
      }
    }
  });
});

describe('plugin: troca automática por latência', () => {
  const model = { providerID: 'commandcode', id: 'roteamento' };
  const resolve = (sessionID: string) => ({ sessionID, agent: 'build', kind: 'primary', model });
  const request = (sessionID: string, id: string, signal?: AbortSignal) => ({
    sessionID, kind: 'primary', model: { providerID: 'commandcode', id },
    request: new Request('https://api.commandcode.ai/provider/v1/chat/completions', {
      method: 'POST', headers: { authorization: `Bearer ${CANARY}` }, body: JSON.stringify({ model: id }),
      ...(signal === undefined ? {} : { signal }),
    }),
    response: undefined as Response | undefined,
  });
  const retry = (event: ReturnType<typeof request>) => ({ ...event, decision: { retry: true, delay: 99 } as { retry: boolean; delay?: number } });

  it('cancela depois de pings, consulta a cota de novo e troca o modelo via retry nativo', async () => {
    writeConfig('{ "goatQuotaOnly": true, "failover": { "enabled": true, "firstResponseTimeoutMs": { "simple": 100 } } }');
    const b = await boot({ sessions: { ...routed().sessions, other: { model: { id: 'roteamento' } } } });
    const seen: string[] = [];
    let aborted = false;
    let muted = true;
    vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
      if (!(input instanceof Request)) return b.net.fetch(input, init);
      const parsed = await input.clone().json() as { model: string };
      seen.push(parsed.model);
      if (muted) {
        muted = false;
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': ping\n\n'));
            init?.signal?.addEventListener('abort', () => {
              aborted = true;
              controller.error(init.signal?.reason);
            }, { once: true });
          },
        }), { headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    for (const sessionID of ['s1', 'other']) {
      await b.hook('prompt')({ sessionID, prompt: { text: 'liste as letras A e B' } });
    }
    const first = resolve('s1');
    await b.hook('experimental.model.resolve')(first);
    for (const kind of ['title', 'compaction', 'generate']) {
      await b.hook('experimental.model.resolve')({ ...resolve('s1'), kind });
    }
    const fail = request('s1', first.model.id);
    await b.hook('http.request')(fail);
    expect(aborted).toBe(true);
    expect(fail.response?.status).toBe(503);
    const next = retry(fail);
    await b.hook('retry')(next);
    expect(next.decision).toEqual({ retry: true, delay: 0 });
    const alternate = resolve('s1');
    await b.hook('experimental.model.resolve')(alternate);
    expect(alternate.model.id).not.toBe(first.model.id);
    const success = request('s1', alternate.model.id);
    await b.hook('http.request')(success);
    expect(await success.response?.text()).toContain('"content":"OK"');
    expect(seen).toEqual([first.model.id, alternate.model.id]);
    expect(b.net.count('/billing/credits')).toBe(3);
    const afterOutput = retry(success);
    await b.hook('retry')(afterOutput);
    expect(afterOutput.decision).toEqual({ retry: false });
    const other = resolve('other');
    await b.hook('experimental.model.resolve')(other);
    expect(other.model.id).not.toBe(first.model.id);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    b.h.runCommandTransform();
    await b.h.commands[0]?.execute({ sessionID: 'other', prompt: { text: 'new' } });
    await b.hook('prompt')({ sessionID: 'other', prompt: { text: 'liste as letras A e B' } });
    const recovered = resolve('other');
    await b.hook('experimental.model.resolve')(recovered);
    expect(recovered.model.id).toBe(first.model.id);
    await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: 'why' } });
    expect(lastText(b)).toContain(`nova tentativa com ${alternate.model.id}`);
    await b.hook('experimental.idle')({ sessionID: 's1' });
  });

  it('encerra após o segundo timeout e respeita cancelamento do usuário', async () => {
    writeConfig('{ "failover": { "enabled": true, "firstResponseTimeoutMs": { "simple": 100 } } }');
    const b = await boot(routed());
    vi.stubGlobal('fetch', (input: Request | string, init?: RequestInit) => {
      if (!(input instanceof Request)) return b.net.fetch(input, init);
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted === true) reject(new Error('aborted'));
        else signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'liste as letras A e B' } });
    for (const expected of [true, false]) {
      const selected = resolve('s1');
      await b.hook('experimental.model.resolve')(selected);
      const started = request('s1', selected.model.id);
      await b.hook('http.request')(started);
      const decision = retry(started);
      await b.hook('retry')(decision);
      expect(decision.decision.retry).toBe(expected);
    }
    const controller = new AbortController();
    const selected = resolve('s1');
    await b.hook('experimental.model.resolve')(selected);
    const cancelled = request('s1', selected.model.id, controller.signal);
    controller.abort();
    await b.hook('http.request')(cancelled);
    expect(await cancelled.response?.text()).toContain('cancelada');
    const decision = retry(cancelled);
    await b.hook('retry')(decision);
    expect(decision.decision.retry).toBe(false);
    b.cleanup?.();
  });
  it('respeita respostas prévias e cancela a tentativa se a sessão parar durante o billing', async () => {
    writeConfig('{ "goatQuotaOnly": true, "failover": { "enabled": true } }');
    const b = await boot(routed());
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'liste as letras A e B' } });
    const selected = resolve('s1');
    await b.hook('experimental.model.resolve')(selected);
    const event = request('s1', selected.model.id);
    const provided = { ...event, response: new Response('prévia') };
    await b.hook('http.request')(provided);
    expect(await provided.response.text()).toBe('prévia');
    let release!: () => void;
    const billing = new Promise<void>((done) => { release = done; });
    const fetcher = vi.fn(async (input: Request | string, init?: RequestInit) => {
      if (typeof input === 'string' && input.includes('/billing/credits')) await billing;
      return b.net.fetch(input, init);
    });
    vi.stubGlobal('fetch', fetcher);
    const sending = b.hook('http.request')(event);
    await flush();
    await b.hook('experimental.idle')({ sessionID: 's1' });
    release();
    await sending;
    expect(await event.response?.text()).toContain('cancelada');
    expect(fetcher.mock.calls.every(([input]) => typeof input === 'string')).toBe(true);
    const foreign = { ...resolve('s1'), model: { ...model, providerID: 'outro' } };
    await b.hook('experimental.model.resolve')(foreign);
    expect(foreign.model).toMatchObject({ providerID: 'outro', id: 'roteamento' });
    const unmatched = retry(event);
    await b.hook('retry')(unmatched);
    expect(unmatched.decision.retry).toBe(true);
  });

  it('bloqueia fallback em pausa e preserva erros terminais sem nova tentativa', async () => {
    writeConfig('{ "pool": ["claude-haiku-5-5"], "failover": { "enabled": true } }');
    const b = await boot(routed());
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'liste as letras A e B' } });
    const selected = resolve('s1');
    await b.hook('experimental.model.resolve')(selected);
    const original = request('s1', selected.model.id);
    const invalid = { ...original, request: new Request('https://example.test/v1/messages') };
    await b.hook('http.request')(invalid);
    expect(invalid.response).toBeUndefined();
    const upstream = vi.fn()
      .mockResolvedValueOnce(new Response('limite da conta', { status: 429 }))
      .mockRejectedValueOnce(new Error('falha de conexão'))
      .mockResolvedValueOnce(Response.json({ error: { type: 'overloaded_error' } }, { status: 503 }));
    vi.stubGlobal('fetch', upstream);
    await b.hook('http.request')(original);
    expect(original.response?.status).toBe(429);
    const broken = request('s1', selected.model.id);
    await b.hook('http.request')(broken);
    expect(await broken.response?.text()).toContain('Falha ao ler');
    const slow = request('s1', selected.model.id);
    await b.hook('http.request')(slow);
    const decision = retry(slow);
    await b.hook('retry')(decision);
    expect(decision.decision.retry).toBe(false);
    const duringCooldown = request('s1', selected.model.id);
    await b.hook('http.request')(duringCooldown);
    expect(await duringCooldown.response?.text()).toContain('pausa por latência');
    expect(upstream).toHaveBeenCalledTimes(3);
  });

});

describe('plugin: modo cibersegurança (gate HTTP e classificador)', () => {
  const chatRequest = (model: unknown, raw?: string): { model: { id: string }; request: Request; response?: Response } => ({
    model: { id: 'alias-local' },
    request: new Request('https://api.commandcode.ai/provider/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${CANARY}` },
      body: raw ?? JSON.stringify({ model }),
    }),
  });

  it('bloqueia com 403 uma chamada a modelo com controles de segurança', async () => {
    writeConfig('{ "securityMode": true }');
    const b = await boot(routed());
    const event = chatRequest('claude-haiku-5-5');
    await b.hook('http.request')(event);
    expect(event.response?.status).toBe(403);
    expect(await event.response?.text()).toContain('security_mode_blocked');
    expect(b.net.count('/chat/completions')).toBe(0);
  });

  it('deixa passar modelo liberado e bloqueia payload sem ID legível (falha fechada)', async () => {
    writeConfig('{ "securityMode": true }');
    const b = await boot(routed());
    const allowed = chatRequest('deepseek/deepseek-v4.1-flash');
    await b.hook('http.request')(allowed);
    expect(allowed.response).toBeUndefined();
    for (const event of [chatRequest(42), chatRequest(''), chatRequest('   '), chatRequest(undefined, 'não é json'), chatRequest(undefined, 'null')]) {
      await b.hook('http.request')(event);
      expect(event.response?.status).toBe(403);
    }
  });

  it('sem o modo, nenhuma checagem é feita', async () => {
    const b = await boot(routed());
    const event = chatRequest('claude-haiku-5-5');
    await b.hook('http.request')(event);
    expect(event.response).toBeUndefined();
  });

  it('pode ativar o modo ao recarregar e mantém a proteção se o arquivo ficar inválido', async () => {
    const b = await boot(routed());
    const initial = chatRequest('claude-haiku-5-5');
    await b.hook('http.request')(initial);
    expect(initial.response).toBeUndefined();
    writeConfig('{ "securityMode": true }');
    tick?.();
    await flush();
    const blocked = chatRequest('claude-haiku-5-5');
    await b.hook('http.request')(blocked);
    expect(blocked.response?.status).toBe(403);
    expect(await blocked.response?.text()).toContain('security_mode_blocked');
    writeConfig('{ inválido');
    tick?.();
    await flush();
    const stillBlocked = chatRequest('claude-haiku-5-5');
    await b.hook('http.request')(stillBlocked);
    expect(stillBlocked.response?.status).toBe(403);
    expect(await stillBlocked.response?.text()).toContain('security_mode_blocked');
  });

  it('o classificador usa só modelos liberados quando o modo está ativo', async () => {
    writeConfig('{ "securityMode": true }');
    const b = await boot(routed());
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'dá uma olhada nisso aí' } });
    await b.hook('experimental.model.resolve')({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento' } });
    const chats = b.net.calls.filter((c) => c.url.includes('/chat/completions'));
    expect(chats).toHaveLength(1);
    expect(JSON.parse(chats[0]?.body ?? '{}')).toMatchObject({ model: 'deepseek/deepseek-v4.1-flash' });
  });
});
