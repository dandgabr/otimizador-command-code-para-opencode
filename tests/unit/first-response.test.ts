import { afterEach, describe, expect, it, vi } from 'vitest';
import { firstResponse } from '../../src/plugin/first-response.ts';

const url = 'https://api.commandcode.ai/provider/v1/messages';
const encoder = new TextEncoder();
const sse = { 'content-type': 'text/event-stream' };
const frame = (value: unknown): string => `data: ${JSON.stringify(value)}\r\n\r\n`;

afterEach(() => vi.unstubAllGlobals());

describe('prazo até a primeira resposta útil', () => {
  it.each([
    { choices: [{ delta: { tool_calls: [{ id: 'tool-1' }] } }] },
    { choices: [{ delta: { function_call: { name: 'read' } } }] },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'OK' } },
    { type: 'content_block_start', content_block: { type: 'tool_use' } },
    { type: 'response.output_text.delta', delta: 'OK' },
    { type: 'response.output_item.added', item: { type: 'function_call' } },
  ])('preserva os bytes do stream ao reconhecer %j', async (event) => {
    const head = ': ping\r\n\r\n' + frame({ choices: [{ delta: { reasoning_content: 'pensando' } }] });
    const body = head + frame(event) + 'data: [DONE]\n\n';
    const split = head.length + 7;
    const tail = 'data: [DONE]\n\n';
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body.slice(0, split)));
        controller.enqueue(encoder.encode(body.slice(split, -tail.length)));
        controller.enqueue(encoder.encode(tail));
        controller.close();
      },
    }), { headers: sse })));
    const result = await firstResponse(new Request(url), 1000);
    expect(result).toHaveProperty('firstMs');
    if ('response' in result) expect(await result.response.text()).toBe(body);
  });

  it.each([
    { status: 502, error: { code: 'model_temporarily_unavailable' } },
    { status: 503, error: { type: 'overloaded_error' } },
  ])('distingue sobrecarga HTTP $status', async ({ status, error }) => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ error }, { status })));
    expect(await firstResponse(new Request(url), 1000)).toMatchObject({ failure: 'provedor sobrecarregado' });
  });

  it('trata sobrecarga SSE antes de texto e preserva eventos após a primeira saída', async () => {
    const error = frame({ type: 'error', error: { type: 'overloaded_error' } });
    const generic = frame({ type: 'error', error: { type: 'permission_error' } });
    const output = frame({ type: 'response.output_text.delta', delta: 'OK' });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(error, { headers: sse }))
      .mockResolvedValueOnce(new Response(output + error, { headers: sse }))
      .mockResolvedValueOnce(new Response(generic, { headers: sse })));
    const req = new Request(url);
    expect(await firstResponse(req, 1000)).toMatchObject({ failure: 'provedor sobrecarregado' });
    expect(await firstResponse(req, 1000)).toHaveProperty('firstMs');
    const denied = await firstResponse(req, 1000);
    expect(denied).not.toHaveProperty('firstMs');
    if ('response' in denied) expect(await denied.response.text()).toBe(generic);
  });

  it('repassa 429 e erros 503 genéricos sem marcá-los como sobrecarga do modelo', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { type: 'quota' } }, { status: 429 }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    const req = new Request(url);
    expect(await firstResponse(req, 1000)).toMatchObject({ response: { status: 429 } });
    expect(await firstResponse(req, 1000)).toMatchObject({ response: { status: 503 } });
  });

  it('repassa respostas sem streaming e streams vazios', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ text: 'OK' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(': ping\n\n', { headers: sse }));
    vi.stubGlobal('fetch', fetcher);
    const req = new Request(url);
    expect(await firstResponse(req, 1000)).toHaveProperty('firstMs');
    expect(await firstResponse(req, 1000)).toMatchObject({ response: { status: 204 } });
    const empty = await firstResponse(req, 1000);
    expect(empty).not.toHaveProperty('firstMs');
    if ('response' in empty) expect(await empty.response.text()).toBe(': ping\n\n');
  });

  it('permite cancelar o stream entregue e rejeita preâmbulo excessivo', async () => {
    let notified = false;
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode(frame({ type: 'response.output_text.delta', delta: 'OK' }))); },
        cancel() { notified = true; },
      }), { headers: sse }))
      .mockResolvedValueOnce(new Response('x'.repeat(1024 * 1024 + 1), { headers: sse })));
    const result = await firstResponse(new Request(url), 1000);
    if ('response' in result) await result.response.body?.cancel();
    expect(notified).toBe(true);
    await expect(firstResponse(new Request(url), 1000)).rejects.toThrow('1 MiB');
  });
});
