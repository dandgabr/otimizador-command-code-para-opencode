/**
 * Interpretação dos erros HTTP da Command Code (403, 429, 400).
 * Aceita o formato OpenAI (`{error:{message,code,type}}`) e o da Anthropic
 * (`{type:'error',error:{type,message}}`), além de texto puro.
 */

/** Janela de limite informada pela API. */
export type LimitWindow = 'fiveHour' | 'weekly' | 'daily';

/** Erro reconhecido do provider. */
export type ProviderError =
  | { readonly kind: 'model_not_in_plan'; readonly minimumPlan?: string; readonly message: string }
  | { readonly kind: 'rate_limited'; readonly window?: LimitWindow; readonly resetAtMs?: number; readonly message: string }
  | { readonly kind: 'insufficient_credits'; readonly message: string }
  | { readonly kind: 'usage_exceeded'; readonly message: string }
  | { readonly kind: 'premium_credits_exhausted'; readonly message: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Converte um instante de reset (segundos, milissegundos ou ISO) em ms desde a época. */
export function toEpochMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e11 ? value * 1000 : value;
  if (typeof value === 'string') {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) return toEpochMs(asNumber); // "" e "  " viram 0 e caem em `undefined`
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Normaliza o nome de um plano citado numa mensagem ("Provider", "Max 10×", "Pro") para o
 * identificador usado no catálogo (`individual-provider`, `individual-max`, `individual-pro`).
 */
export function planFromMessageName(name: string): string | undefined {
  const n = name.trim().toLowerCase();
  const word = /^(go|goat|pro|provider|max|ultra)\b/.exec(n)?.[1];
  if (word !== undefined) return `individual-${word}`;
  if (n.startsWith('team')) return 'teams-pro';
  return undefined;
}

/**
 * Interpreta a resposta de erro de uma chamada ao provider.
 *
 * @param status - Status HTTP.
 * @param body - Corpo da resposta (JSON ou texto). Nunca lança exceção.
 * @returns O erro reconhecido, ou `undefined` se não for um erro de plano, limite ou crédito.
 */
export function parseProviderError(status: number, body: string): ProviderError | undefined {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    /* corpo que não é JSON: segue só com o texto */
  }
  const err = isRecord(json) && isRecord(json['error']) ? json['error'] : isRecord(json) ? json : undefined;
  const message = typeof err?.['message'] === 'string' ? err['message'] : body.slice(0, 500);
  const code = typeof err?.['code'] === 'string' ? err['code'] : undefined;

  if (/MODEL_NOT_IN_PLAN/.test(message)) {
    const named = /available in (.+?) (?:and above|plans?)\b/i.exec(message)?.[1];
    const minimumPlan = named === undefined ? undefined : planFromMessageName(named);
    return { kind: 'model_not_in_plan', ...(minimumPlan === undefined ? {} : { minimumPlan }), message };
  }
  if (/PREMIUM_CREDITS_EXHAUSTED/.test(message)) return { kind: 'premium_credits_exhausted', message };
  if (code === 'USAGE_EXCEEDED' || /USAGE_EXCEEDED/.test(message)) return { kind: 'usage_exceeded', message };
  if (status === 429 || code === 'RATE_LIMITED') {
    const rl = isRecord(err?.['rateLimit']) ? err['rateLimit'] : undefined;
    const rawWindow = rl?.['window'];
    const window = rawWindow === 'fiveHour' || rawWindow === 'weekly' || rawWindow === 'daily' ? rawWindow : undefined;
    const resetAtMs = toEpochMs(rl?.['reset']) ?? toEpochMs(/resets? at ([0-9T:.\-Z+]+)/i.exec(message)?.[1]);
    return { kind: 'rate_limited', ...(window === undefined ? {} : { window }), ...(resetAtMs === undefined ? {} : { resetAtMs }), message };
  }
  if (/insufficient credits/i.test(message) || code === 'RENEWAL_PENDING') return { kind: 'insufficient_credits', message };
  return undefined;
}
