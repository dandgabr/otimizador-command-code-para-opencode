import { appendFileSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Diretório de estado do roteador (0700). */
export function stateDir(): string {
  const base = process.env['XDG_STATE_HOME'] ?? join(homedir(), '.local', 'state');
  return join(base, 'commandcode-router');
}

/**
 * Garante o diretório de estado com permissão 0700, recusando symlink e dono diferente.
 *
 * @param dir - Caminho do diretório.
 * @throws {Error} Se for symlink, não for diretório ou pertencer a outro usuário.
 */
export function ensureSecureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('diretório de estado inválido');
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error('diretório de estado de outro usuário');
  chmodSync(dir, 0o700);
}

/**
 * Escreve um arquivo de forma atômica (temporário `O_EXCL` no mesmo diretório + rename), modo 0600.
 *
 * @param path - Destino.
 * @param data - Conteúdo.
 */
export function writeFileAtomic(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true }); // disco cheio ou falha de escrita não deixa temporário para trás
    throw e;
  }
}

/** Tamanho a partir do qual o log é rotacionado (1 MiB). */
export const LOG_ROTATE_BYTES = 1024 * 1024;

/**
 * Anexa uma linha a um JSONL 0600, sem seguir symlink, rotacionando ao passar de {@link LOG_ROTATE_BYTES}.
 *
 * @param dir - Diretório de estado (já seguro).
 * @param name - Nome do arquivo.
 * @param line - Linha sem quebra.
 */
export function appendLine(dir: string, name: string, line: string): void {
  const path = join(dir, name);
  try {
    if (lstatSync(path).size > LOG_ROTATE_BYTES) renameSync(path, `${path}.1`);
  } catch {
    /* ainda não existe */
  }
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('log inválido');
    appendFileSync(fd, `${line}\n`);
  } finally {
    closeSync(fd);
  }
}

/** Chave HMAC local (32 bytes, criada uma vez, 0600). */
export function loadOrCreateSecret(dir: string): Buffer {
  const path = join(dir, 'hmac.key');
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const buf = Buffer.alloc(32);
      const n = readFully(fd, buf);
      if (n === 32) return buf;
    } finally {
      closeSync(fd);
    }
  } catch {
    /* cria abaixo */
  }
  const key = randomBytes(32);
  writeFileAtomic(path, key);
  return key;
}

function readFully(fd: number, buf: Buffer): number {
  let total = 0;
  while (total < buf.length) {
    const n = readSync(fd, buf, total, buf.length - total, null);
    if (n === 0) break;
    total += n;
  }
  return total;
}

/**
 * Pseudônimo estável de um identificador (HMAC-SHA256 truncado), para o log não expor IDs de sessão.
 *
 * @param secret - Chave local.
 * @param value - Valor a pseudonimizar.
 */
export function pseudonym(secret: Buffer, value: string): string {
  return createHmac('sha256', secret).update(value).digest('hex').slice(0, 16);
}
