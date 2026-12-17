import { vi } from 'vitest';
import { createQualityLookup } from '../../src/adapters/benchmarks/manual.ts';
import type { AccountState } from '../../src/adapters/commandcode/billing.ts';
import { DEFAULT_CONFIG, type RouterConfig } from '../../src/adapters/config.ts';
import { Engine, ROUTING_MODEL_ID, type DecisionRecord, type EngineDeps } from '../../src/plugin/engine.ts';
import type { ModelInfo } from '../../src/core/types.ts';
import { DEEPSEEK, SONNET, utc } from './helpers.ts';
import { readFileSync } from 'node:fs';

export const quality = createQualityLookup(JSON.parse(readFileSync(new URL('../../data/quality-manual.json', import.meta.url), 'utf8')) as unknown);
export const HAIKU: ModelInfo = { ...SONNET, id: 'claude-haiku-5-5', creditFactor: 20, priceBands: [{ overContextTokens: 0, inputPerM: 0.5, outputPerM: 2.5, cacheReadPerM: 0.05, cacheWritePerM: 0.6 }] };
export const OPUS: ModelInfo = { ...SONNET, id: 'claude-opus-5-5', creditFactor: 20, includedInPlan: false, priceBands: [{ overContextTokens: 0, inputPerM: 5, outputPerM: 25, cacheReadPerM: 0.5, cacheWritePerM: 6 }] };
export const SAT = '2026-12-19T12:00:00Z';
export const MON_PEAK = '2026-12-14T02:00:00Z';

export interface Harness {
  engine: Engine;
  decisions: DecisionRecord[];
  classify: ReturnType<typeof vi.fn<EngineDeps['classify']>>;
  setNow(iso: string): void;
}

export function make(over: Partial<EngineDeps> = {}, cfg: Partial<RouterConfig> = {}, account?: AccountState): Harness {
  let now = utc(SAT);
  const decisions: DecisionRecord[] = [];
  const classify = vi.fn<EngineDeps['classify']>(() => Promise.resolve(undefined));
  const config: RouterConfig = { ...DEFAULT_CONFIG, pool: ['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'], ...cfg };
  const deps: EngineDeps = {
    now: () => now,
    config: () => config,
    models: () => [DEEPSEEK, HAIKU, SONNET, OPUS],
    knownModelIds: () => new Set(['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'roteamento']),
    account: () => account,
    quality,
    classify,
    spentTodayUsd: () => 0,
    onDecision: (d) => decisions.push(d),
    ...over,
  };
  return { engine: new Engine(deps), decisions, classify, setNow: (iso) => { now = utc(iso); } };
}

/** Evento `primary` do modelo virtual, para `Engine.resolve`. */
export const route = (sessionID = 's1', variant?: string): { sessionID: string; kind: string; model: { id: string; providerID: string; variant?: string } } => ({
  sessionID,
  kind: 'primary',
  model: { id: ROUTING_MODEL_ID, providerID: 'commandcode', ...(variant === undefined ? {} : { variant }) },
});
