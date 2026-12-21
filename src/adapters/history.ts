import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { adjustByHistory, DEFAULT_HISTORY, type History, type HistoryConfig } from '../core/quality.ts';
import { CATEGORIES, type Category } from '../core/types.ts';
import type { QualityLookup } from './benchmarks/manual.ts';
import { writeFileAtomic } from './store.ts';

/** Nome do arquivo de histórico de desempenho por (modelo, categoria). */
export const HISTORY_FILE = 'quality-history.json';

const VALID_CATEGORIES: ReadonlySet<string> = new Set(CATEGORIES);

const entrySchema = z.object({
  successes: z.number().int().min(0),
  trials: z.number().int().min(0),
});

const historySchema = z.record(z.string(), z.record(z.string(), entrySchema));

/** Armazenamento local do histórico de desempenho por modelo e categoria. */
export interface HistoryStore {
  /** Obtém contadores salvos, ou `undefined` se nunca observado. */
  get(modelId: string, category: Category): History | undefined;
  /** Registra o desfecho de uma tarefa e persiste de forma atômica (falha segura). */
  record(modelId: string, category: Category, success: boolean): void;
}

interface LoadedHistory {
  readonly data: Map<string, Map<string, { successes: number; trials: number }>>;
  readonly writable: boolean;
}

const loadHistory = (dir: string | undefined): LoadedHistory => {
  const data = new Map<string, Map<string, { successes: number; trials: number }>>();
  if (dir === undefined) return { data, writable: false };
  let fd: number;
  try {
    fd = openSync(join(dir, HISTORY_FILE), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    return { data, writable: (e as NodeJS.ErrnoException).code === 'ENOENT' };
  }
  try {
    if (!fstatSync(fd).isFile()) return { data, writable: false };
    const raw: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    const parsed = historySchema.safeParse(raw);
    if (!parsed.success) return { data, writable: false };
    for (const [modelId, cats] of Object.entries(parsed.data)) {
      const inner = new Map<string, { successes: number; trials: number }>();
      for (const [cat, entry] of Object.entries(cats)) {
        if (VALID_CATEGORIES.has(cat) && entry.successes <= entry.trials) {
          inner.set(cat, { ...entry });
        }
      }
      if (inner.size > 0) data.set(modelId, inner);
    }
    return { data, writable: true };
  } catch {
    return { data, writable: false };
  } finally {
    closeSync(fd);
  }
};

/**
 * Cria um armazenamento local para o histórico de sucesso por `(modelo, categoria)`.
 *
 * Nunca guarda texto de prompt nem IDs de sessão. Arquivos existentes que sejam symlink,
 * não regulares ou corrompidos nunca são sobrescritos (mantém operação apenas em memória).
 *
 * @param dir - Diretório de estado do roteador (`undefined` mantém apenas em memória).
 * @returns Interface para consultar e registrar desfechos.
 */
export function createHistoryStore(dir: string | undefined): HistoryStore {
  const { data, writable } = loadHistory(dir);
  const serialize = (): string => {
    const out = Object.create(null) as Record<string, Record<string, History>>;
    for (const [modelId, cats] of data) {
      const inner = Object.create(null) as Record<string, History>;
      for (const [cat, entry] of cats) inner[cat] = entry;
      out[modelId] = inner;
    }
    return JSON.stringify(out);
  };
  return {
    get(modelId, category) {
      const entry = data.get(modelId)?.get(category);
      return entry === undefined ? undefined : { ...entry };
    },
    record(modelId, category, success) {
      let inner = data.get(modelId);
      if (inner === undefined) {
        inner = new Map();
        data.set(modelId, inner);
      }
      const prev = inner.get(category) ?? { successes: 0, trials: 0 };
      inner.set(category, { successes: prev.successes + (success ? 1 : 0), trials: prev.trials + 1 });
      if (!writable || dir === undefined) return;
      try {
        writeFileAtomic(join(dir, HISTORY_FILE), serialize());
      } catch {
        /* falha segura: mantém em memória */
      }
    },
  };
}

/**
 * Envolve uma consulta de qualidade aplicando {@link adjustByHistory} quando houver histórico.
 *
 * @param base - Consulta de notas de benchmark.
 * @param history - Histórico observado do usuário.
 * @param cfg - Parâmetros de ajuste (padrão: `DEFAULT_HISTORY`).
 * @returns Consulta ajustada, preservando `asOf` e `imputed`.
 */
export function wrapQualityWithHistory(
  base: QualityLookup,
  history: Pick<HistoryStore, 'get'>,
  cfg: HistoryConfig = DEFAULT_HISTORY,
): QualityLookup {
  return {
    asOf: base.asOf,
    ...(base.source === undefined ? {} : { source: base.source }),
    get(modelId, category) {
      const score = base.get(modelId, category);
      const h = history.get(modelId, category);
      if (h === undefined) return score;
      return { score: adjustByHistory(score.score, h, cfg), imputed: score.imputed };
    },
  };
}
