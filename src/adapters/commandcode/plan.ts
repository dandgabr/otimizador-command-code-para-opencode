/** Ordem crescente dos planos, como o CLI oficial os compara. */
export const PLAN_ORDER: readonly string[] = [
  'individual-go',
  'individual-go-v1',
  'individual-goat',
  'individual-pro',
  'individual-pro-v1',
  'individual-provider',
  'individual-max',
  'individual-ultra',
  'teams-pro',
];

/**
 * Posição de um plano na ordem; planos desconhecidos ficam acima de todos (fora do alcance).
 *
 * @param planId - Identificador (ex.: `individual-goat`); sufixos de versão são tolerados.
 * @returns Índice na ordem, ou `Infinity` se desconhecido.
 */
export function planRank(planId: string): number {
  const id = planId.toLowerCase().replace(/_/g, '-');
  const exact = PLAN_ORDER.indexOf(id);
  if (exact !== -1) return exact;
  const prefixed = PLAN_ORDER.map((p, i) => ({ p, i })).filter(({ p }) => id.startsWith(p)).sort((a, b) => b.p.length - a.p.length)[0];
  return prefixed === undefined ? Number.POSITIVE_INFINITY : prefixed.i;
}

/**
 * Diz se um modelo está incluído no plano do usuário.
 *
 * Crédito comprado ou gratuito NÃO torna um modelo "incluído": ele libera o acesso, mas o gasto é on-demand
 * e fica sob `onDemand`/teto diário (com `never`, nunca é usado).
 *
 * @param minimumPlan - Plano mínimo do modelo, segundo o catálogo.
 * @param userPlan - Plano do usuário; `undefined` se desconhecido (nada é considerado incluído).
 * @returns `true` se o modelo pode ser usado sem cobrança fora do plano.
 */
export function isIncluded(minimumPlan: string, userPlan: string | undefined): boolean {
  if (userPlan === undefined) return false;
  return planRank(userPlan) >= planRank(minimumPlan);
}
