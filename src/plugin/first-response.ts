import { z } from 'zod';
import { requestStream } from '../adapters/http.ts';

const text = z.string().trim().min(1);
const chatDelta = z.object({ choices: z.array(z.object({ delta: z.union([
  z.object({ content: text }),
  z.object({ tool_calls: z.array(z.unknown()).min(1) }),
  z.object({ function_call: z.object({ name: text }) }),
]) })).min(1) });
const usefulEvent = z.union([
  chatDelta,
  z.object({ type: z.literal('content_block_delta'), delta: z.object({ type: z.literal('text_delta'), text }) }),
  z.object({ type: z.literal('content_block_start'), content_block: z.object({ type: z.literal('tool_use') }) }),
  z.object({ type: z.literal('response.output_text.delta'), delta: text }),
  z.object({ type: z.literal('response.output_item.added'), item: z.object({ type: z.literal('function_call') }) }),
]);
const unavailable = z.union([
  z.object({ error: z.object({ code: z.enum(['model_temporarily_unavailable', 'upstream_unavailable']) }) }),
  z.object({ error: z.object({ type: z.literal('overloaded_error') }) }),
]);

type Result =
  | { response: Response; firstMs?: number }
  | { failure: 'tempo limite' | 'provedor sobrecarregado'; elapsedMs: number };

/** Aguarda texto ou ferramenta, preservando os bytes SSE para o driver do OpenCode. */
export async function firstResponse(request: Request, timeoutMs: number): Promise<Result> {
  const start = performance.now();
  const deadline = AbortSignal.timeout(timeoutMs);
  const transport = new AbortController();
  const signal = AbortSignal.any([request.signal, transport.signal]);
  const abort = (): void => transport.abort(deadline.reason);
  deadline.addEventListener('abort', abort, { once: true });
  try {
    const response = await requestStream(request, signal);
    if (!response.ok) {
      if ([502, 503].includes(response.status) && unavailable.safeParse(await response.clone().json().catch(() => undefined)).success) {
        transport.abort();
        return { failure: 'provedor sobrecarregado', elapsedMs: performance.now() - start };
      }
      return { response };
    }
    if (response.body === null || !response.headers.get('content-type')?.includes('text/event-stream')) {
      const buffer = await response.arrayBuffer();
      return { response: new Response(response.body === null ? null : buffer, response), firstMs: performance.now() - start };
    }

    const upstream = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    const decoder = new TextDecoder();
    const prefix: Uint8Array[] = [];
    let pending = '';
    let buffered = 0;
    for (;;) {
      const item = await upstream.read();
      if (item.done) {
        return { response: new Response(Buffer.concat(prefix), response) };
      }
      prefix.push(item.value);
      buffered += item.value.byteLength;
      if (buffered > 1024 * 1024) {
        transport.abort();
        throw new Error('Preâmbulo SSE excedeu 1 MiB.');
      }
      pending += decoder.decode(item.value, { stream: true });
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop() as string; // split sempre produz ao menos um elemento
      const first = frames.map(frameKind).find((kind) => kind !== undefined);
      if (first === undefined) continue;
      if (first === 'overload') {
        transport.abort();
        return { failure: 'provedor sobrecarregado', elapsedMs: performance.now() - start };
      }

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of prefix) controller.enqueue(chunk);
          prefix.length = 0;
        },
        async pull(controller) {
          const next = await upstream.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        async cancel(reason: unknown) {
          transport.abort(reason);
          await upstream.cancel(reason);
        },
      });
      return {
        response: new Response(stream, response),
        ...(first === 'useful' ? { firstMs: performance.now() - start } : {}),
      };
    }
  } catch (error) {
    if (request.signal.aborted || !deadline.aborted) {
      transport.abort();
      throw error;
    }
    return { failure: 'tempo limite', elapsedMs: performance.now() - start };
  } finally {
    deadline.removeEventListener('abort', abort);
  }
}

function frameKind(frame: string): 'useful' | 'overload' | 'terminal' | undefined {
  const payload = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
  try {
    const data: unknown = JSON.parse(payload);
    if (unavailable.safeParse(data).success) return 'overload';
    if (usefulEvent.safeParse(data).success) return 'useful';
    return z.object({ type: z.literal('error') }).safeParse(data).success ? 'terminal' : undefined;
  } catch {
    return payload === '[DONE]' ? 'terminal' : undefined;
  }
}
