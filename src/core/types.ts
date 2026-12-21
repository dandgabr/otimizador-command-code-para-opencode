/**
 * Tipos de domínio do roteador. O `core/` não conhece nenhum provider: tudo que é
 * específico da Command Code (aliases, pico, cota, erros) entra por esses tipos,
 * montados nos adapters.
 */

/** Faixa de complexidade: 1 mecânica, 2 rotina, 3 difícil, 4 crítica. */
export type Tier = 1 | 2 | 3 | 4;

/** Categoria da tarefa, usada para escolher a nota de qualidade de cada modelo. */
export type Category =
  | 'mecanica'
  | 'geracao'
  | 'bug'
  | 'refatoracao'
  | 'agentico'
  | 'planejamento'
  | 'busca'
  | 'seguranca'
  | 'frontend'
  | 'testes';

/** Todas as categorias, em ordem estável. */
export const CATEGORIES: readonly Category[] = [
  'mecanica',
  'geracao',
  'bug',
  'refatoracao',
  'agentico',
  'planejamento',
  'busca',
  'seguranca',
  'frontend',
  'testes',
];

/** Perfil de preferência escolhido pelo usuário (variante do modelo `roteamento`). */
export type Profile = 'economia' | 'equilibrio' | 'qualidade';

/** Política para modelos fora do plano (créditos on-demand). */
export type OnDemandMode = 'never' | 'confirm' | 'auto';

/** Fonte de tempo injetada, para tornar o pico e as janelas testáveis. */
export interface Clock {
  /** Instante atual. */
  now(): Date;
}

/** Tokens de uma chamada. */
export interface TokenUsage {
  /** Tokens de entrada novos. */
  readonly input: number;
  /** Tokens de saída (inclui raciocínio). */
  readonly output: number;
  /** Tokens lidos do cache. */
  readonly cacheRead: number;
  /** Tokens gravados no cache. */
  readonly cacheWrite: number;
}

/** Preços em US$ por 1 milhão de tokens para uma faixa de tamanho de contexto. */
export interface PriceBand {
  /** A faixa vale quando o contexto é **estritamente maior** que este valor (0 = faixa base). */
  readonly overContextTokens: number;
  /** US$/1M de entrada. */
  readonly inputPerM: number;
  /** US$/1M de saída. */
  readonly outputPerM: number;
  /** US$/1M de leitura de cache. */
  readonly cacheReadPerM: number;
  /** US$/1M de escrita de cache. */
  readonly cacheWritePerM: number;
}

/** Janela diária de pico, em horas UTC no intervalo `[startHourUtc, endHourUtc)`. */
export interface PeakWindow {
  /** Hora UTC inicial (inclusiva). */
  readonly startHourUtc: number;
  /** Hora UTC final (exclusiva). */
  readonly endHourUtc: number;
}

/** Regra de preço de pico (por exemplo, DeepSeek na Command Code). */
export interface PeakSchedule {
  /** Instante ISO-8601 a partir do qual a regra vale. */
  readonly effectiveFrom: string;
  /** Janelas de pico dentro do dia UTC. */
  readonly windows: readonly PeakWindow[];
  /** Dias da semana UTC em que há pico (0 = domingo … 6 = sábado). */
  readonly weekdaysUtc: readonly number[];
  /** Multiplicador aplicado a todos os preços no pico. */
  readonly multiplier: number;
}

/** Descrição de um modelo roteável, já normalizada pelos adapters. */
export interface ModelInfo {
  /** ID do modelo dentro do provider (ex.: `deepseek/deepseek-v4.1-flash`). */
  readonly id: string;
  /** Faixas de preço, em qualquer ordem. Deve conter a faixa base (`overContextTokens: 0`). */
  readonly priceBands: readonly PriceBand[];
  /** Regra de pico, se o modelo tiver. */
  readonly peak?: PeakSchedule;
  /** Créditos do plano consumidos por US$ de uso (> 0). Sonnet ≈ 10× DeepSeek no GOAT (não confirmado). */
  readonly creditFactor: number;
  /** Contexto máximo em tokens. */
  readonly contextLimit: number;
  /** Aceita chamada de ferramentas. */
  readonly toolCall: boolean;
  /** Incluído no plano atual (sem on-demand). */
  readonly includedInPlan: boolean;
  /** O provedor aplica controles a pedidos de segurança da informação. */
  readonly securityRestricted: boolean;
  /** Variantes de raciocínio disponíveis, da mais leve para a mais pesada. */
  readonly variants: readonly string[];
}
