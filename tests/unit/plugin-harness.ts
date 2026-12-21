import { readFileSync } from 'node:fs';
import { vi } from 'vitest';

/** Chave falsa com marca inconfundível: se aparecer em qualquer saída, houve vazamento. */
export const CANARY = 'sk-CANARY-0123456789abcdefghij';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as unknown;

/** Faixa de respostas do `fetch` falso, por rota. */
export interface FetchPlan {
  catalog?: () => Response;
  credits?: () => Response;
  subscriptions?: () => Response;
  chat?: () => Response;
}

/** Chamada registrada no `fetch` falso. */
export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
export const jsonResponse = json;

/** `fetch` falso com as respostas dos fixtures; nunca toca a rede. */
export function fakeFetch(plan: FetchPlan = {}): { fetch: typeof fetch; calls: FetchCall[]; count(part: string): number } {
  const calls: FetchCall[] = [];
  const impl = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, method: init?.method ?? 'GET', headers: { ...(init?.headers as Record<string, string> | undefined) }, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.includes('/provider/v1/models')) return Promise.resolve((plan.catalog ?? (() => json(fixture('catalog.json'))))());
    if (url.includes('/v1/billing/credits')) return Promise.resolve((plan.credits ?? (() => json(fixture('billing-credits.json'))))());
    if (url.includes('/v1/billing/subscriptions')) return Promise.resolve((plan.subscriptions ?? (() => json(fixture('billing-subscription.json'))))());
    if (url.includes('/chat/completions')) return Promise.resolve((plan.chat ?? (() => json({ choices: [{ message: { content: '{"tier":2,"category":"geracao"}' } }] })))());
    return Promise.reject(new Error(`rota inesperada no fetch falso: ${url}`));
  };
  const fn = vi.fn(impl) as unknown as typeof fetch;
  return { fetch: fn, calls, count: (part) => calls.filter((c) => c.url.includes(part)).length };
}

/** Modelo do editor falso (`ctx.model.transform`). */
export interface FakeModel {
  name?: string;
  modelID?: string;
  capabilities: unknown;
  cost: unknown;
  limit: { context: number; output?: number };
  variants?: { id: string }[];
}

/** Editor falso de modelos. */
export function fakeEditor(initial: Record<string, FakeModel>): { editor: unknown; store: Map<string, FakeModel> } {
  const store = new Map<string, FakeModel>(Object.entries(initial));
  const editor = {
    get: (provider: string, id: string): FakeModel | undefined => store.get(`${provider}/${id}`),
    update: (provider: string, id: string, fn: (m: FakeModel) => void): void => {
      const key = `${provider}/${id}`;
      const m = store.get(key) ?? { capabilities: {}, cost: {}, limit: { context: 0 } };
      fn(m);
      store.set(key, m);
    },
  };
  return { editor, store };
}

/** Opções do contexto falso. */
export interface CtxOptions {
  connection?: 'ok' | 'none' | 'throws' | 'not-key' | 'empty-key';
  models?: readonly { providerID?: string; id?: string; modelID?: string }[] | 'throws';
  sessions?: Record<string, { model?: { id?: string; providerID?: string }; parentID?: string }>;
  sessionGetThrows?: boolean;
  permissionAssert?: 'allow' | 'deny' | 'none';
}

type AnyFn = (...args: never[]) => unknown;

/** Contexto falso do host OpenCode: registra hooks e comandos em vez de executá-los. */
export function fakeCtx(o: CtxOptions = {}): {
  ctx: unknown;
  hooks: Map<string, { fn: AnyFn; opts: unknown }>;
  synthetic: ReturnType<typeof vi.fn>;
  runModelTransform(editor: unknown): void;
  commands: { name: string; description: string; execute: (a: { sessionID: unknown; prompt: { text: string } }) => Promise<void> }[];
  runCommandTransform(): void;
} {
  const hooks = new Map<string, { fn: AnyFn; opts: unknown }>();
  const synthetic = vi.fn(() => Promise.resolve());
  let modelTransform: ((editor: unknown) => void) | undefined;
  let commandTransform: ((editor: unknown) => void) | undefined;
  const commands: { name: string; description: string; execute: (a: { sessionID: unknown; prompt: { text: string } }) => Promise<void> }[] = [];
  const conn = o.connection ?? 'ok';
  const ctx = {
    integration: {
      connection: {
        active: (): Promise<unknown> => {
          if (conn === 'throws') return Promise.reject(new Error(`falha do host com ${CANARY}`));
          return Promise.resolve(conn === 'none' ? undefined : { id: 'conn-1' });
        },
        resolve: (): Promise<unknown> => {
          if (conn === 'not-key') return Promise.resolve({ type: 'oauth', token: CANARY });
          if (conn === 'empty-key') return Promise.resolve({ type: 'key', key: '' });
          return Promise.resolve({ type: 'key', key: CANARY });
        },
      },
    },
    model: {
      list: (): Promise<unknown> => {
        if (o.models === 'throws') return Promise.reject(new Error('lista indisponível'));
        const data = o.models ?? [
          { providerID: 'commandcode', id: 'claude-sonnet-5-5', modelID: 'claude-sonnet-5-5' },
          { providerID: 'commandcode', id: 'claude-haiku-5-5' },
          { providerID: 'commandcode', modelID: 'deepseek/deepseek-v4.1-flash' },
          { providerID: 'commandcode', id: 'roteamento' },
          { providerID: 'outro', id: 'gpt-x', modelID: 'gpt-x' },
        ];
        return Promise.resolve({ data });
      },
      transform: (fn: (editor: unknown) => void): Promise<void> => {
        modelTransform = fn;
        return Promise.resolve();
      },
    },
    session: {
      get: ({ sessionID }: { sessionID: string }): Promise<unknown> => {
        if (o.sessionGetThrows === true) return Promise.reject(new Error('sessão indisponível'));
        return Promise.resolve(o.sessions?.[sessionID]);
      },
      hook: (name: string, fn: AnyFn, opts?: unknown): Promise<void> => {
        hooks.set(name, { fn, opts });
        return Promise.resolve();
      },
      synthetic,
    },
    command: {
      transform: (fn: (editor: unknown) => void): Promise<void> => {
        commandTransform = fn;
        return Promise.resolve();
      },
    },
    permission: o.permissionAssert === 'none'
      ? {}
      : {
          assert: (): Promise<void> =>
            o.permissionAssert === 'deny' ? Promise.reject(new Error('recusado')) : Promise.resolve(),
        },
  };
  return {
    ctx,
    hooks,
    synthetic,
    commands,
    runModelTransform: (editor) => { modelTransform?.(editor); },
    runCommandTransform: () => { commandTransform?.({ add: (c: (typeof commands)[number]) => commands.push(c) }); },
  };
}

/** Espera as promessas pendentes (I/O falso) terminarem. */
export async function flush(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => { setImmediate(r); });
}
