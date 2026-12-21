import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guarda da própria esteira: as regras de segurança dos workflows viram teste, para que um PR que as
 * enfraqueça (ação sem SHA, `pull_request_target`, segredo, job sem timeout) falhe na CI em vez de
 * depender de alguém notar na revisão. Leitura por texto, sem parser de YAML (zero dependência nova);
 * a sintaxe de verdade é conferida pelo actionlint e pelo zizmor no job "workflows".
 */
const RAIZ = new URL('../../.github/', import.meta.url).pathname;
const DIR_WORKFLOWS = join(RAIZ, 'workflows');

const workflows = readdirSync(DIR_WORKFLOWS)
  .filter((f) => f.endsWith('.yml'))
  .map((f) => ({ nome: f, texto: readFileSync(join(DIR_WORKFLOWS, f), 'utf8') }));

const arquivosDeAcao = [
  { nome: 'actions/preparar-node/action.yml', texto: readFileSync(join(RAIZ, 'actions/preparar-node/action.yml'), 'utf8') },
];

/** Linhas de código do YAML, sem comentários de linha inteira. */
const linhas = (texto: string): string[] => texto.split('\n').filter((l) => !/^\s*#/.test(l));

/** Divide a seção `jobs:` em blocos por job (chave com 2 espaços de indentação). */
function jobs(texto: string): { id: string; corpo: string }[] {
  const idx = texto.search(/^jobs:\s*$/m);
  if (idx < 0) return [];
  const secao = texto.slice(idx).split('\n').slice(1);
  const blocos: { id: string; corpo: string }[] = [];
  for (const linha of secao) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(linha);
    if (m?.[1] !== undefined) blocos.push({ id: m[1], corpo: '' });
    else if (blocos.length > 0) (blocos[blocos.length - 1] as { corpo: string }).corpo += `${linha}\n`;
  }
  return blocos;
}

describe('workflows: política de segurança', () => {
  it('existem os workflows esperados', () => {
    expect(workflows.map((w) => w.nome).sort()).toEqual(['ci.yml', 'mutation.yml', 'publish.yml', 'scorecard.yml', 'security.yml']);
  });

  describe.each(workflows.map((w) => [w.nome, w.texto] as const))('%s', (_nome, texto) => {
    const codigo = linhas(texto).join('\n');

    it('não usa pull_request_target nem workflow_run', () => {
      expect(codigo).not.toMatch(/pull_request_target/);
      expect(codigo).not.toMatch(/workflow_run/);
    });

    it('só usa o GITHUB_TOKEN: nenhum outro segredo e nenhuma credencial da Command Code', () => {
      const segredos = [...codigo.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
      expect(segredos).toEqual([]);
      expect(codigo).not.toMatch(/secrets\s*:\s*inherit/);
      expect(codigo).not.toMatch(/^\s*CMD_API_KEY\s*:/m);
      expect(codigo).not.toMatch(/commandcode\.ai/i);
    });

    it('declara permissions no topo (vazio ou mínimo)', () => {
      expect(texto).toMatch(/^permissions:( \{\})?$/m);
      expect(texto).not.toMatch(/^permissions:\s*write-all/m);
      expect(texto).not.toMatch(/^\s+contents:\s*write/m);
    });

    it('todo job tem timeout-minutes (exceto chamadas de workflow reutilizável)', () => {
      const lista = jobs(texto);
      expect(lista.length).toBeGreaterThan(0);
      for (const j of lista) {
        if (/^ {4}uses:/m.test(j.corpo)) continue;
        expect(j.corpo, `job ${j.id} sem timeout-minutes`).toMatch(/^ {4}timeout-minutes:\s*\d+/m);
      }
    });

    it('todo job declara permissions próprias', () => {
      for (const j of jobs(texto)) {
        expect(j.corpo, `job ${j.id} sem permissions`).toMatch(/^ {4}permissions:/m);
      }
    });

    it('todo checkout usa persist-credentials: false', () => {
      const partes = texto.split(/uses:\s*actions\/checkout@/).slice(1);
      for (const p of partes) {
        const bloco = p.split(/\n\s*- /)[0] ?? '';
        expect(bloco).toMatch(/persist-credentials:\s*false/);
      }
    });

    it('nenhuma expressão de contexto controlável por quem abre o PR dentro de run:', () => {
      // Título, corpo, nome de branch e mensagens de commit nunca devem ser interpolados em script.
      const perigosos = /\$\{\{\s*github\.(event\.(pull_request\.(title|body|head\.ref|head\.label)|issue\.(title|body)|comment\.body|head_commit\.message)|head_ref)/;
      expect(codigo).not.toMatch(perigosos);
    });
  });

  it('as ações usam SHA de commit completo (ou carregam o comentário TODO pin)', () => {
    for (const { nome, texto } of [...workflows, ...arquivosDeAcao]) {
      for (const l of linhas(texto)) {
        const m = /^[ -]*uses: (\S+)/.exec(l);
        if (m?.[1] === undefined) continue;
        const alvo = m[1];
        if (alvo.startsWith('./')) continue;
        const ok = /@[0-9a-f]{40}$/.test(alvo) || /#\s*TODO pin/.test(l);
        expect(ok, `${nome}: ação sem SHA completo: ${alvo}`).toBe(true);
      }
    }
  });

  it('o ci.yml expõe o job agregador com nome estável e depende de todos', () => {
    const ci = workflows.find((w) => w.nome === 'ci.yml')?.texto ?? '';
    const agregador = jobs(ci).find((j) => j.id === 'required-checks');
    expect(agregador).toBeDefined();
    expect(agregador?.corpo).toMatch(/^ {4}name:\s*required-checks\s*$/m);
    const ids = jobs(ci)
      .map((j) => j.id)
      .filter((id) => id !== 'required-checks');
    const needs = /needs:\s*\[([^\]]*)\]/.exec(agregador?.corpo ?? '')?.[1] ?? '';
    expect(needs.split(',').map((s) => s.trim()).sort()).toEqual([...ids].sort());
  });

  it('o ci.yml tem concurrency e os gatilhos pedidos', () => {
    const ci = workflows.find((w) => w.nome === 'ci.yml')?.texto ?? '';
    expect(ci).toMatch(/^concurrency:/m);
    for (const g of ['pull_request:', 'push:', 'merge_group:', 'workflow_dispatch:']) expect(ci).toContain(g);
  });

  it('os workflows reutilizáveis aceitam workflow_call e têm agendamento semanal', () => {
    for (const nome of ['security.yml', 'mutation.yml']) {
      const t = workflows.find((w) => w.nome === nome)?.texto ?? '';
      expect(t, nome).toMatch(/^ {2}workflow_call:/m);
      expect(t, nome).toMatch(/^ {2}schedule:/m);
    }
  });

  it('nenhum nome de job colide com o contexto exigido, exceto o agregador', () => {
    const nomes = workflows.flatMap((w) => [...w.texto.matchAll(/^ {4}name:\s*(.+)$/gm)].map((m) => m[1]?.trim()));
    expect(nomes.filter((n) => n === 'required-checks')).toHaveLength(1);
  });

  it('a CI não recebe credencial da Command Code', () => {
    if (process.env['CI'] === 'true') expect(process.env['CMD_API_KEY']).toBeUndefined();
    else expect(true).toBe(true);
  });
});
