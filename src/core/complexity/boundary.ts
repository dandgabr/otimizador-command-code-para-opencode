import { TOPIC_SHIFT_MARKERS } from './keywords.ts';
import { extractFiles } from './files.ts';
import { normalize } from './heuristics.ts';

/** Entrada da detecção de fronteira de tarefa. */
export interface BoundaryInput {
  /** Prompt novo. */
  readonly text: string;
  /** Texto acumulado da tarefa atual (prompts anteriores, truncado pelo chamador). */
  readonly previousText: string;
  /** Arquivos citados na tarefa atual (minúsculos). */
  readonly previousFiles: ReadonlySet<string>;
  /** É a primeira mensagem da sessão. */
  readonly isFirstMessage: boolean;
  /** A sessão é de um subagente. */
  readonly isSubagent: boolean;
  /** O usuário pediu `/router new`. */
  readonly forceNew?: boolean;
}

/** Parâmetros da detecção. */
export interface BoundaryConfig {
  /** Similaridade (cosseno) abaixo da qual o assunto é considerado novo. */
  readonly cosineThreshold: number;
  /** Mínimo de palavras úteis para julgar mudança de assunto. */
  readonly minTokens: number;
}

/** Valores padrão, conservadores: preferem manter a tarefa a trocá-la. */
export const DEFAULT_BOUNDARY: BoundaryConfig = { cosineThreshold: 0.08, minTokens: 5 };

/** Decisão de fronteira. */
export interface BoundaryDecision {
  /** `true` quando começa uma tarefa nova. */
  readonly isNewTask: boolean;
  /** Motivo legível. */
  readonly reason: string;
}

const STOPWORDS = new Set(
  ('a o as os um uma uns umas de do da dos das em no na nos nas para por com sem que se e ou mas ao aos ' +
    'the an of to in on for with without and or but is are be this that it as at by from isso esse essa este esta ' +
    'voce you eu me my meu minha tambem also ja pode can please por favor').split(' '),
);

/**
 * Extrai palavras úteis (sem acento, sem palavras vazias, com 3+ caracteres).
 *
 * @param text - Texto bruto.
 * @returns Lista de tokens.
 */
export function tokenize(text: string): string[] {
  return normalize(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

/**
 * Cosseno entre dois textos com frequência de termos sublinear (1 + ln tf).
 *
 * @param a - Primeiro texto.
 * @param b - Segundo texto.
 * @returns Valor em [0, 1]; 0 se algum dos textos não tiver palavras úteis.
 */
export function cosineSimilarity(a: string, b: string): number {
  const weigh = (tokens: string[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    for (const [t, c] of counts) counts.set(t, 1 + Math.log(c));
    return counts;
  };
  const va = weigh(tokenize(a));
  const vb = weigh(tokenize(b));
  if (va.size === 0 || vb.size === 0) return 0;
  let dot = 0;
  for (const [t, w] of va) dot += w * (vb.get(t) ?? 0);
  const norm = (v: Map<string, number>): number => Math.sqrt([...v.values()].reduce((s, w) => s + w * w, 0));
  return Math.min(1, dot / (norm(va) * norm(vb)));
}

export { extractFiles };

/**
 * Decide se o prompt abre uma tarefa nova.
 *
 * Ordem das regras: `/router new` → primeira mensagem → subagente → continuação curta →
 * marcador explícito no **início** do texto → arquivos em comum → similaridade.
 * O limiar é conservador: na dúvida, mantém a tarefa (trocar de modelo perde o cache de prompt).
 *
 * @param input - Prompt e estado da tarefa atual.
 * @param cfg - Parâmetros de similaridade.
 * @returns Decisão e motivo.
 */
export function decideBoundary(input: BoundaryInput, cfg: BoundaryConfig = DEFAULT_BOUNDARY): BoundaryDecision {
  if (input.forceNew === true) return { isNewTask: true, reason: 'pedido manual (/router new)' };
  if (input.isFirstMessage) return { isNewTask: true, reason: 'primeira mensagem da sessão' };
  if (input.isSubagent) return { isNewTask: true, reason: 'subagente' };
  const tokens = tokenize(input.text);
  const head = normalize(input.text).slice(0, 30);
  if (TOPIC_SHIFT_MARKERS.some((m) => head.startsWith(m)) && tokens.length >= cfg.minTokens) {
    return { isNewTask: true, reason: 'marcador de mudança de assunto no início' };
  }
  if (tokens.length < cfg.minTokens) return { isNewTask: false, reason: 'continuação curta' };
  for (const f of extractFiles(input.text)) {
    if (input.previousFiles.has(f)) return { isNewTask: false, reason: 'cita arquivo da tarefa atual' };
  }
  const similarity = cosineSimilarity(input.text, input.previousText);
  return similarity < cfg.cosineThreshold
    ? { isNewTask: true, reason: `similaridade baixa (${similarity.toFixed(2)})` }
    : { isNewTask: false, reason: `similaridade ${similarity.toFixed(2)}` };
}
