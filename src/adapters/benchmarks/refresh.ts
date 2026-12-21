import { z } from 'zod';
import { combineMetrics, eloWinProbability, fitLinear, percentileRank, type Metric } from '../../core/quality.ts';
import { CATEGORIES } from '../../core/types.ts';
import { requestText } from '../http.ts';
import { qualityFileSchema } from './manual.ts';

/** Hosts permitidos para leitura pública da Chatbot Arena (Hugging Face). */
export const ARENA_HOSTS: readonly string[] = ['huggingface.co'];
/** Hosts permitidos para leitura da API gratuita da Artificial Analysis. */
export const AA_HOSTS: readonly string[] = ['artificialanalysis.ai'];

const ARENA_URL = 'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/raw/main/leaderboard.json';
const AA_URL = 'https://artificialanalysis.ai/api/v2/data/llms/models';

/** Atribuição obrigatória da Chatbot Arena (CC BY 4.0). */
export const ARENA_ATTRIBUTION = 'Chatbot Arena / LMArena (CC BY 4.0), Artificial Analysis e Vals.ai (manual)';

/** Nota bruta vinda da Chatbot Arena. */
export interface ArenaEntry {
  readonly modelId: string;
  readonly elo: number;
}

/** Nota bruta vinda da Artificial Analysis. */
export interface AaEntry {
  readonly modelId: string;
  readonly intelligenceIndex: number;
}

const arenaItemSchema = z.object({
  model: z.string().min(1),
  rating: z.number(),
});

const aaResponseSchema = z.object({
  data: z.array(z.looseObject({
    slug: z.string().min(1),
    evaluations: z.looseObject({
      artificial_analysis_intelligence_index: z.number().optional(),
    }).optional(),
  })),
});

/**
 * Consulta o dataset público da Chatbot Arena no Hugging Face.
 * Falha segura: qualquer erro de rede/formato devolve lista vazia.
 */
export async function fetchArenaScores(opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<ArenaEntry[]> {
  try {
    const res = await requestText(ARENA_URL, {
      allowedHosts: ARENA_HOSTS,
      timeoutMs: opts.timeoutMs ?? 8000,
      ...(opts.fetchImpl === undefined ? {} : { fetchImpl: opts.fetchImpl }),
    });
    if (!res.ok) return [];
    const parsed = z.array(arenaItemSchema).safeParse(JSON.parse(res.text) as unknown);
    return parsed.success ? parsed.data.map((i) => ({ modelId: i.model, elo: i.rating })) : [];
  } catch {
    return [];
  }
}

/**
 * Consulta a API gratuita da Artificial Analysis (com chave redigida em erros).
 * Sem `apiKey` ou em qualquer falha, devolve lista vazia.
 */
export async function fetchArtificialAnalysisScores(opts: {
  apiKey: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<AaEntry[]> {
  if (opts.apiKey === undefined || opts.apiKey === '') return [];
  try {
    const res = await requestText(AA_URL, {
      allowedHosts: AA_HOSTS,
      headers: { 'x-api-key': opts.apiKey },
      secrets: [opts.apiKey],
      timeoutMs: opts.timeoutMs ?? 8000,
      ...(opts.fetchImpl === undefined ? {} : { fetchImpl: opts.fetchImpl }),
    });
    if (!res.ok) return [];
    const parsed = aaResponseSchema.safeParse(JSON.parse(res.text) as unknown);
    if (!parsed.success) return [];
    const out: AaEntry[] = [];
    for (const item of parsed.data.data) {
      const idx = item.evaluations?.artificial_analysis_intelligence_index;
      if (idx !== undefined) out.push({ modelId: item.slug, intelligenceIndex: idx });
    }
    return out;
  } catch {
    return [];
  }
}

const CURATED_METRICS: ReadonlySet<string> = new Set(['vals', 'tb', 'agent', 'vibe', 'ioi', 'migr', 'cyber', 'webdev']);

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 1200;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

/**
 * Combina as notas existentes (preservando entradas manuais `vals`) com dados da Arena e AA.
 *
 * Usa {@link eloWinProbability}, {@link percentileRank}, {@link fitLinear} e {@link combineMetrics}
 * de `src/core/quality.ts`. O resultado é validado com {@link qualityFileSchema}.
 */
export function mergeBenchmarks(input: {
  readonly existing: unknown;
  readonly arena: readonly ArenaEntry[];
  readonly aa: readonly AaEntry[];
  readonly asOf: string;
}): z.infer<typeof qualityFileSchema> {
  const base = qualityFileSchema.parse(input.existing);
  const models = Object.create(null) as z.infer<typeof qualityFileSchema>['models'];
  for (const [id, row] of Object.entries(base.models)) {
    const copy = Object.create(null) as Record<string, z.infer<typeof qualityFileSchema>['models'][string][string]>;
    for (const [cat, cell] of Object.entries(row)) copy[cat] = cell;
    models[id] = copy;
  }

  const arenaMap = new Map(input.arena.map((e) => [e.modelId, e.elo]));
  const aaMap = new Map(input.aa.map((e) => [e.modelId, e.intelligenceIndex]));
  const aaPool = input.aa.map((e) => e.intelligenceIndex);
  const anchor = median(input.arena.map((e) => e.elo));

  // Regressão linear Elo -> AA para imputar modelos que só têm dado na Arena.
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [id, elo] of arenaMap) {
    const idx = aaMap.get(id);
    if (idx !== undefined) {
      xs.push(elo);
      ys.push(percentileRank(idx, aaPool));
    }
  }
  const fit = xs.length >= 2 ? fitLinear(xs, ys) : undefined;

  const modelIds = new Set([...Object.keys(models), ...arenaMap.keys(), ...aaMap.keys()]);
  for (const id of modelIds) {
    const elo = arenaMap.get(id);
    const aaIdx = aaMap.get(id);
    const metrics: Metric[] = [];
    const labels: string[] = [];
    let anyImputed = false;

    if (elo !== undefined) {
      metrics.push({ value: eloWinProbability(elo, anchor), weight: 1, ageDays: 0 });
      labels.push('arena');
    }
    if (aaIdx !== undefined) {
      metrics.push({ value: percentileRank(aaIdx, aaPool), weight: 1, ageDays: 0 });
      labels.push('aa');
    } else if (elo !== undefined && fit !== undefined) {
      metrics.push({ value: fit.a + fit.b * elo, weight: 0.5, ageDays: 0, imputed: true });
      labels.push('aa');
      anyImputed = true;
    }

    const combined = combineMetrics(metrics);
    if (combined === undefined) continue;
    const row = models[id] ?? (Object.create(null) as Record<string, z.infer<typeof qualityFileSchema>['models'][string][string]>);
    models[id] = row;
    for (const cat of CATEGORIES) {
      const prev = row[cat];
      // Preserva avaliações específicas/curadas por categoria (Vals.ai, TB, agent, cyber, etc.).
      if (prev !== undefined && prev !== null && !prev.imputed && prev.metrics.some((m) => CURATED_METRICS.has(m))) continue;
      row[cat] = {
        score: Math.round(combined.score * 1000) / 1000,
        metrics: labels,
        imputed: anyImputed || combined.imputed,
      };
    }
  }

  return qualityFileSchema.parse({ asOf: input.asOf, source: ARENA_ATTRIBUTION, models });
}
