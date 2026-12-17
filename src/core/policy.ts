import type { OnDemandMode } from './types.ts';

/** Política de gasto com modelos fora do plano (créditos on-demand). */
export interface OnDemandPolicy {
  /** `never` (padrão), `confirm` ou `auto`. */
  readonly mode: OnDemandMode;
  /** Teto diário em US$. `0` desliga o on-demand em qualquer modo. */
  readonly dailyCapUsd: number;
}

/** Política padrão: nunca gastar fora do plano. */
export const DEFAULT_POLICY: OnDemandPolicy = { mode: 'never', dailyCapUsd: 0 };

/** Aprovação do usuário para um gasto específico (modo `confirm`). */
export interface Approval {
  /** Tarefa para a qual foi dada. */
  readonly taskId: string;
  /** Modelo aprovado. */
  readonly modelId: string;
  /** Valor máximo aprovado, em US$. */
  readonly capUsd: number;
  /** Quando a aprovação expira, em ms desde a época. */
  readonly expiresAtMs: number;
}

/** Pedido de uso on-demand. */
export interface OnDemandRequest {
  /** Tarefa que quer gastar. */
  readonly taskId: string;
  /** Modelo fora do plano. */
  readonly modelId: string;
  /** Estimativa de custo em US$ desta chamada. */
  readonly estimateUsd: number;
  /** Já gasto hoje em on-demand, em US$. `undefined` = desconhecido (ledger ilegível). */
  readonly spentTodayUsd: number | undefined;
  /** Há como perguntar ao usuário (TUI)? */
  readonly canAsk: boolean;
  /** Aprovação já concedida, se houver. */
  readonly approval?: Approval | undefined;
  /** Instante atual, em ms. */
  readonly nowMs: number;
}

/** Veredito da política. */
export interface OnDemandVerdict {
  /** `allow` libera, `ask` pede confirmação ao usuário, `deny` bloqueia. */
  readonly action: 'allow' | 'ask' | 'deny';
  /** Motivo legível. */
  readonly reason: string;
}

const deny = (reason: string): OnDemandVerdict => ({ action: 'deny', reason });

/**
 * Decide se um gasto on-demand pode acontecer.
 *
 * Falha segura: modo `never`, teto zero, estimativa inválida, gasto desconhecido ou gasto
 * projetado acima do teto bloqueiam. Em `confirm`, a aprovação vale só para a mesma
 * `(tarefa, modelo)`, dentro da validade e do valor aprovado; sem aprovação, pergunta uma
 * única vez (se houver como) ou bloqueia (se não houver).
 *
 * @param policy - Política configurada pelo usuário.
 * @param req - Pedido de gasto.
 * @returns Veredito com motivo.
 */
export function decideOnDemand(policy: OnDemandPolicy, req: OnDemandRequest): OnDemandVerdict {
  if (policy.mode === 'never') return deny('on-demand desligado (never)');
  if (!Number.isFinite(policy.dailyCapUsd) || policy.dailyCapUsd <= 0) return deny('teto diário zero');
  if (!Number.isFinite(req.estimateUsd) || req.estimateUsd < 0) return deny('estimativa de custo inválida');
  if (req.spentTodayUsd === undefined || !Number.isFinite(req.spentTodayUsd) || req.spentTodayUsd < 0) {
    return deny('gasto de hoje desconhecido (falha segura)');
  }
  if (req.spentTodayUsd + req.estimateUsd > policy.dailyCapUsd) return deny('acima do teto diário');
  if (policy.mode === 'auto') return { action: 'allow', reason: 'dentro do teto diário' };

  const a = req.approval;
  const valid =
    a !== undefined &&
    a.taskId === req.taskId &&
    a.modelId === req.modelId &&
    req.nowMs < a.expiresAtMs &&
    req.estimateUsd <= a.capUsd;
  if (valid) return { action: 'allow', reason: 'aprovado pelo usuário' };
  return req.canAsk
    ? { action: 'ask', reason: 'pede confirmação do usuário' }
    : deny('sem como pedir confirmação (age como never)');
}

/**
 * Chave do dia no fuso **local** (a virada do teto diário acontece à meia-noite local).
 *
 * @param at - Instante.
 * @returns `AAAA-MM-DD` no fuso da máquina.
 */
export function localDayKey(at: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${String(at.getFullYear())}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}
