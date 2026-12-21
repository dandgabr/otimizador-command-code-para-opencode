import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { localDayKey } from '../core/policy.ts';
import type { TokenUsage } from '../core/types.ts';
import { writeFileAtomic } from './store.ts';

/** Nome do arquivo de ledger diário de gasto on-demand no diretório de estado. */
export const LEDGER_FILE = 'on-demand-ledger.json';

const isCalendarDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

const ledgerSchema = z.object({
  day: z.string().refine(isCalendarDate),
  spentUsd: z.number().nonnegative(),
});

const nonNeg = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined;

function toTokenUsage(raw: unknown): TokenUsage | undefined {
  const u = asRecord(raw);
  if (u === undefined) return undefined;
  const prompt = nonNeg(u['prompt_tokens']);
  const completion = nonNeg(u['completion_tokens']);
  if (prompt !== undefined && completion !== undefined) {
    const details = asRecord(u['prompt_tokens_details']);
    const cached = nonNeg(details?.['cached_tokens']) ?? 0;
    // Na API OpenAI, prompt_tokens já inclui cached_tokens; subtraímos para evitar cobrança dupla.
    return { input: Math.max(0, prompt - cached), output: completion, cacheRead: cached, cacheWrite: 0 };
  }
  const input = nonNeg(u['input_tokens']);
  const output = nonNeg(u['output_tokens']);
  if (input !== undefined && output !== undefined) {
    return {
      input,
      output,
      cacheRead: nonNeg(u['cache_read_input_tokens']) ?? 0,
      cacheWrite: nonNeg(u['cache_creation_input_tokens']) ?? 0,
    };
  }
  return undefined;
}

/**
 * Lê o gasto on-demand acumulado no dia **local** de `now`.
 *
 * Falha segura: arquivo ausente → `0`; dia diferente → `0`; symlink, arquivo não regular, erro de
 * leitura ou formato inválido → `undefined` (a política `decideOnDemand` bloqueia quando desconhecido).
 *
 * @param dir - Diretório de estado do roteador.
 * @param now - Instante de referência.
 * @returns Gasto em US$ no dia local, ou `undefined` se o estado não puder ser confirmado.
 */
export function readSpentToday(dir: string, now: Date): number | undefined {
  const path = join(dir, LEDGER_FILE);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : undefined;
  }
  try {
    if (!fstatSync(fd).isFile()) return undefined;
    const raw: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    const parsed = ledgerSchema.safeParse(raw);
    if (!parsed.success) return undefined;
    return parsed.data.day === localDayKey(now) ? parsed.data.spentUsd : 0;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Soma um gasto on-demand ao ledger do dia **local** de `now` de forma atômica (0600).
 *
 * Nunca sobrescreve um ledger corrompido: se {@link readSpentToday} devolver `undefined`,
 * não grava e devolve `undefined`. Também recusa overflow (`!Number.isFinite(total)`).
 *
 * @param dir - Diretório de estado do roteador.
 * @param amountUsd - Valor a somar em US$ (> 0).
 * @param now - Instante de referência.
 * @returns Total acumulado do dia após a gravação, ou `undefined` em caso de erro.
 */
export function recordOnDemandSpend(dir: string, amountUsd: number, now: Date): number | undefined {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return undefined;
  const current = readSpentToday(dir, now);
  if (current === undefined) return undefined;
  const total = current + amountUsd;
  if (!Number.isFinite(total)) return undefined;
  try {
    writeFileAtomic(join(dir, LEDGER_FILE), JSON.stringify({ day: localDayKey(now), spentUsd: total }));
    return total;
  } catch {
    return undefined;
  }
}

/**
 * Extrai contagem de tokens de uma resposta HTTP (JSON OpenAI, JSON Anthropic ou SSE).
 *
 * Em SSE Anthropic, mescla `message.usage` (evento `message_start`) com `usage` parcial
 * (evento `message_delta`).
 *
 * @param text - Corpo bruto da resposta.
 * @returns Uso encontrado, ou `undefined` se ausente ou inválido.
 */
export function extractUsageFromBody(text: string): TokenUsage | undefined {
  try {
    const parsed = asRecord(JSON.parse(text));
    return parsed === undefined ? undefined : toTokenUsage(parsed['usage']);
  } catch {
    /* tenta SSE abaixo */
  }
  let last: TokenUsage | undefined;
  const anthropic: Record<string, number> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '' || payload === '[DONE]') continue;
    try {
      const parsed = asRecord(JSON.parse(payload));
      if (parsed === undefined) continue;
      const direct = toTokenUsage(parsed['usage']);
      if (direct !== undefined) {
        last = direct;
        continue;
      }
      const msgUsage = asRecord(asRecord(parsed['message'])?.['usage']);
      const deltaUsage = asRecord(parsed['usage']);
      const source = msgUsage ?? deltaUsage;
      if (source !== undefined) {
        for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const) {
          const v = nonNeg(source[k]);
          if (v !== undefined) anthropic[k] = v;
        }
      }
    } catch {
      /* ignora bloco SSE não-JSON */
    }
  }
  return last ?? toTokenUsage(anthropic);
}
