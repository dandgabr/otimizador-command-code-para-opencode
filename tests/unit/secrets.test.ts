import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { fetchAccount } from '../../src/adapters/commandcode/billing.ts';
import { classifyWithLlm } from '../../src/adapters/commandcode/classifier.ts';
import { HttpError, redact, requestText } from '../../src/adapters/http.ts';
import { check } from './helpers.ts';

const KEY = 'sk-CANARY-0123456789abcdefghij';
const HOSTS = ['api.commandcode.ai'];

describe('redact: o canário nunca sobrevive', () => {
  const contexts = [
    (k: string): string => `Authorization: Bearer ${k}`,
    (k: string): string => `{"authorization":"${k}"}`,
    (k: string): string => `x-api-key: ${k}`,
    (k: string): string => `api_key=${k}&x=1`,
    (k: string): string => `apiKey: "${k}"`,
    (k: string): string => `falha com ${k} no meio`,
    (k: string): string => k,
  ];

  it.each(contexts.map((c, i) => [i, c] as const))('contexto %i, com a lista de segredos', (_i, ctx) => {
    expect(redact(ctx(KEY), [KEY])).not.toContain('CANARY');
  });

  it.each(contexts.map((c, i) => [i, c] as const))('contexto %i, só pelos padrões (sem lista)', (_i, ctx) => {
    expect(redact(ctx(KEY))).not.toContain('CANARY');
  });

  it('propriedade: qualquer texto ao redor, o segredo da lista é removido', () => {
    check(fc.property(fc.string({ maxLength: 40 }), fc.string({ maxLength: 40 }), (pre, post) => !redact(`${pre}${KEY}${post}`, [KEY]).includes(KEY)));
  });

  it('segredo repetido várias vezes é removido em todas as ocorrências', () => {
    expect(redact(`${KEY} ${KEY}\n${KEY}`, [KEY])).not.toContain('CANARY');
  });
});

describe('erros de rede, HTTP e billing não carregam a chave', () => {
  const opts = { allowedHosts: HOSTS, secrets: [KEY], headers: { authorization: `Bearer ${KEY}` } };

  it.each([
    ['rede', (): Promise<Response> => Promise.reject(new Error(`ECONNRESET enviando Bearer ${KEY}`))],
    ['host', (): Promise<Response> => Promise.reject(new Error(`getaddrinfo falhou para ${KEY}.evil.example`))],
    ['redirecionamento', (): Promise<Response> => Promise.resolve(new Response(null, { status: 302, headers: { location: `https://evil.example/?k=${KEY}` } }))],
  ])('%s', async (_n, impl) => {
    const f = vi.fn(impl) as unknown as typeof fetch;
    const err = await requestText('https://api.commandcode.ai/x', { ...opts, fetchImpl: f }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).message).not.toContain('CANARY');
    expect(JSON.stringify(err)).not.toContain('CANARY');
    expect((err as HttpError).stack).not.toContain('CANARY');
  });

  it('URL proibida com a chave no caminho não vaza na mensagem de erro', async () => {
    const err = await requestText(`https://evil.example/${KEY}`, { ...opts, fetchImpl: vi.fn() }).catch((e: unknown) => e);
    expect((err as HttpError).message).not.toContain('CANARY');
  });

  it('billing 401/404/500 com corpo ecoando a chave: a exceção não a contém', async () => {
    for (const status of [401, 404, 500]) {
      const f = vi.fn(() => Promise.resolve(new Response(`token ${KEY} recusado`, { status }))) as unknown as typeof fetch;
      const err = await fetchAccount(KEY, 0, f).catch((e: unknown) => e);
      expect((err as Error).message).not.toContain('CANARY');
      expect((err as Error).stack).not.toContain('CANARY');
    }
  });

  it('o classificador devolve undefined e nunca expõe a chave em falhas', async () => {
    const f = vi.fn(() => Promise.reject(new Error(`falha ${KEY}`))) as unknown as typeof fetch;
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    expect(await classifyWithLlm({ prompt: 'x', apiKey: KEY, model: 'm', timeoutMs: 100, fetchImpl: f })).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
