import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from '@opencode/plugin/tui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emitNotification } from '../../src/adapters/notifications.ts';
import { createTuiPlugin } from '../../src/plugin/tui.ts';

const dirs: string[] = [];
const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ccr-tui-'));
  dirs.push(d);
  return d;
};

afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const fakeTuiCtx = (show = vi.fn()): { ctx: Plugin.Context; show: ReturnType<typeof vi.fn> } => ({
  ctx: { ui: { toast: { show } } } as unknown as Plugin.Context,
  show,
});

describe('plugin TUI (toast)', () => {
  it('exibe novos avisos, deduplica por id e respeita limite de cache e cleanup', () => {
    const dir = makeDir();
    const configPath = join(dir, 'config.jsonc');
    let clock = 1000;
    let tick: (() => void) | undefined;
    const fakeTimer = { unref: vi.fn(), ref: vi.fn() };
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
      tick = fn;
      return fakeTimer;
    }) as unknown as typeof setInterval);
    const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => undefined);

    // Aviso pré-existente no mesmo ms de setup() é semeado em seen e não é reexibido.
    emitNotification(dir, { id: 'pre-existing', at: 1000, title: 'Pre', message: 'Antigo', variant: 'info' });
    const { ctx, show } = fakeTuiCtx();
    const def = createTuiPlugin({ configPath, dir, pollMs: 500, now: () => clock });
    const cleanup = def.setup(ctx) as () => void;
    expect(fakeTimer.unref).toHaveBeenCalledTimes(1);
    tick?.();
    expect(show).not.toHaveBeenCalled();

    // Emite aviso antes de avançar o cursor; mesma id não repete.
    emitNotification(dir, { id: 'a1', at: 1001, title: 'T', message: 'M', variant: 'info', sessionID: 's1' });
    emitNotification(dir, { id: 'a1', at: 1002, title: 'T', message: 'M', variant: 'info' });
    emitNotification(dir, { id: 'a2', at: 1001, title: 'T2', message: 'M2', variant: 'warning' });
    tick?.();
    expect(show).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenNthCalledWith(1, { title: 'T', message: 'M', variant: 'info', duration: 4000, sessionID: 's1' });
    expect(show).toHaveBeenNthCalledWith(2, { title: 'T2', message: 'M2', variant: 'warning', duration: 4000 });

    // Estoura limite MAX_SEEN (500) e comprova evicção do item mais antigo (m-0).
    for (let i = 0; i < 505; i++) {
      emitNotification(dir, { id: `m-${String(i)}`, at: 2000 + i, title: 'T', message: 'M', variant: 'info' });
    }
    tick?.();
    expect(show).toHaveBeenCalledTimes(507);
    emitNotification(dir, { id: 'm-0', at: 3000, title: 'T', message: 'M', variant: 'info' });
    tick?.();
    expect(show).toHaveBeenCalledTimes(508);

    // ui.toast: false suprime exibição e avança o cursor.
    writeFileSync(configPath, '{ "ui": { "toast": false } }');
    clock = 9000;
    emitNotification(dir, { id: 'sup', at: 8000, title: 'T', message: 'M', variant: 'error' });
    tick?.();
    expect(show).toHaveBeenCalledTimes(508);

    cleanup();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it('falhas no host de toast não lançam exceção', () => {
    const dir = makeDir();
    let tick: (() => void) | undefined;
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
      tick = fn;
      return { unref: () => undefined };
    }) as unknown as typeof setInterval);
    const { ctx } = fakeTuiCtx(vi.fn(() => { throw new Error('sem tui'); }));
    const def = createTuiPlugin({ configPath: join(dir, 'c.jsonc'), dir, now: () => 0 });
    void def.setup(ctx);
    emitNotification(dir, { id: 'x', at: 10, title: 'T', message: 'M', variant: 'error' });
    expect(() => { tick?.(); }).not.toThrow();
  });

  it('avalia XDG_CONFIG_HOME sob demanda (definido, vazio ou ausente)', () => {
    const prev = process.env['XDG_CONFIG_HOME'];
    try {
      process.env['XDG_CONFIG_HOME'] = makeDir();
      expect(createTuiPlugin().id).toBe('commandcode-router-tui');
      process.env['XDG_CONFIG_HOME'] = '';
      expect(createTuiPlugin().id).toBe('commandcode-router-tui');
      delete process.env['XDG_CONFIG_HOME'];
      expect(createTuiPlugin().id).toBe('commandcode-router-tui');
    } finally {
      if (prev === undefined) delete process.env['XDG_CONFIG_HOME'];
      else process.env['XDG_CONFIG_HOME'] = prev;
    }
  });
});
