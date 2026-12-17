import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendLine, ensureSecureDir, LOG_ROTATE_BYTES, loadOrCreateSecret, pseudonym, writeFileAtomic } from '../../src/adapters/store.ts';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ccr-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const mode = (p: string): number => statSync(p).mode & 0o777;

describe('ensureSecureDir', () => {
  it('cria com 0700 e corrige permissão frouxa', () => {
    const d = join(root, 'a', 'b');
    ensureSecureDir(d);
    expect(mode(d)).toBe(0o700);
  });

  it('recusa symlink e arquivo comum no lugar do diretório', () => {
    const real = join(root, 'real');
    ensureSecureDir(real);
    symlinkSync(real, join(root, 'link'));
    expect(() => { ensureSecureDir(join(root, 'link')); }).toThrow();
    writeFileSync(join(root, 'file'), 'x');
    expect(() => { ensureSecureDir(join(root, 'file')); }).toThrow();
  });
});

describe('writeFileAtomic', () => {
  it('grava 0600, sem deixar temporários', () => {
    const d = join(root, 's');
    ensureSecureDir(d);
    const f = join(d, 'x.json');
    writeFileAtomic(f, '{"a":1}');
    expect(readFileSync(f, 'utf8')).toBe('{"a":1}');
    expect(mode(f)).toBe(0o600);
    expect(readdirSync(d)).toEqual(['x.json']);
  });
});

describe('appendLine', () => {
  it('anexa linhas 0600 e recusa symlink', () => {
    const d = join(root, 's');
    ensureSecureDir(d);
    appendLine(d, 'log.jsonl', '{"n":1}');
    appendLine(d, 'log.jsonl', '{"n":2}');
    expect(readFileSync(join(d, 'log.jsonl'), 'utf8')).toBe('{"n":1}\n{"n":2}\n');
    expect(mode(join(d, 'log.jsonl'))).toBe(0o600);
    const target = join(root, 'alvo');
    writeFileSync(target, 'intacto');
    symlinkSync(target, join(d, 'evil.jsonl'));
    expect(() => { appendLine(d, 'evil.jsonl', 'x'); }).toThrow();
    expect(readFileSync(target, 'utf8')).toBe('intacto');
  });

  it('rotaciona ao passar do limite', () => {
    const d = join(root, 's');
    ensureSecureDir(d);
    writeFileSync(join(d, 'log.jsonl'), 'x'.repeat(LOG_ROTATE_BYTES + 1), { mode: 0o600 });
    appendLine(d, 'log.jsonl', 'novo');
    expect(existsSync(join(d, 'log.jsonl.1'))).toBe(true);
    expect(readFileSync(join(d, 'log.jsonl'), 'utf8')).toBe('novo\n');
  });
});

describe('segredo HMAC', () => {
  it('é criado uma vez com 32 bytes e 0600, e reutilizado', () => {
    const d = join(root, 's');
    ensureSecureDir(d);
    const a = loadOrCreateSecret(d);
    const b = loadOrCreateSecret(d);
    expect(a).toHaveLength(32);
    expect(a.equals(b)).toBe(true);
    expect(mode(join(d, 'hmac.key'))).toBe(0o600);
  });

  it('pseudônimo é estável, não revela o valor e muda com a chave', () => {
    const k1 = Buffer.alloc(32, 1);
    const k2 = Buffer.alloc(32, 2);
    expect(pseudonym(k1, 'sessao-1')).toBe(pseudonym(k1, 'sessao-1'));
    expect(pseudonym(k1, 'sessao-1')).not.toBe(pseudonym(k2, 'sessao-1'));
    expect(pseudonym(k1, 'sessao-1')).not.toContain('sessao');
  });
});
