import { costCredits, costUsd } from './pricing.ts';
import type { Pressure } from './windows.ts';
import type { ModelInfo, Profile, Tier, TokenUsage } from './types.ts';

/** Modelo candidato com a nota de qualidade já resolvida para a categoria da tarefa. */
export interface Candidate {
  /** Modelo. */
  readonly model: ModelInfo;
  /** Nota de qualidade em [0, 1] para a categoria. */
  readonly quality: number;
}

/** Entrada do seletor. */
export interface SelectInput {
  /** Faixa efetiva da tarefa. */
  readonly tier: Tier;
  /** Perfil do usuário. */
  readonly profile: Profile;
  /** Candidatos (já com qualidade). */
  readonly candidates: readonly Candidate[];
  /** Uso típico esperado de uma chamada (para estimar custo). */
  readonly usage: TokenUsage;
  /** Instante atual. */
  readonly at: Date;
  /** Pressão combinada das janelas do plano. */
  readonly pressure: Pressure;
  /** O gasto on-demand foi liberado pela política para esta tarefa. */
  readonly allowOnDemand: boolean;
  /** Modelos proibidos ou indisponíveis (403/429, `excludeModels`). */
  readonly excludeIds: ReadonlySet<string>;
  /** Contexto mínimo exigido, em tokens. */
  readonly contextTokens: number;
  /** Modelo em uso na tarefa (trocar custa o cache de prompt). */
  readonly currentModelId?: string;
  /** Sobretaxa relativa por trocar de modelo, ex.: 0,15 = +15% (padrão 0). */
  readonly switchPenalty?: number;
  /** Modelo seguro, usado se nada for elegível. */
  readonly safeFallbackId?: string;
  /** Latência recente por modelo, usada apenas em empates. */
  readonly latencyMs?: ReadonlyMap<string, number>;
}

/** Modelo escolhido e o porquê. */
export interface Selection {
  /** ID do modelo escolhido. */
  readonly modelId: string;
  /** Variante de raciocínio, se o modelo tiver. */
  readonly variant?: string;
  /** Créditos estimados da chamada. */
  readonly credits: number;
  /** US$ estimados da chamada. */
  readonly usd: number;
  /** Nota de qualidade do modelo. */
  readonly quality: number;
  /** Explicação para `/router why`. */
  readonly reason: string;
  /** Nenhum candidato atingiu o piso de qualidade; foi escolhido o melhor disponível. */
  readonly floorUnreachable: boolean;
  /** As janelas do plano estão esgotadas; foi escolhido o mais barato. */
  readonly windowExhausted: boolean;
  /** Nada era elegível e o modelo seguro foi usado. */
  readonly usedFallback: boolean;
}

/** Piso de qualidade por faixa. */
export const TIER_FLOOR: Readonly<Record<Tier, number>> = { 1: 0, 2: 0.35, 3: 0.55, 4: 0.75 };
/** Deslocamento do piso por perfil. */
export const PROFILE_DELTA: Readonly<Record<Profile, number>> = { economia: -0.1, equilibrio: 0, qualidade: 0.1 };
/** Quanto a pressão das janelas desloca o piso (por unidade de multiplicador acima de 1). */
export const PRESSURE_SHIFT = 0.15;
/** Posição relativa da variante de raciocínio por faixa (0 = mais leve, 1 = mais pesada). */
export const VARIANT_FRACTION: Readonly<Record<Tier, number>> = { 1: 0, 2: 0.34, 3: 0.67, 4: 1 };

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Piso de qualidade efetivo para uma faixa, perfil e pressão.
 *
 * @param tier - Faixa da tarefa.
 * @param profile - Perfil do usuário.
 * @param multiplier - Multiplicador de pressão das janelas (1 = neutro).
 * @returns Piso em [0, 1]; pressão alta o reduz, folga o aumenta.
 */
export function qualityFloor(tier: Tier, profile: Profile, multiplier: number): number {
  return clamp(TIER_FLOOR[tier] + PROFILE_DELTA[profile] - PRESSURE_SHIFT * (multiplier - 1), 0, 1);
}

/**
 * Escolhe a variante de raciocínio de um modelo para a faixa e o perfil.
 *
 * @param variants - Variantes do modelo, da mais leve para a mais pesada.
 * @param tier - Faixa da tarefa.
 * @param profile - Perfil (economia desce um degrau, qualidade sobe um).
 * @returns A variante, ou `undefined` se o modelo não tiver variantes.
 */
