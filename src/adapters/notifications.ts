import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { appendLine } from './store.ts';

/** Nome do arquivo de notificações entre o plugin de servidor e o plugin TUI. */
export const NOTIFICATIONS_FILE = 'notifications.jsonl';

const notificationSchema = z.strictObject({
  id: z.string().min(1).max(200),
  at: z.number().nonnegative(),
  sessionID: z.string().min(1).max(200).optional(),
  title: z.string().min(1).max(200),
  message: z.string().min(1).max(500),
  variant: z.enum(['info', 'success', 'warning', 'error']),
});

/** Aviso estruturado entregue ao plugin TUI (sem prompts nem segredos). */
export type RouterNotification = z.infer<typeof notificationSchema>;

/**
 * Grava um aviso em `notifications.jsonl` (0600, rotação automática).
 * Nunca lança exceção.
 *
 * @param dir - Diretório de estado (`undefined` ignora silenciosamente).
 * @param notification - Dados do aviso.
 */
export function emitNotification(dir: string | undefined, notification: RouterNotification): void {
  if (dir === undefined) return;
  try {
    const parsed = notificationSchema.safeParse(notification);
    if (!parsed.success) return;
    appendLine(dir, NOTIFICATIONS_FILE, JSON.stringify(parsed.data));
  } catch {
    /* falha segura: nunca derruba o roteador */
  }
}

/**
 * Lê avisos gravados em `afterMs` ou depois (o chamador deduplica por `id` para não perder
 * eventos no mesmo milissegundo).
 *
 * Recusa symlink e arquivos não regulares; descarta linhas corrompidas ou inválidas.
 *
 * @param dir - Diretório de estado.
 * @param afterMs - Limite inferior inclusivo em ms desde a época.
 * @returns Lista de avisos válidos em ordem de leitura.
 */
export function readNotificationsSince(dir: string | undefined, afterMs: number): RouterNotification[] {
  if (dir === undefined) return [];
  let text: string;
  try {
    const fd = openSync(join(dir, NOTIFICATIONS_FILE), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (!fstatSync(fd).isFile()) return [];
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
  const out: RouterNotification[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const parsed = notificationSchema.safeParse(JSON.parse(trimmed));
      if (parsed.success && parsed.data.at >= afterMs) out.push(parsed.data);
    } catch {
      /* descarta linha inválida */
    }
  }
  return out;
}
