import type { Category, Tier } from '../types.ts';

/**
 * Radicais (já sem acento e em minúsculas) que indicam cada faixa de complexidade.
 * Casam como prefixo de palavra. Frases com espaço valem mais.
 */
export const TIER_KEYWORDS: Readonly<Record<Tier, readonly string[]>> = {
  1: [
    'renome', 'rename', 'grep', 'liste', 'listar', 'list all', 'resum', 'summari', 'mensagem de commit',
    'commit message', 'boilerplate', 'formata', 'format ', 'typo', 'erro de digita', 'traduz', 'translate',
    'docstring', 'ordenar', 'mover arquivo', 'move file', 'imprim',
  ],
  2: [
    'implement', 'adicion', 'add ', 'crie', 'create', 'teste', 'test', 'corrig', 'fix', 'ajust', 'atualiz',
    'update', 'endpoint', 'componente', 'component', 'funcao', 'function', 'escrev', 'write', 'feature',
    'funcionalidade',
  ],
  3: [
    'refator', 'refactor', 'debug', 'depur', 'investig', 'por que', 'why ', 'trava', 'travando', 'hang',
    'deadlock', 'race condition', 'condicao de corrida', 'vazamento', 'leak', 'performance', 'desempenho',
    'otimiz', 'optimiz', 'planej', 'roadmap', 'varios arquivos', 'multiple files', 'migrar', 'migrate',
    'intermitente', 'flaky', 'nao funciona', 'does not work',
  ],
  4: [
    'arquitetur', 'architect', 'seguranca', 'security', 'vulnerab', 'threat', 'modelagem de ameaca',
    'design de sistema', 'system design', 'decisao tecnica', 'trade-off', 'tradeoff', 'auditoria', 'audit',
    'criptograf', 'crypto', 'autenticacao', 'authentication', 'autorizacao', 'authorization', 'compliance',
    'lgpd', 'gdpr', 'incidente', 'incident',
  ],
};

/** Radicais que indicam cada categoria de tarefa. */
export const CATEGORY_KEYWORDS: Readonly<Record<Category, readonly string[]>> = {
  mecanica: ['renome', 'rename', 'grep', 'liste', 'resum', 'summari', 'commit', 'boilerplate', 'formata', 'typo', 'traduz', 'docstring'],
  geracao: ['implement', 'crie', 'create', 'escrev', 'write', 'feature', 'funcionalidade', 'adicion', 'add '],
  bug: ['bug', 'erro', 'error', 'corrig', 'fix', 'falha', 'fail', 'trava', 'hang', 'deadlock', 'crash', 'por que', 'why '],
  refatoracao: ['refator', 'refactor', 'reorganiz', 'migrar', 'migrate', 'varios arquivos', 'multiple files', 'limpar', 'cleanup'],
  agentico: ['execute', 'rode', 'run ', 'instale', 'install', 'deploy', 'pipeline', 'terminal', 'shell', 'script'],
  planejamento: ['planej', 'plan ', 'roadmap', 'arquitetur', 'architect', 'design', 'projete', 'estrategia', 'strategy', 'trade-off', 'tradeoff'],
  busca: ['procure', 'encontre', 'find', 'search', 'onde fica', 'where is', 'explique', 'explain', 'como funciona', 'how does'],
  seguranca: ['seguranca', 'security', 'vulnerab', 'threat', 'auditoria', 'audit', 'criptograf', 'crypto', 'autenticacao', 'authentication', 'autorizacao', 'lgpd', 'gdpr', 'owasp'],
  frontend: ['frontend', 'css', 'html', 'react', 'vue', 'componente', 'component', 'tela', 'layout', 'ui ', 'ux '],
  testes: ['teste', 'test', 'cobertura', 'coverage', 'mock', 'fixture', 'vitest', 'jest', 'pytest'],
};

/** Marcadores que indicam mudança de assunto no início de um prompt. */
export const TOPIC_SHIFT_MARKERS: readonly string[] = [
  'agora', 'now ', 'outra coisa', 'something else', 'mudando de assunto', 'new topic', 'novo assunto',
  'proxima tarefa', 'next task', 'esqueca isso', 'forget that', 'em outro projeto', 'unrelated',
];
