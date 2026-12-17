/**
 * Pressão das janelas de uso (5 h e semanal) do plano.
 *
 * A ideia: se o uso da janela está à frente do tempo decorrido, o roteador fica mais
 * econômico; se está atrás (sobra cota perto do reset), fica mais generoso.
 */

/** Uso de uma janela, como reportado pela API de billing. */
export interface WindowUsage {
  /** Quanto já foi usado (mesma unidade de `cap`). */
  readonly used: number;
  /** Teto da janela. `0` ou inválido significa "desconhecido". */
  readonly cap: number;
  /** Instante do reset, em ms desde a época. Ausente = desconhecido. */
  readonly resetAtMs?: number;
  /** A API já marcou a janela como excedida. */
  readonly exceeded?: boolean;
}

/** Parâmetros da fórmula de pressão. */
export interface PressureConfig {
  /** Sensibilidade ao desvio entre uso e tempo decorrido. */
  readonly k: number;
  /** Multiplicador mínimo (modo generoso). */
  readonly min: number;
  /** Multiplicador máximo (modo econômico). */
  readonly max: number;
  /** Fração de uso a partir da qual o modelo é excluído (inclusive). */
  readonly excludeAt: number;
}

/** Valores padrão da pressão. */
export const DEFAULT_PRESSURE: PressureConfig = { k: 2, min: 0.5, max: 3, excludeAt: 0.95 };

/** Duração da janela de 5 horas, em ms. */
export const FIVE_HOUR_MS = 5 * 3600 * 1000;
/** Duração da janela semanal, em ms. */
export const WEEK_MS = 7 * 24 * 3600 * 1000;

/** Resultado do cálculo de pressão. */
export interface Pressure {
  /** Fator que multiplica o custo efetivo em créditos (1 = neutro). */
  readonly multiplier: number;
  /** Indica que a janela está esgotada e o modelo deve ser excluído até o reset. */
  readonly excluded: boolean;
}

/** Pressão neutra, usada quando não há dado confiável. */
export const NEUTRAL_PRESSURE: Pressure = { multiplier: 1, excluded: false };

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Calcula a pressão de uma janela.
 *
 * - Reset no passado: a janela foi renovada, pressão neutra.
 * - `cap` inválido ou zero: sem como medir, pressão neutra (sem divisão por zero).
 * - `exceeded` ou uso ≥ `excludeAt` do teto: modelo excluído.
 * - Caso geral: `clamp(1 + k·(usado/cap − decorrido), min, max)`.
 *
 * @param usage - Uso informado pela API.
 * @param durationMs - Duração total da janela.
 * @param nowMs - Instante atual em ms.
 * @param cfg - Parâmetros da fórmula.
 * @returns Multiplicador e indicação de exclusão.
 */
export function windowPressure(
  usage: WindowUsage,
  durationMs: number,
  nowMs: number,
  cfg: PressureConfig = DEFAULT_PRESSURE,
): Pressure {
  const { used, cap, resetAtMs } = usage;
  if (resetAtMs !== undefined && Number.isFinite(resetAtMs) && resetAtMs <= nowMs) return NEUTRAL_PRESSURE;
  if (!Number.isFinite(cap) || cap <= 0 || !Number.isFinite(used) || used < 0) {
    return usage.exceeded === true ? { multiplier: cfg.max, excluded: true } : NEUTRAL_PRESSURE;
  }
  const usedFraction = used / cap;
  if (usage.exceeded === true || usedFraction >= cfg.excludeAt) return { multiplier: cfg.max, excluded: true };
  const elapsed =
    resetAtMs !== undefined && Number.isFinite(resetAtMs) && durationMs > 0
      ? clamp(1 - (resetAtMs - nowMs) / durationMs, 0, 1)
      : usedFraction;
  return { multiplier: clamp(1 + cfg.k * (usedFraction - elapsed), cfg.min, cfg.max), excluded: false };
}

/**
 * Combina a pressão de várias janelas: vale a mais restritiva.
 *
 * @param pressures - Pressões individuais (lista vazia = neutra).
 * @returns Maior multiplicador e exclusão se qualquer janela excluir.
 */
export function combinePressure(pressures: readonly Pressure[]): Pressure {
  if (pressures.length === 0) return NEUTRAL_PRESSURE;
  return {
    multiplier: Math.max(...pressures.map((p) => p.multiplier)),
    excluded: pressures.some((p) => p.excluded),
  };
}
