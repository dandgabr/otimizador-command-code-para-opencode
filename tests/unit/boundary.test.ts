import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cosineSimilarity, decideBoundary, extractFiles, tokenize, type BoundaryInput } from '../../src/core/complexity/boundary.ts';
import { check } from './helpers.ts';

const PREV = 'refatore o serviço de pagamento para separar a validação do cartão e o cálculo de juros em src/pay.ts';
const base = (over: Partial<BoundaryInput> = {}): BoundaryInput => ({
  text: 'ok',
  previousText: PREV,
  previousFiles: new Set(['src/pay.ts']),
  isFirstMessage: false,
  isSubagent: false,
  ...over,
});

describe('decideBoundary: regras fixas', () => {
  it('a primeira mensagem é sempre tarefa nova', () => {
    expect(decideBoundary(base({ isFirstMessage: true })).isNewTask).toBe(true);
  });

  it('subagente sempre abre tarefa nova', () => {
    expect(decideBoundary(base({ isSubagent: true })).isNewTask).toBe(true);
  });

  it('/router new força tarefa nova mesmo sendo continuação', () => {
    expect(decideBoundary(base({ forceNew: true, text: 'continue' })).isNewTask).toBe(true);
  });

  it.each(['ok', 'continue', 'sim', 'pode seguir'])('%j é continuação curta', (t) => {
    expect(decideBoundary(base({ text: t })).isNewTask).toBe(false);
  });
});

describe('decideBoundary: marcadores', () => {
  it('"agora" no início com texto suficiente abre tarefa nova', () => {
    const r = decideBoundary(base({ text: 'agora vamos configurar o pipeline de deploy do frontend' }));
    expect(r.isNewTask).toBe(true);
    expect(r.reason).toContain('marcador');
  });

  it('"agora" no meio da frase NÃO é marcador (falso positivo evitado)', () => {
    const r = decideBoundary(base({ text: 'o teste de pagamento agora falha no cálculo de juros do cartão' }));
    expect(r.isNewTask).toBe(false);
  });
});

describe('decideBoundary: arquivos e similaridade', () => {
  it('citar um arquivo da tarefa atual mantém a tarefa', () => {
    const r = decideBoundary(base({ text: 'veja também o comportamento descrito em SRC/PAY.TS sobre estornos' }));
    expect(r.isNewTask).toBe(false);
    expect(r.reason).toContain('arquivo');
  });

  it('assunto sem relação abre tarefa nova', () => {
    const r = decideBoundary(base({ text: 'configure o certificado TLS do servidor nginx e renove o domínio' }));
    expect(r.isNewTask).toBe(true);
  });

  it('continuação do mesmo assunto mantém a tarefa', () => {
    const r = decideBoundary(base({ text: 'no cálculo de juros do cartão use a taxa composta e valide a entrada' }));
    expect(r.isNewTask).toBe(false);
  });

  it('o texto idêntico ao anterior nunca é tarefa nova', () => {
    check(
      fc.property(fc.stringMatching(/^[a-z ]{40,120}$/), (t) => {
        return !decideBoundary(base({ text: t, previousText: t, previousFiles: new Set() })).isNewTask;
      }),
    );
  });

  it('mudança de assunto fica abaixo do limiar customizado e acima com limiar 0', () => {
    const text = 'configure o certificado TLS do servidor nginx e renove o domínio';
    expect(decideBoundary(base({ text }), { cosineThreshold: 0, minTokens: 5 }).isNewTask).toBe(false);
  });
});

describe('cosineSimilarity / tokenize / extractFiles', () => {
  it('é 0 quando um lado não tem palavras úteis', () => {
    expect(cosineSimilarity('', 'qualquer coisa útil aqui')).toBe(0);
    expect(cosineSimilarity('a o de', 'de o a')).toBe(0);
  });

  it('é 1 para textos iguais e simétrica', () => {
    expect(cosineSimilarity('banco de dados postgres', 'banco de dados postgres')).toBeCloseTo(1, 10);
    expect(cosineSimilarity('banco postgres rapido', 'postgres lento banco')).toBeCloseTo(
      cosineSimilarity('postgres lento banco', 'banco postgres rapido'),
      10,
    );
  });

  it('tokenize remove palavras vazias e tokens curtos', () => {
    expect(tokenize('Isso é o teste de API')).toEqual(['teste', 'api']);
  });

  it('extractFiles ignora caixa e extensões desconhecidas', () => {
    expect([...extractFiles('veja SRC/A.ts e notas.xyz')]).toEqual(['src/a.ts']);
  });
});
