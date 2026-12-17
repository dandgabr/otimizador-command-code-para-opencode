import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fault = vi.hoisted(() => ({ writeSync: false, appendFileSync: false }));
const enospc = (): Error => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeSync: (...args: Parameters<typeof actual.writeSync>): number => {
      if (fault.writeSync) throw enospc();
      return actual.writeSync(...args);
    },
    appendFileSync: (...args: Parameters<typeof actual.appendFileSync>): void => {
      if (fault.appendFileSync) throw enospc();
      actual.appendFileSync(...args);
    },
  };
});

const { appendLine, ensureSecureDir, loadOrCreateSecret, writeFileAtomic } = await import('../../src/adapters/store.ts');

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ccr-fault-'));
  ensureSecureDir(root);
});
afterEach(() => {
  fault.writeSync = false;
  fault.appendFileSync = false;
  rmSync(root, { recursive: true, force: true });
});

describe('disco cheio (ENOSPC simulado)', () => {
  it('writeFileAtomic: lança, preserva o conteúdo anterior e não deixa temporário', () => {
    const f = join(root, 'dados.json');
    writeFileAtomic(f, 'antigo');
    fault.writeSync = true;
    expect(() => { writeFileAtomic(f, 'novo'); }).toThrow(/ENOSPC/);
    fault.writeSync = false;
    expect(readFileSync(f, 'utf8')).toBe('antigo');
    expect(readdirSync(root)).toEqual(['dados.json']);
  });

  it('loadOrCreateSecret: falha ao criar a chave propaga o erro e não deixa arquivo parcial', () => {
    fault.writeSync = true;
    expect(() => loadOrCreateSecret(root)).toThrow(/ENOSPC/);
    expect(readdirSync(root)).toEqual([]);
    fault.writeSync = false;
    expect(loadOrCreateSecret(root)).toHaveLength(32); // recupera quando há espaço de novo
  });

  it('appendLine: lança, fecha o descritor e o log continua utilizável depois', () => {
    appendLine(root, 'decisions.jsonl', '{"n":1}');
    fault.appendFileSync = true;
    expect(() => { appendLine(root, 'decisions.jsonl', '{"n":2}'); }).toThrow(/ENOSPC/);
    fault.appendFileSync = false;
    appendLine(root, 'decisions.jsonl', '{"n":3}');
    expect(readFileSync(join(root, 'decisions.jsonl'), 'utf8')).toBe('{"n":1}\n{"n":3}\n');
  });

  it('um arquivo temporário órfão de uma execução anterior não atrapalha novas gravações', () => {
    writeFileSync(join(root, 'x.json.deadbeef.tmp'), 'lixo');
    writeFileAtomic(join(root, 'x.json'), 'ok');
    expect(readFileSync(join(root, 'x.json'), 'utf8')).toBe('ok');
  });
});
