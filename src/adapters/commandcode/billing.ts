import { z } from 'zod';
import type { WindowUsage } from '../../core/windows.ts';
import { requestText } from '../http.ts';

const windowSchema = z.looseObject({
  used: z.number(),
  cap: z.number(),
  exceeded: z.boolean().optional(),
  resetAt: z.number().optional(),
});

/** Resposta de `GET /v1/billing/credits`. */
export const creditsSchema = z.looseObject({
  credits: z.looseObject({
    monthlyCredits: z.number().default(0),
    purchasedCredits: z.number().default(0),
    freeCredits: z.number().default(0),
  }),
  windowLimits: z
    .looseObject({ limited: z.boolean().optional(), fiveHour: windowSchema.nullish(), weekly: windowSchema.nullish() })
    .nullish(),
});

const quotaCreditsSchema = creditsSchema.extend({
  credits: z.looseObject({
    monthlyCredits: z.number(),
    purchasedCredits: z.number(),
    freeCredits: z.number(),
  }),
});

/** Resposta de `GET /v1/billing/subscriptions`. */
export const subscriptionSchema = z.looseObject({
  success: z.boolean().optional(),
  data: z.looseObject({ planId: z.string(), status: z.string() }).nullish(),
});

/** Situações de assinatura que contam como plano ativo (mesma regra do CLI oficial). */
export const ACTIVE_STATUSES: ReadonlySet<string> = new Set(['active', 'trialing', 'past_due']);

/** Estado da conta lido do billing. */
export interface AccountState {
  /** Plano ativo (ex.: `individual-goat`); `undefined` se não houver assinatura ativa. */
  readonly planId: string | undefined;
  /** Créditos mensais do plano (semântica de "restante ou usado" não confirmada). */
  readonly monthlyCredits: number;
  /** Créditos comprados (on-demand). */
  readonly purchasedCredits: number;
  /** Créditos gratuitos. */
  readonly freeCredits: number;
  /** Janela de 5 horas, se informada. */
  readonly fiveHour: WindowUsage | undefined;
  /** Janela semanal, se informada. */
  readonly weekly: WindowUsage | undefined;
  /** Instante da leitura, em ms. */
  readonly fetchedAtMs: number;
}

const toWindow = (w: z.infer<typeof windowSchema> | null | undefined): WindowUsage | undefined =>
  w === null || w === undefined
    ? undefined
    : {
        used: w.used,
        cap: w.cap,
        ...(w.resetAt === undefined ? {} : { resetAtMs: w.resetAt }),
        ...(w.exceeded === undefined ? {} : { exceeded: w.exceeded }),
      };

/**
 * Monta o estado da conta a partir das duas respostas de billing.
 *
 * @param creditsJson - Corpo de `/v1/billing/credits`.
 * @param subscriptionJson - Corpo de `/v1/billing/subscriptions`.
 * @param nowMs - Instante da leitura.
 * @param quotaOnly - Exige os três saldos explícitos na resposta.
 * @returns O estado; `planId` só vem preenchido se a assinatura estiver ativa.
 * @throws {z.ZodError} Se a resposta de créditos não tiver o formato mínimo.
 */
export function parseAccount(creditsJson: unknown, subscriptionJson: unknown, nowMs: number, quotaOnly = false): AccountState {
  const c = (quotaOnly ? quotaCreditsSchema : creditsSchema).parse(creditsJson);
  const exceeded = c.windowLimits?.['exceeded'];
  if (quotaOnly && exceeded !== undefined && exceeded !== null && exceeded !== false) {
    throw new Error('billing reportou limite excedido');
  }
  const s = subscriptionSchema.safeParse(subscriptionJson);
  const sub = s.success && s.data.success !== false ? s.data.data : undefined;
  return {
    planId: sub !== undefined && sub !== null && ACTIVE_STATUSES.has(sub.status) ? sub.planId : undefined,
    monthlyCredits: c.credits.monthlyCredits,
    purchasedCredits: c.credits.purchasedCredits,
    freeCredits: c.credits.freeCredits,
    fiveHour: toWindow(c.windowLimits?.fiveHour),
    weekly: toWindow(c.windowLimits?.weekly),
    fetchedAtMs: nowMs,
  };
}

/** Hosts para os quais a chave da Command Code pode ser enviada. */
export const COMMANDCODE_HOSTS: readonly string[] = ['api.commandcode.ai'];

/** Base da API de conta. */
export const ACCOUNT_API = 'https://api.commandcode.ai';

/**
 * Lê o estado da conta (somente GET). Contas pessoais não enviam `orgId`.
 *
 * @param apiKey - Chave da Command Code; enviada só ao host da allowlist.
 * @param nowMs - Instante da leitura.
 * @param fetchImpl - `fetch` injetável.
 * @param quotaOnly - Exige os três saldos explícitos na resposta.
 * @returns O estado da conta.
 * @throws {Error} Em falha de rede, status não-2xx ou formato inesperado (a mensagem não contém a chave).
 */
export async function fetchAccount(apiKey: string, nowMs: number, fetchImpl?: typeof fetch, quotaOnly = false): Promise<AccountState> {
  const opts = {
    allowedHosts: COMMANDCODE_HOSTS,
    headers: { authorization: `Bearer ${apiKey}` },
    secrets: [apiKey],
    timeoutMs: 4000,
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
  };
  const [credits, sub] = await Promise.all([
    requestText(`${ACCOUNT_API}/v1/billing/credits`, opts),
    requestText(`${ACCOUNT_API}/v1/billing/subscriptions`, opts),
  ]);
  if (!credits.ok) throw new Error(`billing/credits respondeu ${String(credits.status)}`);
  const parse = (text: string): unknown => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  };
  return parseAccount(parse(credits.text), sub.ok ? parse(sub.text) : undefined, nowMs, quotaOnly);
}
