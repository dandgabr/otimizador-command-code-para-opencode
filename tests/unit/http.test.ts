import { describe, expect, it, vi } from 'vitest';
import { CircuitBreaker } from '../../src/adapters/breaker.ts';
import { HttpError, MAX_BODY_BYTES, parseRetryAfter, redact, requestText } from '../../src/adapters/http.ts';

const CANARY = 'sk-CANARY-abcdef123456';
const ok = (body: string, init: ResponseInit = {}): typeof fetch => vi.fn(() => Promise.resolve(new Response(body, init)));
const base = { allowedHosts: ['api.commandcode.ai'] };

describe('redact', () => {
  it.each([
    [`Authorization: Bearer ${CANARY}`],
    [`{"x-api-key":"${CANARY}"}`],
    [`token=${CANARY}`],
    [`api_key: ${CANARY}`],
    [`erro com ${CANARY} no meio`],
  ])('remove o canário de %j', (text) => {
    expect(redact(text)).not.toContain(CANARY);
    expect(redact(text)).not.toContain('abcdef123456');
  });

  it('remove valores literais passados em secrets, e ignora segredos curtos demais', () => {
    expect(redact('minha chave supersecreta aqui', ['supersecreta'])).toBe('minha chave *** aqui');
    expect(redact('abc def', ['ab'])).toBe('abc def');
  });
});

describe('requestText: segurança', () => {
  it('recusa host fora da allowlist sem chamar o fetch', async () => {
    const f = ok('{}');
    await expect(requestText('https://evil.example/x', { ...base, fetchImpl: f })).rejects.toThrow(/host não permitido/);
    expect(f).not.toHaveBeenCalled();
  });

  it('recusa http e URL inválida', async () => {
    await expect(requestText('http://api.commandcode.ai/x', base)).rejects.toThrow(/https/);
    await expect(requestText('não é url', base)).rejects.toThrow(/URL inválida/);
  });

  it('o subdomínio enganoso não passa na allowlist exata', async () => {
    await expect(requestText('https://api.commandcode.ai.evil.example/x', base)).rejects.toThrow(HttpError);
  });

  it('bloqueia redirecionamento (a chave não segue para outro host)', async () => {
    const f = ok('', { status: 302, headers: { location: 'https://evil.example' } });
    await expect(requestText('https://api.commandcode.ai/x', { ...base, fetchImpl: f })).rejects.toThrow(/redirecionamento/);
  });

  it('usa redirect: manual e envia o cabeçalho', async () => {
    const f = ok('{}');
    await requestText('https://api.commandcode.ai/x', { ...base, fetchImpl: f, headers: { authorization: 'Bearer x' } });
    const init = (f as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]?.[1];
    expect(init?.redirect).toBe('manual');
  });

  it('a mensagem de erro de rede nunca contém a chave', async () => {
    const f = vi.fn(() => Promise.reject(new Error(`connect falhou com Authorization: Bearer ${CANARY}`))) as unknown as typeof fetch;
    const err = await requestText('https://api.commandcode.ai/x', { ...base, fetchImpl: f, secrets: [CANARY] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as Error).message).not.toContain(CANARY);
    expect((err as Error).message).not.toContain('abcdef123456');
  });
});

describe('requestText: comportamento', () => {
  it('devolve status e texto sem lançar em 4xx/5xx', async () => {
    const r = await requestText('https://api.commandcode.ai/x', { ...base, fetchImpl: ok('{"e":1}', { status: 403 }) });
    expect(r).toMatchObject({ status: 403, ok: false, text: '{"e":1}' });
  });

  it('limita o tamanho do corpo', async () => {
    const big = 'a'.repeat(MAX_BODY_BYTES + 5000);
    const r = await requestText('https://api.commandcode.ai/x', { ...base, fetchImpl: ok(big) });
    expect(r.text.length).toBe(MAX_BODY_BYTES);
  });

  it('aborta por timeout', async () => {
    const slow = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'TimeoutError')));
    })) as unknown as typeof fetch;
    await expect(requestText('https://api.commandcode.ai/x', { ...base, fetchImpl: slow, timeoutMs: 20 })).rejects.toThrow(/falha de rede/);
  });

  it('lê retry-after em segundos', async () => {
    const r = await requestText('https://api.commandcode.ai/x', { ...base, fetchImpl: ok('', { status: 429, headers: { 'retry-after': '7' } }) });
    expect(r.retryAfterMs).toBe(7000);
  });
});

describe('parseRetryAfter', () => {
  it('segundos, data HTTP, passado, inválido e ausente', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    expect(parseRetryAfter('30', now)).toBe(30_000);
    expect(parseRetryAfter('Thu, 17 Dec 2026 12:00:10 GMT', now)).toBe(10_000);
    expect(parseRetryAfter('Thu, 17 Dec 2026 11:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('-5', now)).toBeUndefined();
    expect(parseRetryAfter('abc', now)).toBeUndefined();
    expect(parseRetryAfter(null, now)).toBeUndefined();
    expect(parseRetryAfter('  ', now)).toBeUndefined();
  });
});

describe('CircuitBreaker', () => {
  it('abre depois de 3 falhas seguidas, avisa uma vez e reabre após o resfriamento', () => {
    const b = new CircuitBreaker(3, 1000);
    expect(b.failure(0)).toBe(false);
    expect(b.failure(1)).toBe(false);
    expect(b.failure(2)).toBe(true);
    expect(b.canTry(500)).toBe(false);
    expect(b.canTry(1002)).toBe(true);
  });

  it('um sucesso zera a contagem', () => {
    const b = new CircuitBreaker(2, 1000);
    b.failure(0);
    b.success();
    expect(b.failure(1)).toBe(false);
    expect(b.canTry(2)).toBe(true);
  });
});
