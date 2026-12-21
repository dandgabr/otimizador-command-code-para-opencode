import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { emitNotification, NOTIFICATIONS_FILE, readNotificationsSince } from '../../src/adapters/notifications.ts';

const dirs: string[] = [];
const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ccr-notif-'));
  dirs.push(d);
  return d;
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('notifications', () => {
  it('emite e lê apenas avisos posteriores ao cursor, descartando linhas inválidas', () => {
    const dir = makeDir();
    emitNotification(undefined, { id: '0', at: 100, title: 'T', message: 'M', variant: 'info' });
    expect(readNotificationsSince(undefined, 0)).toEqual([]);
    expect(readNotificationsSince(dir, 0)).toEqual([]);

    emitNotification(dir, { id: '1', at: 100, title: 'T1', message: 'M1', variant: 'info' });
    emitNotification(dir, { id: '2', at: 200, title: 'T2', message: 'M2', variant: 'warning', sessionID: 's1' });
    emitNotification(dir, { id: '3', at: 200, title: 'T3', message: 'M3', variant: 'error' });
    // Payload inválido é ignorado na escrita.
    emitNotification(dir, { id: '', at: 300, title: 'T', message: 'M', variant: 'info' });
    expect(statSync(join(dir, NOTIFICATIONS_FILE)).mode & 0o777).toBe(0o600);
    writeFileSync(join(dir, NOTIFICATIONS_FILE), '{ ruim\n{"id":""}\n\n', { flag: 'a' });
    // Limite inclusivo: preserva múltiplos avisos gravados no mesmo ms.
    expect(readNotificationsSince(dir, 200)).toEqual([
      { id: '2', at: 200, title: 'T2', message: 'M2', variant: 'warning', sessionID: 's1' },
      { id: '3', at: 200, title: 'T3', message: 'M3', variant: 'error' },
    ]);
  });

  it('recusa symlink, diretório e falha de escrita sem lançar', () => {
    const dir = makeDir();
    const target = join(dir, 'alvo.jsonl');
    writeFileSync(target, `${JSON.stringify({ id: '1', at: 10, title: 'T', message: 'M', variant: 'info' })}\n`);
    symlinkSync(target, join(dir, NOTIFICATIONS_FILE));
    expect(readNotificationsSince(dir, 0)).toEqual([]);

    const dir2 = makeDir();
    mkdirSync(join(dir2, NOTIFICATIONS_FILE));
    expect(readNotificationsSince(dir2, 0)).toEqual([]);

    const missing = join(makeDir(), 'nao-existe');
    expect(() => { emitNotification(missing, { id: '1', at: 10, title: 'T', message: 'M', variant: 'error' }); }).not.toThrow();
  });
});