export function pickVariant(variants: readonly string[], tier: Tier, profile: Profile): string | undefined {
  if (variants.length === 0) return undefined;
  const last = variants.length - 1;
  const step = profile === 'economia' ? -1 : profile === 'qualidade' ? 1 : 0;
  const index = clamp(Math.floor(last * VARIANT_FRACTION[tier] + 1e-9) + step, 0, last);
  return variants[index];
}

interface Scored {
  readonly c: Candidate;
  readonly credits: number;
  readonly usd: number;
}

/** Ordena por créditos, depois pela maior qualidade, depois pelo id (determinístico). */
const byCheapest = (a: Scored, b: Scored, latency?: ReadonlyMap<string, number>): number => {
  const left = latency?.get(a.c.model.id) ?? Number.POSITIVE_INFINITY;
  const right = latency?.get(b.c.model.id) ?? Number.POSITIVE_INFINITY;
  return a.credits - b.credits || b.c.quality - a.c.quality ||
    left - right || a.c.model.id.localeCompare(b.c.model.id);
};

/** Menor elemento segundo `cmp`; exige lista não vazia (por isso nunca devolve `undefined`). */
const minBy = (items: readonly [Scored, ...Scored[]], cmp: (a: Scored, b: Scored) => number): Scored =>
  items.reduce((best, s) => (cmp(s, best) < 0 ? s : best));

/**
 * Escolhe o modelo que **minimiza os créditos do plano** entre os que atingem o piso de qualidade.
 *
 * Filtros: aceita ferramentas, comporta o contexto, não está excluído e está no plano (ou o
 * on-demand foi liberado). Com as janelas esgotadas, escolhe o mais barato. Se ninguém atinge o
 * piso, escolhe o de maior qualidade. Se nada é elegível, usa o modelo seguro (se existir).
 *
 * @param input - Faixa, perfil, candidatos e estado.
 * @returns A escolha, ou `undefined` se não houver nada elegível nem modelo seguro.
 */
export function selectModel(input: SelectInput): Selection | undefined {
  const penalty = input.switchPenalty ?? 0;
  const byCost = (a: Scored, b: Scored): number => byCheapest(a, b, input.latencyMs);
  const scored: Scored[] = [];
  for (const c of input.candidates) {
    const m = c.model;
    if (!m.toolCall || m.contextLimit < input.contextTokens || input.excludeIds.has(m.id)) continue;
    if (!m.includedInPlan && !input.allowOnDemand) continue;
    let credits: number;
    let usd: number;
    try {
      usd = costUsd(m, input.usage, input.at);
      credits = costCredits(m, input.usage, input.at);
    } catch {
      continue;
    }
    if (input.currentModelId !== undefined && m.id !== input.currentModelId) credits *= 1 + penalty;
    scored.push({ c, credits, usd });
  }

  const make = (s: Scored, reason: string, flags: Partial<Selection>): Selection => {
    const variant = pickVariant(s.c.model.variants, input.tier, input.profile);
    return {
      modelId: s.c.model.id,
      ...(variant === undefined ? {} : { variant }),
      credits: s.credits,
      usd: s.usd,
      quality: s.c.quality,
      reason,
      floorUnreachable: false,
      windowExhausted: false,
      usedFallback: false,
      ...flags,
    };
  };

  const [first, ...others] = scored;
  if (first === undefined) {
    const fb = input.candidates.find((c) => c.model.id === input.safeFallbackId);
    if (fb === undefined) return undefined;
    let usd = 0;
    let credits = 0;
    try {
      usd = costUsd(fb.model, input.usage, input.at);
      credits = costCredits(fb.model, input.usage, input.at);
    } catch {
      /* mantém zero: a estimativa não impede o uso do modelo seguro */
    }
    return make({ c: fb, credits, usd }, 'nenhum candidato elegível; modelo seguro', { usedFallback: true });
  }

  const all: readonly [Scored, ...Scored[]] = [first, ...others];

  if (input.pressure.excluded) {
    return make(minBy(all, byCost), 'janela do plano esgotada; modelo mais barato', { windowExhausted: true });
  }

  const floor = qualityFloor(input.tier, input.profile, input.pressure.multiplier);
  const [firstOk, ...restOk] = all.filter((s) => s.c.quality >= floor);
  if (firstOk !== undefined) return make(minBy([firstOk, ...restOk], byCost), `menor custo com qualidade ≥ ${floor.toFixed(2)}`, {});
  return make(minBy(all, (a, b) => b.c.quality - a.c.quality || byCost(a, b)), `ninguém atinge o piso ${floor.toFixed(2)}; melhor qualidade disponível`, { floorUnreachable: true });
}
