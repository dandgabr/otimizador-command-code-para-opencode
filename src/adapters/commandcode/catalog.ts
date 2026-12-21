import { z } from 'zod';
import type { ModelInfo, PriceBand } from '../../core/types.ts';
import { creditFactorFor } from './allowance.ts';
import { peakFor } from './peak.ts';
import { isIncluded } from './plan.ts';
import { blocksSecurityWork } from './restrictions.ts';

const rates = z.looseObject({
  inputCost: z.number().nonnegative(),
  outputCost: z.number().nonnegative(),
  cacheReadCost: z.number().nonnegative().default(0),
  cacheWriteCost: z.number().nonnegative().default(0),
});

const entry = z.looseObject({
  id: z.string().min(1),
  minimumPlan: z.string().min(1),
  context_length: z.number().int().positive(),
  hidden: z.boolean().nullish(),
  pricing: rates.extend({
    contextTiers: z
      .array(z.looseObject({ maxContext: z.number().int().positive().optional(), rates }))
      .optional(),
  }),
  reasoningEfforts: z.array(z.string()).optional(),
});

/** Resposta de `GET /provider/v1/models?view=client`. */
export const catalogSchema = z.looseObject({
  data: z.array(z.unknown()),
  refreshAfterSeconds: z.number().positive().optional(),
});

/** Contexto para montar os modelos: plano da conta e tabela opcional de cotas. */
export interface CatalogContext {
  /** Plano do usuário (ex.: `individual-goat`), se conhecido. */
  readonly userPlan: string | undefined;
  /** Tabela de cotas em US$ por 100 créditos (padrão: GOAT). */
  readonly allowances?: Readonly<Record<string, number>>;
}

/** Resultado da leitura do catálogo. */
export interface ParsedCatalog {
  /** Modelos válidos e visíveis. */
  readonly models: readonly ModelInfo[];
  /** Quantas entradas foram descartadas por não passarem na validação. */
  readonly rejected: number;
  /** Segundos até a próxima atualização sugerida pela API. */
  readonly refreshAfterSeconds: number;
}

/**
 * Converte as faixas de contexto do catálogo (`maxContext` = limite superior) em faixas "acima de N".
 * A primeira faixa vale de 0 até o `maxContext` dela; a próxima, a partir daí.
 */
function toBands(e: z.infer<typeof entry>): PriceBand[] {
  const toBand = (over: number, r: z.infer<typeof rates>): PriceBand => ({
    overContextTokens: over,
    inputPerM: r.inputCost,
    outputPerM: r.outputCost,
    cacheReadPerM: r.cacheReadCost,
    cacheWritePerM: r.cacheWriteCost,
  });
  const tiers = e.pricing.contextTiers;
  if (tiers === undefined || tiers.length === 0) return [toBand(0, e.pricing)];
  const bands: PriceBand[] = [];
  let over = 0;
  for (const t of tiers) {
    bands.push(toBand(over, t.rates));
    if (t.maxContext === undefined) break;
    over = t.maxContext;
  }
  return bands;
}

/**
 * Lê o catálogo público da Command Code e o converte em modelos roteáveis.
 *
 * Entradas inválidas ou ocultas são descartadas (e contadas), nunca derrubam o catálogo inteiro.
 *
 * @param json - Corpo JSON da resposta.
 * @param ctx - Plano da conta e tabela opcional de cotas.
 * @returns Modelos, quantidade de rejeitados e intervalo de atualização.
 * @throws {z.ZodError} Se a resposta não tiver o formato mínimo (`data` ausente).
 */
export function parseCatalog(json: unknown, ctx: CatalogContext): ParsedCatalog {
  const top = catalogSchema.parse(json);
  const models: ModelInfo[] = [];
  let rejected = 0;
  for (const raw of top.data) {
    const parsed = entry.safeParse(raw);
    if (!parsed.success) {
      rejected += 1;
      continue;
    }
    const e = parsed.data;
    if (e.hidden === true) continue;
    const peak = peakFor(e.id);
    models.push({
      id: e.id,
      priceBands: toBands(e),
      ...(peak === undefined ? {} : { peak }),
      creditFactor: creditFactorFor(e.id, ctx.allowances).factor,
      contextLimit: e.context_length,
      toolCall: true,
      includedInPlan: isIncluded(e.minimumPlan, ctx.userPlan),
      securityRestricted: blocksSecurityWork(e.id),
      variants: (e.reasoningEfforts ?? []).filter((v) => v !== 'off' && v !== 'none'),
    });
  }
  return { models, rejected, refreshAfterSeconds: top.refreshAfterSeconds ?? 900 };
}
