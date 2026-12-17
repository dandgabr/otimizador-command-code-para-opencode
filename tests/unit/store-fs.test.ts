import { execFileSync } from 'node:child_process';
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendLine, ensureSecureDir, LOG_ROTATE_BYTES, loadOrCreateSecret, pseudonym, stateDir } from '../../src/adapters/store.ts';
import { check } from './helpers.ts';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ccr-fs-')); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
const mode = (p: string): number => statSync(p).mode & 0o777;

describe('stateDir', () => {
  it('usa XDG_STATE_HOME quando definido', () => {
    vi.stubEnv('XDG_STATE_HOME', root);
    expect(stateDir()).toBe(join(root, 'commandcode-router'));
  });

  it('sem XDG_STATE_HOME cai em ~/.local/state', () => {
    vi.stubEnv('XDG_STATE_HOME', undefined);
    expect(stateDir()).toBe(join(homedir(), '.local', 'state', 'commandcode-router'));
  });
});

describe('ensureSecureDir: dono e permissões', () => {
  it('recusa diretório de outro usuário', () => {
    const d = join(root, 'alheio');
    mkdirSync(d);
    const uid = process.getuid?.() ?? 0;
    vi.spyOn(process, 'getuid').mockReturnValue(uid + 1);
    expect(() => { ensureSecureDir(d); }).toThrow(/outro usuário/);
  });

  it('aperta um diretório existente com permissão frouxa para 0700', () => {
    const d = join(root, 'frouxo');
    mkdirSync(d, { mode: 0o755 });
    ensureSecureDir(d);
    expect(mode(d)).toBe(0o700);
  });

  it('em plataformas sem getuid (Windows) não verifica o dono e não falha', () => {
    const d = join(root, 'semuid');
    const original = process.getuid;
    Object.defineProperty(process, 'getuid', { value: undefined, configurable: true });
    try {
      expect(() => { ensureSecureDir(d); }).not.toThrow();
    } finally {
      Object.defineProperty(process, 'getuid', { value: original, configurable: true });
    }
  });
});

describe('appendLine: alvos hostis', () => {
  it('um diretório no lugar do log falha sem corromper nada', () => {
    mkdirSync(join(root, 'decisions.jsonl'));
    expect(() => { appendLine(root, 'decisions.jsonl', '{}'); }).toThrow();
  });

  it('symlink pendurado (alvo inexistente) é recusado e o alvo não é criado', () => {
    const alvo = join(root, 'alvo-externo');
    symlinkSync(alvo, join(root, 'decisions.jsonl'));
    expect(() => { appendLine(root, 'decisions.jsonl', '{}'); }).toThrow();
    expect(existsSync(alvo)).toBe(false);
  });

  it('symlink para arquivo existente é recusado e o conteúdo do alvo não muda', () => {
    const alvo = join(root, 'precioso.txt');
    writeFileSync(alvo, 'intacto');
    symlinkSync(alvo, join(root, 'decisions.jsonl'));
    expect(() => { appendLine(root, 'decisions.jsonl', '{}'); }).toThrow();
    expect(readFileSync(alvo, 'utf8')).toBe('intacto');
  });

  it('a rotação preserva só uma geração anterior (.1) e recomeça o log', () => {
    const f = join(root, 'decisions.jsonl');
    writeFileSync(f, 'a'.repeat(LOG_ROTATE_BYTES + 1));
    appendLine(root, 'decisions.jsonl', 'novo');
    expect(readFileSync(f, 'utf8')).toBe('novo\n');
    expect(statSync(`${f}.1`).size).toBe(LOG_ROTATE_BYTES + 1);
    writeFileSync(f, 'b'.repeat(LOG_ROTATE_BYTES + 1));
    appendLine(root, 'decisions.jsonl', 'outro');
    expect(readFileSync(`${f}.1`, 'utf8').startsWith('b')).toBe(true);
  });

  it('exatamente no limite ainda não rotaciona', () => {
    const f = join(root, 'decisions.jsonl');
    writeFileSync(f, 'a'.repeat(LOG_ROTATE_BYTES));
    appendLine(root, 'decisions.jsonl', 'x');
    expect(existsSync(`${f}.1`)).toBe(false);
  });

  const mkfifo = ((): boolean => {
    try {
      execFileSync('mkfifo', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!mkfifo)('um FIFO no lugar do log é recusado depois do open (não é arquivo regular)', () => {
    const fifo = join(root, 'decisions.jsonl');
    execFileSync('mkfifo', [fifo]);
    const reader = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK); // sem leitor o open de escrita bloquearia
    try {
      expect(() => { appendLine(root, 'decisions.jsonl', '{}'); }).toThrow(/log inválido/);
    } finally {
      closeSync(reader);
    }
  });
});

describe('segredo HMAC: arquivo corrompido ou hostil', () => {
  it.each([
    ['vazio', Buffer.alloc(0)],
    ['truncado (10 bytes)', Buffer.alloc(10, 7)],
    ['truncado (31 bytes)', Buffer.alloc(31, 7)],
  ])('chave %s é substituída por uma nova de 32 bytes, 0600', (_n, content) => {
    const p = join(root, 'hmac.key');
    writeFileSync(p, content);
    const key = loadOrCreateSecret(root);
    expect(key).toHaveLength(32);
    expect(key.equals(Buffer.alloc(32, 7))).toBe(false);
    expect(statSync(p).size).toBe(32);
    expect(mode(p)).toBe(0o600);
    expect(loadOrCreateSecret(root).equals(key)).toBe(true);
  });

  it('chave maior que 32 bytes usa os 32 primeiros (estável)', () => {
    writeFileSync(join(root, 'hmac.key'), Buffer.alloc(64, 9));
    expect(loadOrCreateSecret(root).equals(Buffer.alloc(32, 9))).toBe(true);
  });

  it('symlink no lugar da chave não é seguido: o alvo fica intacto e o link é substituído', () => {
    const alvo = join(root, 'alvo.bin');
    writeFileSync(alvo, Buffer.alloc(32, 5));
    symlinkSync(alvo, join(root, 'hmac.key'));
    const key = loadOrCreateSecret(root);
    expect(key.equals(Buffer.alloc(32, 5))).toBe(false);
    expect(readFileSync(alvo).equals(Buffer.alloc(32, 5))).toBe(true);
  });
});

describe('pseudonym: propriedades', () => {
  const secret = Buffer.alloc(32, 1);

  it('é determinístico, hexadecimal de 16 caracteres, e valores distintos não colidem', () => {
    check(fc.property(fc.string(), fc.string(), (a, b) => {
      const pa = pseudonym(secret, a);
      return /^[0-9a-f]{16}$/.test(pa) && pa === pseudonym(secret, a) && (a === b || pa !== pseudonym(secret, b));
    }));
  });

  it('nunca contém o valor original', () => {
    expect(pseudonym(secret, 'ses_abcdef123456')).not.toContain('abcdef');
  });
});
