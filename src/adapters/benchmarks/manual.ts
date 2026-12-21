import { z } from 'zod';
import { CATEGORIES, type Category } from '../../core/types.ts';

const cell = z.object({ score: z.number().min(0).max(1), metrics: z.array(z.string()), imputed: z.boolean() }).nullable();

/** Formato do arquivo `data/quality-manual.json`. */
export const qualityFileSchema = z.looseObject({
  asOf: z.string(),
  source: z.string().optional(),
  models: z.record(z.string(), z.record(z.string(), cell)),
});

/** Nota de qualidade resolvida para um modelo e uma categoria. */
export interface QualityScore {
  /** Nota em [0, 1]. */
  readonly score: number;
  /** A nota foi estimada, não medida diretamente. */
  readonly imputed: boolean;
}

/** Consulta de qualidade por modelo e categoria. */
export interface QualityLookup {
  /** Data de referência dos dados (ISO). */
  readonly asOf: string;
  /** Descrição da fonte dos dados, quando informada. */
  readonly source?: string;
  /**
   * Nota de um modelo numa categoria.
   *
   * @param modelId - ID do modelo.
   * @param category - Categoria da tarefa.
   */
  get(modelId: string, category: Category): QualityScore;
}

/** Nota para modelos que não constam na tabela (conservadora: não ganha tarefas difíceis). */
export const UNKNOWN_MODEL_SCORE = 0.35;
/** Desconto aplicado ao imputar uma categoria a partir da média das outras do mesmo modelo. */
export const IMPUTATION_DISCOUNT = 0.9;

/**
 * Cria a consulta de qualidade a partir do conteúdo do arquivo manual.
 *
 * Categoria sem dado → média das outras categorias do modelo × {@link IMPUTATION_DISCOUNT}
 * (marcada como imputada). Modelo ausente → {@link UNKNOWN_MODEL_SCORE} (imputada).
 *
 * @param json - Conteúdo já lido do arquivo.
 * @returns A consulta.
 * @throws {z.ZodError} Se o arquivo não tiver o formato esperado.
 */
export function createQualityLookup(json: unknown): QualityLookup {
  const file = qualityFileSchema.parse(json);
  return {
    asOf: file.asOf,
    ...(file.source === undefined ? {} : { source: file.source }),
    get(modelId, category) {
      const row = file.models[modelId];
      if (row === undefined) return { score: UNKNOWN_MODEL_SCORE, imputed: true };
      const direct = row[category];
      if (direct !== undefined && direct !== null) return { score: direct.score, imputed: direct.imputed };
      const others = CATEGORIES.map((c) => row[c]).filter((c): c is NonNullable<typeof c> => c !== undefined && c !== null);
      if (others.length === 0) return { score: UNKNOWN_MODEL_SCORE, imputed: true };
      const mean = others.reduce((s, c) => s + c.score, 0) / others.length;
      return { score: mean * IMPUTATION_DISCOUNT, imputed: true };
    },
  };
}
