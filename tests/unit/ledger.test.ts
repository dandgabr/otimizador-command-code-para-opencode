import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractUsageFromBody, LEDGER_FILE, readSpentToday, recordOnDemandSpend } from '../../src/adapters/ledger.ts';
import { localDayKey } from '../../src/core/policy.ts';

const dirs: string[] = [];
const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ccr-ledger-'));
  dirs.push(d);
  return d;
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('ledger de gasto on-demand', () => {
  const day1 = new Date(2026, 11, 21, 10, 0, 0);
  const day1Late = new Date(2026, 11, 21, 23, 59, 59);
  const day2 = new Date(2026, 11, 22, 0, 0, 1);

  it('arquivo ausente devolve 0; soma persiste com modo 0600 e vira na meia-noite local', () => {
    const dir = makeDir();
    expect(readSpentToday(dir, day1)).toBe(0);
    expect(recordOnDemandSpend(dir, 1.5, day1)).toBeCloseTo(1.5, 10);
    expect(recordOnDemandSpend(dir, 0.25, day1Late)).toBeCloseTo(1.75, 10);
    expect(readSpentToday(dir, day1Late)).toBeCloseTo(1.75, 10);
    const p = join(dir, LEDGER_FILE);
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(p, 'utf8'))).toMatchObject({ day: localDayKey(day1) });
    // Virada do dia local zera a leitura e o próximo registro recomeça do zero.
    expect(readSpentToday(dir, day2)).toBe(0);
    expect(recordOnDemandSpend(dir, 0.5, day2)).toBeCloseTo(0.5, 10);
    expect(readSpentToday(dir, day2)).toBeCloseTo(0.5, 10);
  });

  it('rejeita valores inválidos ou não positivos', () => {
    const dir = makeDir();
    for (const v of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(recordOnDemandSpend(dir, v, day1)).toBeUndefined();
    }
  });

  it('falha segura: JSON inválido, esquema inválido ou symlink devolvem undefined e não são sobrescritos', () => {
    const dir = makeDir();
    const p = join(dir, LEDGER_FILE);
    writeFileSync(p, '{ quebrado');
    expect(readSpentToday(dir, day1)).toBeUndefined();
    expect(recordOnDemandSpend(dir, 1, day1)).toBeUndefined();
    expect(readFileSync(p, 'utf8')).toBe('{ quebrado');

    writeFileSync(p, JSON.stringify({ day: '2026-02-31', spentUsd: 1 }));
    expect(readSpentToday(dir, day1)).toBeUndefined();

    writeFileSync(p, JSON.stringify({ day: 'data-invalida', spentUsd: 1 }));
    expect(readSpentToday(dir, day1)).toBeUndefined();

    writeFileSync(p, JSON.stringify({ day: localDayKey(day1), spentUsd: -5 }));
    expect(readSpentToday(dir, day1)).toBeUndefined();

    // Diretório (arquivo não regular) no lugar do ledger falha seguro.
    const dir3 = makeDir();
    mkdirSync(join(dir3, LEDGER_FILE));
    expect(readSpentToday(dir3, day1)).toBeUndefined();

    // Overflow em soma acima de Number.MAX_VALUE não corrompe o arquivo.
    const dir4 = makeDir();
    expect(recordOnDemandSpend(dir4, Number.MAX_VALUE, day1)).toBe(Number.MAX_VALUE);
    expect(recordOnDemandSpend(dir4, Number.MAX_VALUE, day1)).toBeUndefined();

    const dir2 = makeDir();
    const target = join(dir2, 'alvo.json');
    writeFileSync(target, JSON.stringify({ day: localDayKey(day1), spentUsd: 0 }));
    symlinkSync(target, join(dir2, LEDGER_FILE));
    expect(readSpentToday(dir2, day1)).toBeUndefined();
  });

  it('erro ao gravar devolve undefined sem lançar exceção', () => {
    const missing = join(makeDir(), 'nao-existe');
    expect(recordOnDemandSpend(missing, 1, day1)).toBeUndefined();
  });
});

describe('extractUsageFromBody', () => {
  it('lê formato OpenAI com cache sem cobrar tokens em cache duas vezes', () => {
    const body = JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 40 } } });
    expect(extractUsageFromBody(body)).toEqual({ input: 60, output: 50, cacheRead: 40, cacheWrite: 0 });
  });

  it('lê formato OpenAI sem prompt_tokens_details', () => {
    const body = JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 20 } });
    expect(extractUsageFromBody(body)).toEqual({ input: 10, output: 20, cacheRead: 0, cacheWrite: 0 });
  });

  it('lê formato Anthropic com leitura e escrita de cache', () => {
    const body = JSON.stringify({ usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 10, cache_creation_input_tokens: 5 } });
    expect(extractUsageFromBody(body)).toEqual({ input: 120, output: 30, cacheRead: 10, cacheWrite: 5 });
  });

  it('lê formato Anthropic sem campos de cache', () => {
    const body = JSON.stringify({ usage: { input_tokens: 12, output_tokens: 3 } });
    expect(extractUsageFromBody(body)).toEqual({ input: 12, output: 3, cacheRead: 0, cacheWrite: 0 });
  });

  it('lê o último bloco com usage em stream SSE', () => {
    const sse = [
      'event: message',
      'data: {"choices":[]}',
      'data: not-json',
      'data: null',
      'data: {"usage":{"prompt_tokens":10,"completion_tokens":5}}',
      'data: {"usage":{"prompt_tokens":10,"completion_tokens":25}}',
      'data: [DONE]',
      '',
    ].join('\n');
    expect(extractUsageFromBody(sse)).toEqual({ input: 10, output: 25, cacheRead: 0, cacheWrite: 0 });
  });

  it('mescla message_start e message_delta no stream SSE Anthropic', () => {
    const sse = [
      'event: message_start',
      'data: {"type":"message_start","message":{"usage":{"input_tokens":80,"cache_read_input_tokens":20,"output_tokens":0}}}',
      'event: message_delta',
      'data: {"type":"message_delta","usage":{"output_tokens":45}}',
      'data: {"type":"ping"}',
      '',
    ].join('\n');
    expect(extractUsageFromBody(sse)).toEqual({ input: 80, output: 45, cacheRead: 20, cacheWrite: 0 });
  });

  it('devolve undefined quando não há usage válido', () => {
    expect(extractUsageFromBody('null')).toBeUndefined();
    expect(extractUsageFromBody('{}')).toBeUndefined();
    expect(extractUsageFromBody('{"usage":null}')).toBeUndefined();
    expect(extractUsageFromBody('{"usage":{"prompt_tokens":-1,"completion_tokens":2}}')).toBeUndefined();
    expect(extractUsageFromBody('data: {"choices":[{"delta":{}}]}\n')).toBeUndefined();
    expect(extractUsageFromBody('texto solto')).toBeUndefined();
  });
});
