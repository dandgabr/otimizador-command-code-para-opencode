/**
 * Notas de qualidade por modelo e categoria, sempre em [0, 1].
 * Funções puras: a busca dos dados (Arena, AA, tabela manual) fica nos adapters.
 */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Posição percentual de um valor dentro de um pool fixo de referência.
 *
 * O pool é fixo de propósito: adicionar ou remover um modelo do roteador não desloca as notas.
 *
 * @param value - Valor bruto do modelo.
 * @param pool - Valores de referência (qualquer ordem).
 * @returns Fração do pool com valor ≤ `value`, em [0, 1]; 0,5 se o pool for vazio.
 */
export function percentileRank(value: number, pool: readonly number[]): number {
  if (pool.length === 0 || !Number.isFinite(value)) return pool.length === 0 ? 0.5 : 0;
  return pool.filter((p) => p <= value).length / pool.length;
}

/**
 * Probabilidade esperada de vitória de um rating Elo contra uma âncora.
 *
 * @param rating - Rating do modelo.
 * @param anchor - Rating da âncora.
 * @returns Valor em (0, 1).
 */
export function eloWinProbability(rating: number, anchor: number): number {
  return 1 / (1 + 10 ** ((anchor - rating) / 400));
}

/** Uma métrica já normalizada, com seu peso base e idade. */
export interface Metric {
  /** Nota em [0, 1]. */
  readonly value: number;
  /** Peso base (ex.: 1/largura do intervalo de confiança). */
  readonly weight: number;
  /** Idade do dado, em dias. */
  readonly ageDays: number;
  /** A nota foi estimada (imputada), não medida. */
  readonly imputed?: boolean;
}

/** Resultado da combinação de métricas. */
export interface Combined {
  /** Nota combinada em [0, 1]. */
  readonly score: number;
  /** `true` se alguma métrica usada foi imputada. */
  readonly imputed: boolean;
}

/** Peso máximo permitido a uma métrica imputada. */
export const IMPUTED_WEIGHT_CAP = 0.5;

/**
 * Combina métricas por média ponderada com decaimento por idade.
 *
 * O peso efetivo é `weight · 0,5^(idade / meia-vida)`; métricas imputadas têm o peso limitado a
 * {@link IMPUTED_WEIGHT_CAP} antes do decaimento.
 *
 * @param metrics - Métricas disponíveis.
 * @param halfLifeDays - Meia-vida do dado em dias (padrão 90).
 * @returns Nota combinada, ou `undefined` se não houver métrica utilizável.
 */
export function combineMetrics(metrics: readonly Metric[], halfLifeDays = 90): Combined | undefined {
  let sum = 0;
  let total = 0;
  let imputed = false;
  for (const m of metrics) {
    if (!Number.isFinite(m.value) || !Number.isFinite(m.weight) || m.weight <= 0) continue;
    const base = m.imputed === true ? Math.min(m.weight, IMPUTED_WEIGHT_CAP) : m.weight;
    const w = base * 0.5 ** (Math.max(0, m.ageDays) / halfLifeDays);
    sum += clamp(m.value, 0, 1) * w;
    total += w;
    if (m.imputed === true) imputed = true;
  }
  return total > 0 ? { score: sum / total, imputed } : undefined;
}

/** Reta de regressão `y = a + b·x`. */
export interface LinearFit {
  /** Intercepto. */
  readonly a: number;
  /** Inclinação. */
  readonly b: number;
}

/**
 * Ajusta uma reta por mínimos quadrados (usada para imputar notas a partir do índice geral).
 *
 * @param xs - Valores de entrada.
 * @param ys - Valores de saída (mesmo tamanho).
 * @returns A reta; com menos de 2 pontos ou variância nula, uma reta horizontal na média de `ys`.
 */
export function fitLinear(xs: readonly number[], ys: readonly number[]): LinearFit {
  const n = Math.min(xs.length, ys.length);
  if (n === 0) return { a: 0.5, b: 0 };
  const mx = xs.slice(0, n).reduce((s, v) => s + v, 0) / n;
  const my = ys.slice(0, n).reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    // i < n ≤ min(xs.length, ys.length): os índices sempre existem (o tipo não sabe disso).
    const dx = (xs[i] as number) - mx;
    num += dx * ((ys[i] as number) - my);
    den += dx * dx;
  }
  return den === 0 ? { a: my, b: 0 } : { a: my - (num / den) * mx, b: num / den };
}

/** Desempenho observado de um par (modelo, categoria) nas tarefas do usuário. */
export interface History {
  /** Tarefas concluídas sem escalonamento, reclamação ou reabertura. */
  readonly successes: number;
  /** Total de tarefas observadas. */
  readonly trials: number;
}

/** Parâmetros do ajuste pelo histórico. */
export interface HistoryConfig {
  /** Mínimo de tarefas para o ajuste valer. */
  readonly minTrials: number;
  /** Ajuste máximo, em fração da nota (0,2 = ±20%). */
  readonly maxAdjustment: number;
  /** Taxa de sucesso esperada (neutra). */
  readonly baseline: number;
}

/** Valores padrão do ajuste. */
export const DEFAULT_HISTORY: HistoryConfig = { minTrials: 10, maxAdjustment: 0.2, baseline: 0.75 };

/**
 * Ajusta a nota pelo histórico do usuário, com teto de ±`maxAdjustment`.
 *
 * Abaixo de `minTrials` tarefas não há ajuste. O resultado fica sempre em [0, 1].
 *
 * @param score - Nota de benchmark em [0, 1].
 * @param history - Sucessos e tentativas observados.
 * @param cfg - Parâmetros.
 * @returns Nota ajustada.
 */
export function adjustByHistory(score: number, history: History, cfg: HistoryConfig = DEFAULT_HISTORY): number {
  if (history.trials < cfg.minTrials || history.trials <= 0) return clamp(score, 0, 1);
  const rate = clamp(history.successes / history.trials, 0, 1);
  const adjustment = clamp(rate - cfg.baseline, -cfg.maxAdjustment, cfg.maxAdjustment);
  return clamp(score * (1 + adjustment), 0, 1);
}
