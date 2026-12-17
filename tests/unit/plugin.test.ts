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
    expect([...b.h.hooks.keys()].sort()).toEqual(['experimental.model.resolve', 'http.response', 'model.request', 'prompt']);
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

  it('sem a tabela de qualidade o plugin não registra nada e não chama a rede', async () => {
    sys.failQuality = true;
    const b = await boot(routed());
    expect(b.cleanup).toBeUndefined();
    expect(b.h.hooks.size).toBe(0);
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

describe('plugin: gasto on-demand sem ledger (falha segura)', () => {
  it('mesmo com onDemand=auto e teto alto, o Opus nunca é escolhido: o gasto de hoje é desconhecido', async () => {
    writeConfig('{ "onDemand": "auto", "dailyOnDemandCapUsd": 100, "classifier": { "enabled": false } }');
    const models = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'deepseek/deepseek-v4.1-flash', 'claude-opus-5-5', 'roteamento'].map((id) => ({ providerID: 'commandcode', id }));
    const b = await boot({ ...routed(), models });
    await b.hook('prompt')({ sessionID: 's1', prompt: { text: 'planeje a arquitetura do roadmap, decisão crítica e irreversível' } });
    b.h.runCommandTransform();
    await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router tier 4' } });
    const e = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'commandcode', id: 'roteamento', variant: 'qualidade' } };
    await b.hook('experimental.model.resolve')(e);
    expect(e.model.id).not.toBe('claude-opus-5-5');
    expect(e.model.id).not.toBe('roteamento');
    await b.h.commands[0]?.execute({ sessionID: 's1', prompt: { text: '/router why' } });
    expect(lastText(b)).toContain('tarefa crítica: claude-opus-5-5 renderia mais');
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
