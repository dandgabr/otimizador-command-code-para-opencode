import { cosineSimilarity } from './boundary.ts';
import { normalize } from './heuristics.ts';
import type { Tier } from '../types.ts';

/** Estado de escalonamento de uma tarefa. */
export interface EscalationState {
  /** Faixa decidida no início da tarefa. */
  readonly baseTier: Tier;
  /** Quantas subidas já ocorreram. */
  readonly bumps: number;
}

/** Máximo de subidas por tarefa (evita escalar sempre para o modelo mais caro). */
export const MAX_BUMPS = 2;

/**
 * Faixa efetiva da tarefa: base + subidas, limitada a 4.
 *
 * @param state - Estado atual.
 * @returns Faixa efetiva.
 */
export function effectiveTier(state: EscalationState): Tier {
  return Math.min(4, state.baseTier + Math.min(state.bumps, MAX_BUMPS)) as Tier;
}

/**
 * Registra um sinal de fracasso.
 *
 * @param state - Estado atual.
 * @returns Novo estado; no teto de subidas, devolve o mesmo estado.
 */
export function registerFailure(state: EscalationState): EscalationState {
  if (state.bumps >= MAX_BUMPS || effectiveTier(state) === 4) return state;
  return { ...state, bumps: state.bumps + 1 };
}

const COMPLAINTS = [
  'nao funcionou', 'nao funciona', 'continua com erro', 'continua errado', 'ainda quebrado', 'ainda falha',
  'errou', 'esta errado', 'didn t work', 'didnt work', 'doesn t work', 'still broken', 'still fails',
  'still wrong', 'that s wrong', 'not working',
];

/**
 * Detecta reclamação do usuário ("não funcionou").
 *
 * @param text - Texto do prompt.
 * @returns `true` se o texto indica que a tentativa anterior falhou.
 */
export function isComplaint(text: string): boolean {
  const t = normalize(text).replace(/['’]/g, ' ');
  return COMPLAINTS.some((c) => t.includes(c));
}

/**
 * Detecta o usuário repetindo o pedido anterior (cosseno ≥ 0,8 com mais de 3 palavras úteis).
 *
 * @param text - Prompt atual.
 * @param previous - Prompt imediatamente anterior.
 * @returns `true` se for praticamente o mesmo pedido.
 */
export function isRepeat(text: string, previous: string): boolean {
  return cosineSimilarity(text, previous) >= 0.8 && normalize(text).split(' ').length > 3;
}
