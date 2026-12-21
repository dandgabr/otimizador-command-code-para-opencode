import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guarda de higiene do código distribuído: `src/` só pode importar o que já importa hoje e não pode
 * executar código dinâmico nem processos. Se algum dia for preciso abrir uma exceção, ela entra aqui,
 * com revisão, e não por acidente.
 */
const SRC = new URL('../../src/', import.meta.url).pathname;

const PERMITIDOS_EXTERNOS = new Set(['zod', 'jsonc-parser', '@opencode/plugin', '@opencode/plugin/tui', 'node:fs', 'node:path', 'node:os', 'node:crypto']);

const PROIBIDOS = [
  'child_process',
  'node:child_process',
  'node:vm',
  'vm',
  'node:worker_threads',
  'node:cluster',
  'node:net',
  'node:tls',
  'node:http',
  'node:https',
  'node:http2',
  'node:dgram',
  'node:dns',
  'node:inspector',
  'node:repl',
  'node:module',
  'node:wasi',
];

function arquivos(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? arquivos(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  );
}

/** Remove comentários para que um aviso em TSDoc ("nunca use eval") não dispare a checagem. */
function semComentarios(codigo: string): string {
  return codigo.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const FONTES = arquivos(SRC).map((f) => ({ nome: f.slice(SRC.length), codigo: semComentarios(readFileSync(f, 'utf8')) }));

describe('higiene de src/', () => {
  it('encontra os arquivos de código', () => {
    expect(FONTES.length).toBeGreaterThan(20);
  });

  it.each(FONTES.map((f) => [f.nome, f.codigo] as const))('%s: só importa módulos permitidos', (_nome, codigo) => {
    const specs = [...codigo.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
    for (const spec of specs) {
      if (spec.startsWith('.')) continue;
      expect(PROIBIDOS, `import proibido: ${spec}`).not.toContain(spec);
      expect(PERMITIDOS_EXTERNOS.has(spec), `import fora da lista permitida: ${spec}`).toBe(true);
    }
  });

  it.each(FONTES.map((f) => [f.nome, f.codigo] as const))('%s: sem execução dinâmica de código', (_nome, codigo) => {
    expect(codigo).not.toMatch(/\beval\s*\(/);
    expect(codigo).not.toMatch(/\bnew\s+Function\s*\(/);
    expect(codigo).not.toMatch(/\bFunction\s*\(\s*['"`]/);
    expect(codigo).not.toMatch(/\bsetTimeout\s*\(\s*['"`]/);
    expect(codigo).not.toMatch(/\bimport\s*\(\s*[^'"\s]/); // import() com argumento dinâmico
    expect(codigo).not.toMatch(/\brequire\s*\(/);
    expect(codigo).not.toMatch(/\bprocess\.(?:binding|dlopen)\b/);
  });

  it('só o adaptador HTTP chama fetch', () => {
    const chamadores = FONTES.filter((f) => /(?<![.\w])fetch\s*\(/.test(f.codigo)).map((f) => f.nome);
    expect(chamadores).toEqual(['adapters/http.ts']);
    const usaGlobal = FONTES.filter((f) => /\?\?\s*fetch\b/.test(f.codigo)).map((f) => f.nome);
    expect(usaGlobal).toEqual(['adapters/http.ts']);
  });
});
