import { CATEGORIES, type Category, type Tier } from '../types.ts';
import { extractFiles } from './files.ts';
import { CATEGORY_KEYWORDS, TIER_KEYWORDS } from './keywords.ts';

/** Entrada do classificador heurístico. */
export interface HeuristicInput {
  /** Texto do prompt (qualquer tamanho; só os primeiros 20 mil caracteres são analisados). */
  readonly text: string;
  /** Agente ativo (ex.: `plan`, `build`). */
  readonly agent?: string;
  /** Tokens já acumulados no contexto da sessão. */
  readonly sessionContextTokens?: number;
}

/** Resultado do classificador heurístico. */
export interface Classification {
  /** Faixa de complexidade estimada. */
  readonly tier: Tier;
  /** Categoria estimada. */
  readonly category: Category;
  /** Confiança em [0, 1]; abaixo do limiar θ o classificador LLM pode ser consultado. */
  readonly confidence: number;
  /** Motivos legíveis, para `/router why`. */
  readonly reasons: readonly string[];
}

const MAX_CHARS = 20_000;

/**
 * Normaliza o texto: minúsculas, sem acentos, sem caracteres de controle e com espaços colapsados.
 *
 * @param text - Texto original.
 * @returns Texto normalizado, terminado por um espaço (para casar radicais como `add `).
 */
export function normalize(text: string): string {
  return (
    text
      .slice(0, MAX_CHARS)
      .normalize('NFD')
      .replace(/[\u0300-\u036f\u0000-\u0008\u000b\u000c\u000e-\u001f\u200b-\u200f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim() + ' '
  );
}

/** Conta quantos radicais da lista aparecem no texto como início de palavra. */
function countHits(haystack: string, stems: readonly string[]): number {
  let hits = 0;
  for (const stem of stems) {
    const at = haystack.indexOf(stem);
    if (at === -1) continue;
    const startsWord = !/[a-z0-9]/.test(haystack.charAt(at - 1)); // charAt(-1) é '' no início do texto
    if (startsWord) hits += stem.includes(' ') ? 1.5 : 1;
  }
  return hits;
}

/**
 * Classifica um prompt só com regras (sem rede, sem LLM).
 *
 * A função é total: nunca lança exceção, aceita texto vazio, enorme ou em qualquer alfabeto.
 * Sem nenhum indício, devolve faixa 2 com confiança baixa, o que aciona o classificador LLM.
 *
 * @param input - Prompt e contexto.
 * @returns Faixa, categoria, confiança e motivos.
 */
export function classifyHeuristic(input: HeuristicInput): Classification {
  const text = normalize(input.text);
  const reasons: string[] = [];
  const score: Record<Tier, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const tier of [1, 2, 3, 4] as const) {
    const hits = countHits(text, TIER_KEYWORDS[tier]);
    if (hits > 0) {
      score[tier] += hits;
      reasons.push(`palavras da faixa ${String(tier)}: ${String(hits)}`);
    }
  }

  const files = extractFiles(input.text).size;
  if (files >= 6) {
    score[4] += 1;
    score[3] += 1;
    reasons.push(`${String(files)} arquivos citados`);
  } else if (files >= 3) {
    score[3] += 1.5;
    reasons.push(`${String(files)} arquivos citados`);
  }
  const codeBlocks = Math.floor((input.text.slice(0, MAX_CHARS).match(/```/g) ?? []).length / 2);
  if (codeBlocks >= 3) {
    score[3] += 1;
    reasons.push(`${String(codeBlocks)} blocos de código`);
  }
  if ((input.sessionContextTokens ?? 0) > 150_000) {
    score[3] += 0.5;
    reasons.push('contexto da sessão grande');
  }

  const planAgent = input.agent === 'plan';
  if (planAgent) {
    score[3] += 2;
    reasons.push('agente de planejamento');
  }

  type Ranked = { readonly tier: Tier; readonly value: number };
  const ranked = ([1, 2, 3, 4] as const).map((t): Ranked => ({ tier: t, value: score[t] })).sort((a, b) => b.value - a.value || b.tier - a.tier) as [Ranked, Ranked, Ranked, Ranked];
  const top = ranked[0];
  const second = ranked[1].value;

  let tier: Tier = top.tier;
  let confidence: number;
  if (top.value === 0) {
    tier = 2;
    confidence = 0.2;
    reasons.push('sem indícios claros');
  } else {
    const margin = (top.value - second) / top.value;
    const strength = Math.min(1, top.value / 3);
    confidence = Math.round((0.5 * margin + 0.5 * strength) * 100) / 100;
  }

  // a categoria com mais indícios vence; em empate, a que vem antes em CATEGORIES
  let category: Category = tier === 1 ? 'mecanica' : 'geracao';
  let best = 0;
  for (const cat of CATEGORIES) {
    const hits = countHits(text, CATEGORY_KEYWORDS[cat]) + (planAgent && cat === 'planejamento' ? 2 : 0);
    if (hits > best) {
      best = hits;
      category = cat;
    }
  }
  return { tier, category, confidence, reasons };
}
