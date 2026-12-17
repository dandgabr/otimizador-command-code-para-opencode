/**
 * Camada HTTP mínima e segura: host em allowlist, sem redirecionamento, com timeout,
 * corpo limitado e segredos sempre redigidos em erros.
 */

/** Tamanho máximo de corpo lido (2 MiB). */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

/**
 * Remove segredos conhecidos de um texto.
 *
 * Cobre cabeçalhos `Bearer`, tokens `sk-…`, pares `authorization`/`x-api-key`/`api[_-]?key` e
 * qualquer valor passado em `secrets`.
 *
 * @param text - Texto que pode conter segredos.
 * @param secrets - Valores literais a remover (ignorados se muito curtos).
 * @returns Texto sem os segredos.
 */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text
    .replace(/Bearer\s+[^\s"',}]+/gi, 'Bearer ***')
    .replace(/\bsk-[A-Za-z0-9_-]{4,}/g, 'sk-***')
    .replace(/((?:authorization|x-api-key|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1***');
  for (const s of secrets) {
    if (s.length >= 6) out = out.split(s).join('***');
  }
  return out;
}

/** Erro de HTTP já sem segredos. */
export class HttpError extends Error {
  /** Status HTTP, ou 0 se a requisição nem chegou a ter resposta. */
  readonly status: number;

  /**
   * @param message - Mensagem (será redigida pelo chamador de {@link requestText}).
   * @param status - Status HTTP ou 0.
   */
  constructor(message: string, status: number) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/** Opções de {@link requestText}. */
export interface RequestOptions {
  /** Hosts permitidos, exatos (ex.: `api.commandcode.ai`). */
  readonly allowedHosts: readonly string[];
  /** Método HTTP (padrão `GET`). */
  readonly method?: 'GET' | 'POST';
  /** Cabeçalhos. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Corpo (já serializado). */
  readonly body?: string;
  /** Timeout em ms (padrão 5000). */
  readonly timeoutMs?: number;
  /** `fetch` injetável, para testes. */
  readonly fetchImpl?: typeof fetch;
  /** Valores secretos a redigir em mensagens de erro. */
  readonly secrets?: readonly string[];
}

/** Resposta lida por {@link requestText}. */
export interface TextResponse {
  /** Status HTTP. */
  readonly status: number;
  /** `true` se o status for 2xx. */
  readonly ok: boolean;
  /** Corpo como texto (até {@link MAX_BODY_BYTES}). */
  readonly text: string;
  /** Cabeçalho `retry-after` em ms, se houver. */
  readonly retryAfterMs?: number;
}

/** Converte `Retry-After` (segundos ou data HTTP) em ms. */
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - nowMs) : undefined;
}

/**
 * Faz uma requisição e devolve o corpo como texto.
 *
 * Só aceita `https` e hosts da allowlist, nunca segue redirecionamento e redige segredos nos erros.
 *
 * @param url - URL absoluta.
 * @param opts - Opções.
 * @returns Status e corpo. Status não-2xx **não** lança; o chamador decide.
 * @throws {HttpError} Em host ou protocolo proibido, redirecionamento, timeout ou falha de rede.
 */
export async function requestText(url: string, opts: RequestOptions): Promise<TextResponse> {
  const secrets = opts.secrets ?? [];
  const fail = (msg: string, status = 0): HttpError => new HttpError(redact(msg, secrets), status);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw fail('URL inválida');
  }
  if (parsed.protocol !== 'https:') throw fail('apenas https é permitido');
  if (!opts.allowedHosts.includes(parsed.hostname)) throw fail(`host não permitido: ${parsed.hostname}`);

  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url, {
      method: opts.method ?? 'GET',
      redirect: 'manual',
      ...(opts.headers === undefined ? {} : { headers: { ...opts.headers } }),
      ...(opts.body === undefined ? {} : { body: opts.body }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
    });
  } catch (e) {
    throw fail(`falha de rede: ${e instanceof Error ? e.message : 'desconhecida'}`);
  }
  if (res.status >= 300 && res.status < 400) throw fail('redirecionamento bloqueado', res.status);

  const raw = await res.arrayBuffer();
  const text = new TextDecoder().decode(raw.byteLength > MAX_BODY_BYTES ? raw.slice(0, MAX_BODY_BYTES) : raw);
  const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'), Date.now());
  return { status: res.status, ok: res.ok, text, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
}

/** Envia uma requisição de streaming já validada pelo chamador e recusa redirecionamentos. */
export function requestStream(request: Request, signal: AbortSignal): Promise<Response> {
  return fetch(request, { signal, redirect: 'error' });
}
