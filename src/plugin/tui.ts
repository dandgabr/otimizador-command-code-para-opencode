import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from '@opencode/plugin/tui';
import { loadConfig } from '../adapters/config.ts';
import { readNotificationsSince } from '../adapters/notifications.ts';
import { stateDir } from '../adapters/store.ts';

const defaultConfigPath = (): string => {
  const base = process.env['XDG_CONFIG_HOME'];
  return join(base !== undefined && base !== '' ? base : join(homedir(), '.config'), 'opencode', 'commandcode-router.jsonc');
};
const DEFAULT_POLL_MS = 1500;
const TOAST_DURATION_MS = 4000;
const MAX_SEEN = 500;

/** Opções injetáveis do plugin TUI (para testes). */
export interface TuiPluginOptions {
  /** Caminho do arquivo JSONC de configuração. */
  readonly configPath?: string;
  /** Diretório de estado onde vive `notifications.jsonl`. */
  readonly dir?: string;
  /** Intervalo de leitura em ms (padrão 1500). */
  readonly pollMs?: number;
  /** Relógio em ms desde a época. */
  readonly now?: () => number;
}

const readConfigText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

/**
 * Cria o plugin TUI que exibe avisos (`toast`) publicados pelo plugin de servidor.
 *
 * Lê `notifications.jsonl` em modo somente leitura, respeita `ui.toast` da configuração,
 * deduplica avisos por ID (com limite em memória) e nunca lança exceção para o OpenCode.
 *
 * @param opts - Caminhos, intervalo e relógio opcionais.
 * @returns Definição compatível com `@opencode/plugin/tui`.
 */
export function createTuiPlugin(opts: TuiPluginOptions = {}): Plugin.Definition {
  const configPath = opts.configPath ?? defaultConfigPath();
  const dir = opts.dir ?? stateDir();
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const now = opts.now ?? Date.now;
  return {
    id: 'commandcode-router-tui',
    setup(ctx: Plugin.Context) {
      let cursorMs = now();
      const seen = new Set<string>(readNotificationsSince(dir, cursorMs).map((n) => n.id));
      const tick = (): void => {
        try {
          if (!loadConfig(readConfigText(configPath)).config.ui.toast) {
            cursorMs = now();
            return;
          }
          const items = readNotificationsSince(dir, cursorMs);
          for (const item of items) {
            if (item.at > cursorMs) cursorMs = item.at;
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            if (seen.size > MAX_SEEN) {
              for (const oldest of seen) {
                seen.delete(oldest);
                break;
              }
            }
            ctx.ui.toast.show({
              title: item.title,
              message: item.message,
              variant: item.variant,
              duration: TOAST_DURATION_MS,
              ...(item.sessionID === undefined ? {} : { sessionID: item.sessionID }),
            });
          }
        } catch {
          /* falha segura: nunca derruba a interface */
        }
      };
      const timer = setInterval(tick, pollMs);
      timer.unref();
      return () => {
        clearInterval(timer);
        seen.clear();
      };
    },
  };
}

export default createTuiPlugin();
