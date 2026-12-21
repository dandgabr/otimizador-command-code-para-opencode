import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import { z } from 'zod';

/** Modelos candidatos por padrão (os do plano testado, mais os on-demand para a faixa 4). */
export const DEFAULT_POOL: readonly string[] = [
  'deepseek/deepseek-v4.1-flash',
  'meta/muse-ember-1.1',
  'claude-haiku-5-5',
  'zai-org/GLM-5.3',
  'moonshotai/Kimi-K3.1-Pro',
  'claude-sonnet-5-5',
  'claude-opus-5-5',
  'claude-fable-5-2',
];

/** Esquema da configuração do usuário (`commandcode-router.jsonc`). Chaves desconhecidas são erro. */
export const configSchema = z.strictObject({
  profile: z.enum(['economia', 'equilibrio', 'qualidade']).default('equilibrio'),
  onDemand: z.enum(['never', 'confirm', 'auto']).default('never'),
  goatQuotaOnly: z.boolean().default(false),
  securityMode: z.boolean().default(false),
  failover: z.strictObject({
    enabled: z.boolean().default(false),
    firstResponseTimeoutMs: z.strictObject({
      simple: z.number().int().min(100).max(300_000).default(15_000),
      complex: z.number().int().min(100).max(300_000).default(30_000),
    }).prefault({}),
  }).prefault({}),
  dailyOnDemandCapUsd: z.number().min(0).max(10_000).default(0),
  classifier: z
    .strictObject({
      enabled: z.boolean().default(true),
      confidenceThreshold: z.number().min(0).max(1).default(0.6),
      timeoutMs: z.number().int().min(200).max(10_000).default(3000),
      models: z.array(z.string().min(1)).min(1).default(['claude-haiku-5-5', 'deepseek/deepseek-v4.1-flash']),
    })
    .prefault({}),
  safeFallbackModel: z.string().min(1).default('claude-haiku-5-5'),
  pool: z.array(z.string().min(1)).min(1).default([...DEFAULT_POOL]),
  excludeModels: z.array(z.string()).default([]),
  allowanceOverrides: z.record(z.string().min(1), z.number().min(0.01).max(1_000_000)).default({}),
  switchPenalty: z.number().min(0).max(2).default(0.15),
  enabled: z.boolean().default(true),
  ui: z.strictObject({ toast: z.boolean().default(true) }).prefault({}),
  telemetry: z.strictObject({ logPrompts: z.literal(false).default(false) }).prefault({}),
});

/** Configuração validada. */
export type RouterConfig = z.infer<typeof configSchema>;

/** Resultado do carregamento da configuração. */
export interface LoadedConfig {
  /** Configuração efetiva (nunca inválida). */
  readonly config: RouterConfig;
  /** Avisos legíveis (arquivo ausente não gera aviso). */
  readonly warnings: readonly string[];
}

/** Configuração padrão (on-demand desligado). */
export const DEFAULT_CONFIG: RouterConfig = configSchema.parse({});

/**
 * Lê a configuração a partir do texto JSONC.
 *
 * Falha segura: texto ausente → padrões; JSONC quebrado ou valor inválido → **todos** os padrões
 * (inclusive `onDemand: 'never'`) e um aviso. Nunca lança exceção.
 *
 * @param text - Conteúdo do arquivo, ou `undefined` se não existir.
 * @returns Configuração efetiva e avisos.
 */
export function loadConfig(text: string | undefined): LoadedConfig {
  if (text === undefined || text.trim() === '') return { config: DEFAULT_CONFIG, warnings: [] };
  const errors: ParseError[] = [];
  const raw: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    return { config: DEFAULT_CONFIG, warnings: ['configuração com JSONC inválido; usando os padrões (on-demand desligado)'] };
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 1).map((i) => ` (${i.path.join('.')}: ${i.message})`).join('');
    return { config: DEFAULT_CONFIG, warnings: [`configuração inválida${where}; usando os padrões (on-demand desligado)`] };
  }
  return { config: parsed.data, warnings: [] };
}
