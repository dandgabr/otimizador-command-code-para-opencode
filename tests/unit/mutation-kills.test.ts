/**
 * Testes guiados por mutação (Stryker): cada bloco fecha um grupo de mutantes que sobreviviam
 * à suíte por falta de uma asserção precisa (limites, empates, textos de motivo, defaults).
 */
import { describe, expect, it } from 'vitest';
import { parseProviderError, planFromMessageName, toEpochMs } from '../../src/adapters/commandcode/errors.ts';
import { cosineSimilarity, decideBoundary, extractFiles, tokenize } from '../../src/core/complexity/boundary.ts';
import { isComplaint, isRepeat } from '../../src/core/complexity/escalation.ts';
import { classifyHeuristic, normalize } from '../../src/core/complexity/heuristics.ts';
import { CATEGORY_KEYWORDS, TIER_KEYWORDS, TOPIC_SHIFT_MARKERS } from '../../src/core/complexity/keywords.ts';
import { DEFAULT_POLICY, decideOnDemand, localDayKey } from '../../src/core/policy.ts';
import { creditsFor, costUsd, selectPriceBand } from '../../src/core/pricing.ts';
import { adjustByHistory, combineMetrics, fitLinear } from '../../src/core/quality.ts';
import { pickVariant, selectModel, type SelectInput } from '../../src/core/selector.ts';
import { CATEGORIES } from '../../src/core/types.ts';
import { windowPressure } from '../../src/core/windows.ts';
import { band, DEEPSEEK, SONNET, utc } from './helpers.ts';

const words = (n: number, skip = 0): string => Array.from({ length: n }, (_, i) => `palavra${String.fromCharCode(97 + i + skip)}x`).join(' ');

describe('errors: bordas de interpretação', () => {
  it('nome de plano com espaços nas pontas é normalizado', () => {
    expect(planFromMessageName('  Max 10× ')).toBe('individual-max');
    expect(planFromMessageName('\tTeams')).toBe('teams-pro');
  });

  it('"available in Pro plan" (singular) identifica o plano mínimo', () => {
    expect(parseProviderError(403, 'MODEL_NOT_IN_PLAN: this model is available in Pro plan only')).toMatchObject({ kind: 'model_not_in_plan', minimumPlan: 'individual-pro' });
    expect(parseProviderError(403, 'MODEL_NOT_IN_PLAN: available in Pro plans')).toMatchObject({ minimumPlan: 'individual-pro' });
  });

  it('o código RATE_LIMITED basta mesmo sem status 429', () => {
    expect(parseProviderError(400, JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'devagar' } }))).toMatchObject({ kind: 'rate_limited' });
    expect(parseProviderError(400, JSON.stringify({ error: { code: 'OUTRO', message: 'devagar' } }))).toBeUndefined();
  });

  it('"reset at" (singular) e "resets at" na mensagem', () => {
    expect(parseProviderError(429, '{"error":{"message":"limite. reset at 2026-12-18T10:00:00Z"}}')).toMatchObject({ resetAtMs: Date.parse('2026-12-18T10:00:00Z') });
    expect(parseProviderError(429, '{"error":{"message":"limite. resets at 2026-12-18T10:00:00Z"}}')).toMatchObject({ resetAtMs: Date.parse('2026-12-18T10:00:00Z') });
  });

  it('a mensagem de um corpo que não é JSON é cortada em 500 caracteres', () => {
    const e = parseProviderError(429, 'x'.repeat(2000));
    expect(e?.message).toHaveLength(500);
  });

  it('string vazia ou só com espaços não vira instante', () => {
    expect(toEpochMs('')).toBeUndefined();
    expect(toEpochMs('   ')).toBeUndefined();
    expect(toEpochMs(' 1797516962 ')).toBe(1_797_516_962_000);
  });
});

describe('boundary: tokens, cosseno e fronteira', () => {
  it('stopwords de 3+ letras nunca viram token; palavras comuns sim', () => {
    const stop = 'uns umas dos das nos nas com sem aos the for with without and but are this that isso esse essa este esta voce you tambem also pode can please por favor';
    expect(tokenize(stop)).toEqual([]);
    expect(tokenize('configuração, do   servidor!! (nginx)')).toEqual(['configuracao', 'servidor', 'nginx']);
  });

  it('pontuação repetida não gera tokens vazios', () => {
    expect(tokenize('foo,,,   bar---baz')).toEqual(['foo', 'bar', 'baz']);
  });

  it('cosseno com frequência sublinear: valores exatos', () => {
    expect(cosineSimilarity('alpha beta', 'alpha beta')).toBeCloseTo(1, 12);
    expect(cosineSimilarity('alpha beta', 'alpha gamma')).toBeCloseTo(0.5, 12);
    // alpha repetido 3×: peso 1 + ln 3; norma sqrt((1+ln3)^2 + 1); dot com "alpha beta" = (1+ln3) + 0
    const w = 1 + Math.log(3);
    expect(cosineSimilarity('alpha alpha alpha beta', 'alpha')).toBeCloseTo(w / Math.sqrt(w * w + 1), 12);
    expect(cosineSimilarity('alpha alpha alpha', 'alpha')).toBeCloseTo(1, 12);
  });

  it('texto sem palavras úteis em qualquer um dos lados dá 0, nunca NaN', () => {
    expect(cosineSimilarity('alpha beta', '')).toBe(0);
    expect(cosineSimilarity('', 'alpha beta')).toBe(0);
    expect(cosineSimilarity('de a o', 'alpha')).toBe(0);
    expect(cosineSimilarity('alpha', 'de a o')).toBe(0);
  });

  it('extractFiles: sem arquivos devolve conjunto vazio; só olha os primeiros 20 mil caracteres', () => {
    expect(extractFiles('nada por aqui').size).toBe(0);
    expect([...extractFiles('veja A.TS e src/B.json')].sort()).toEqual(['a.ts', 'src/b.json']);
    expect(extractFiles(`${'x'.repeat(20_000)} tarde.ts`).size).toBe(0);
  });

  it.each(['ts', 'tsx', 'js', 'jsx', 'mjs', 'py', 'go', 'rs', 'java', 'kt', 'c', 'cpp', 'h', 'cs', 'rb', 'php', 'sh', 'json', 'yaml', 'yml', 'toml', 'md', 'sql', 'css', 'html'])('reconhece a extensão .%s', (ext) => {
    expect([...extractFiles(`abra src/arquivo.${ext} agora`)]).toEqual([`src/arquivo.${ext}`]);
    expect([...extractFiles(`abra SRC/ARQUIVO.${ext.toUpperCase()}`)]).toEqual([`src/arquivo.${ext}`]);
  });

  const base = { isFirstMessage: false, isSubagent: false, previousFiles: new Set<string>(), previousText: 'ajuste o parser de configuração do servidor nginx' };

  it('motivos fixos de cada regra', () => {
    expect(decideBoundary({ ...base, text: 'x', forceNew: true })).toEqual({ isNewTask: true, reason: 'pedido manual (/router new)' });
    expect(decideBoundary({ ...base, text: 'x', isFirstMessage: true })).toEqual({ isNewTask: true, reason: 'primeira mensagem da sessão' });
    expect(decideBoundary({ ...base, text: 'x', isSubagent: true })).toEqual({ isNewTask: true, reason: 'subagente' });
    expect(decideBoundary({ ...base, text: 'sim' })).toEqual({ isNewTask: false, reason: 'continuação curta' });
  });

  it('o limite de 5 palavras úteis: com 4 é continuação curta, com 5 já julga a mudança', () => {
    const four = 'alpha bravo charlie delta';
    const five = 'alpha bravo charlie delta echo';
    expect(tokenize(four)).toHaveLength(4);
    expect(tokenize(five)).toHaveLength(5);
    expect(decideBoundary({ ...base, text: four }).reason).toBe('continuação curta');
    expect(decideBoundary({ ...base, text: five }).reason).toMatch(/^similaridade baixa \(0\.00\)$/);
  });

  it('marcador de mudança de assunto exige as 5 palavras úteis e vale só no início', () => {
    const marker = TOPIC_SHIFT_MARKERS[0] ?? 'agora';
    // o próprio marcador conta como palavra útil: 1 + 4 = 5 (limite exato) e 1 + 3 = 4 (curto demais)
    expect(tokenize(`${marker} alpha bravo charlie delta`)).toHaveLength(5);
    expect(decideBoundary({ ...base, text: `${marker} alpha bravo charlie delta` }).reason).toBe('marcador de mudança de assunto no início');
    expect(decideBoundary({ ...base, text: `${marker} alpha bravo charlie` }).reason).toBe('continuação curta');
    expect(decideBoundary({ ...base, text: `alpha bravo charlie delta echo ${marker}` }).reason).toMatch(/^similaridade baixa/);
  });

  it('o motivo da continuação por similaridade traz o valor com 2 casas', () => {
    const d = decideBoundary({ ...base, text: 'ajuste o parser de configuração do servidor nginx hoje' });
    expect(d.isNewTask).toBe(false);
    expect(d.reason).toMatch(/^similaridade 0\.\d\d$/);
  });
});

describe('escalation', () => {
  it('apóstrofos (retos e curvos) viram espaço nas reclamações em inglês', () => {
    for (const t of ["it doesn't work", "that's wrong", 'that’s wrong', "it didn't work", 'it doesn’t work']) expect(isComplaint(t), t).toBe(true);
  });

  it('repetição: cosseno exatamente 0,8 já conta; logo abaixo não', () => {
    const a = words(25);
    const exact = `${words(20)} ${Array.from({ length: 5 }, (_, i) => `outrozz${String.fromCharCode(97 + i)}`).join(' ')}`;
    expect(cosineSimilarity(a, exact)).toBe(0.8);
    expect(isRepeat(a, exact)).toBe(true);
    const lower = `${words(19)} ${Array.from({ length: 6 }, (_, i) => `outrozz${String.fromCharCode(97 + i)}`).join(' ')}`;
    expect(isRepeat(a, lower)).toBe(false);
  });
});

describe('heurística: confiança, pesos e empates', () => {
  it('6 arquivos: empate 3×4 resolvido para a faixa 4, com confiança 0,17', () => {
    const files = Array.from({ length: 6 }, (_, i) => `src/m${String(i)}.ts`).join(' ');
    expect(classifyHeuristic({ text: files })).toMatchObject({ tier: 4, confidence: 0.17, reasons: ['6 arquivos citados'] });
  });

  it('3 arquivos somam 1,5 à faixa 3 (confiança 0,75)', () => {
    expect(classifyHeuristic({ text: 'a.ts b.ts c.ts' })).toMatchObject({ tier: 3, confidence: 0.75, reasons: ['3 arquivos citados'] });
  });

  it('3 blocos de código somam 1 à faixa 3 (confiança 0,67)', () => {
    expect(classifyHeuristic({ text: '```a``` ```b``` ```c```' })).toMatchObject({ tier: 3, confidence: 0.67, reasons: ['3 blocos de código'] });
  });

  it('contexto grande soma 0,5 à faixa 3 (confiança 0,58)', () => {
    expect(classifyHeuristic({ text: 'x', sessionContextTokens: 200_000 })).toMatchObject({ tier: 3, confidence: 0.58, reasons: ['contexto da sessão grande'] });
  });

  it('plan soma 2 à faixa 3 (confiança 0,83)', () => {
    expect(classifyHeuristic({ text: 'x', agent: 'plan' })).toMatchObject({ tier: 3, category: 'planejamento', confidence: 0.83 });
  });

  it('só os primeiros 20 mil caracteres contam para arquivos e blocos de código', () => {
    const pad = 'x'.repeat(20_001);
    expect(classifyHeuristic({ text: `${pad} a.ts b.ts c.ts` }).reasons).toEqual(['sem indícios claros']);
    expect(classifyHeuristic({ text: `${pad} \`\`\`a\`\`\` \`\`\`b\`\`\` \`\`\`c\`\`\`` }).reasons).toEqual(['sem indícios claros']);
  });

  it('normalize corta em 20 mil caracteres e termina com um espaço', () => {
    expect(normalize('a'.repeat(30_000))).toHaveLength(20_001);
    expect(normalize('  Olá   MUNDO ')).toBe('ola mundo ');
  });

  it('o mesmo arquivo em caixas diferentes conta uma vez só', () => {
    expect(classifyHeuristic({ text: 'A.ts a.TS B.ts' }).reasons).toEqual(['sem indícios claros']);
  });

  it('radical só vale no início de palavra (e no início do texto)', () => {
    expect(classifyHeuristic({ text: 'renomeie foo' }).reasons).toEqual(['palavras da faixa 1: 1']);
    expect(classifyHeuristic({ text: 'prerename foo' }).reasons).toEqual(['sem indícios claros']);
    expect(classifyHeuristic({ text: 'a-rename foo' }).reasons).toEqual(['palavras da faixa 1: 1']); // hífen separa palavras
  });

  it('frase com espaço vale 1,5', () => {
    expect(classifyHeuristic({ text: 'veja a mensagem de commit' }).reasons).toEqual(['palavras da faixa 1: 1.5']);
  });

  it('a margem sobre a segunda faixa reduz a confiança', () => {
    // faixa 2: "implement" (1) + "add " (1,5, frase) = 2,5; faixa 1: "rename" (1). Margem 0,6, força 0,83.
    const r = classifyHeuristic({ text: 'implement add rename' });
    expect(r.tier).toBe(2);
    expect(r.confidence).toBe(0.72);
  });

  it('categoria padrão: faixa 1 sem categoria é mecânica; as demais, geração', () => {
    expect(classifyHeuristic({ text: 'ordenar' })).toMatchObject({ tier: 1, category: 'mecanica' }); // faixa 1 sem radical de categoria
    expect(classifyHeuristic({ text: 'formata' }).category).toBe('mecanica');
    expect(classifyHeuristic({ text: 'sem relação nenhuma' }).category).toBe('geracao');
    expect(classifyHeuristic({ text: 'make it better' }).category).toBe('geracao');
  });

  it('empate de categorias: vence a que vem primeiro em CATEGORIES', () => {
    // "bug" (índice 2) e "refator" (índice 3) com 1 acerto cada
    expect(CATEGORIES.indexOf('bug')).toBeLessThan(CATEGORIES.indexOf('refatoracao'));
    expect(classifyHeuristic({ text: 'refator bug' }).category).toBe('bug');
    expect(classifyHeuristic({ text: 'bug refator reorganiz' }).category).toBe('refatoracao');
  });

  it('o motivo de palavras traz a faixa e a contagem', () => {
    expect(classifyHeuristic({ text: 'refator debug' }).reasons).toEqual(['palavras da faixa 3: 2']);
  });
});

describe('keywords: todo radical está ativo e nenhum é vazio', () => {
  const tiers = ([1, 2, 3, 4] as const).flatMap((t) => TIER_KEYWORDS[t].map((s) => [t, s] as const));
  const cats = CATEGORIES.flatMap((c) => CATEGORY_KEYWORDS[c].map((s) => [c, s] as const));

  it.each(tiers)('faixa %i: radical "%s" é detectado', (tier, stem) => {
    expect(stem.trim()).not.toBe('');
    expect(stem).toBe(stem.toLowerCase());
    expect(classifyHeuristic({ text: stem }).reasons.join(' ')).toContain(`palavras da faixa ${String(tier)}:`);
  });

  it.each(cats)('categoria %s: radical "%s" não é vazio e pontua alguma categoria que o contém', (_cat, stem) => {
    expect(stem.trim()).not.toBe('');
    // sozinho, o radical só pode eleger categorias cujo vocabulário o inclua (nunca o padrão "geração")
    const owners = CATEGORIES.filter((c) => CATEGORY_KEYWORDS[c].some((s) => stem.startsWith(s) || s.startsWith(stem)));
    expect(owners).toContain(classifyHeuristic({ text: stem }).category);
  });

  it('cada categoria tem pelo menos um radical que a elege sozinha', () => {
    for (const c of CATEGORIES) {
      const winners = CATEGORY_KEYWORDS[c].map((s) => classifyHeuristic({ text: s }).category);
      expect(winners, c).toContain(c);
    }
  });

  it('marcadores de mudança de assunto não são vazios', () => {
    for (const m of TOPIC_SHIFT_MARKERS) expect(m.trim()).not.toBe('');
  });

  it('sem nenhum radical conhecido não há indício algum', () => {
    expect(classifyHeuristic({ text: 'zzzz qqqq' }).reasons).toEqual(['sem indícios claros']);
  });
});

describe('policy: limites exatos e textos', () => {
  const req = { taskId: 't', modelId: 'm', estimateUsd: 1, spentTodayUsd: 0, canAsk: true, nowMs: 100 };

  it('padrão: never com teto zero', () => {
    expect(DEFAULT_POLICY).toEqual({ mode: 'never', dailyCapUsd: 0 });
  });

  it('teto zero bloqueia em auto/confirm mesmo com estimativa zero', () => {
    for (const mode of ['auto', 'confirm'] as const) {
      expect(decideOnDemand({ mode, dailyCapUsd: 0 }, { ...req, estimateUsd: 0 })).toEqual({ action: 'deny', reason: 'teto diário zero' });
    }
  });

  it('estimativa zero é válida (grátis); negativa não', () => {
    expect(decideOnDemand({ mode: 'auto', dailyCapUsd: 5 }, { ...req, estimateUsd: 0 }).action).toBe('allow');
    expect(decideOnDemand({ mode: 'auto', dailyCapUsd: 5 }, { ...req, estimateUsd: -0.01 })).toEqual({ action: 'deny', reason: 'estimativa de custo inválida' });
  });

  it('textos de cada veredito', () => {
    expect(decideOnDemand({ mode: 'never', dailyCapUsd: 5 }, req).reason).toBe('on-demand desligado (never)');
    expect(decideOnDemand({ mode: 'auto', dailyCapUsd: 5 }, { ...req, spentTodayUsd: undefined }).reason).toBe('gasto de hoje desconhecido (falha segura)');
    expect(decideOnDemand({ mode: 'auto', dailyCapUsd: 5 }, { ...req, spentTodayUsd: 4.5 }).reason).toBe('acima do teto diário');
    expect(decideOnDemand({ mode: 'auto', dailyCapUsd: 5 }, req)).toEqual({ action: 'allow', reason: 'dentro do teto diário' });
    expect(decideOnDemand({ mode: 'confirm', dailyCapUsd: 5 }, req)).toEqual({ action: 'ask', reason: 'pede confirmação do usuário' });
    expect(decideOnDemand({ mode: 'confirm', dailyCapUsd: 5 }, { ...req, canAsk: false })).toEqual({ action: 'deny', reason: 'sem como pedir confirmação (age como never)' });
    const approval = { taskId: 't', modelId: 'm', capUsd: 1, expiresAtMs: 101 };
    expect(decideOnDemand({ mode: 'confirm', dailyCapUsd: 5 }, { ...req, approval })).toEqual({ action: 'allow', reason: 'aprovado pelo usuário' });
  });

  it('a aprovação cobre exatamente o valor aprovado (estimativa = teto da aprovação)', () => {
    const approval = { taskId: 't', modelId: 'm', capUsd: 1, expiresAtMs: 1000 };
    expect(decideOnDemand({ mode: 'confirm', dailyCapUsd: 5 }, { ...req, estimateUsd: 1, approval }).action).toBe('allow');
    expect(decideOnDemand({ mode: 'confirm', dailyCapUsd: 5 }, { ...req, estimateUsd: 1.0001, approval }).action).toBe('ask');
  });

  it('localDayKey completa com zeros à esquerda', () => {
    expect(localDayKey(new Date(2026, 0, 5, 12))).toBe('2026-01-05');
    expect(localDayKey(new Date(2026, 8, 9, 12))).toBe('2026-09-09');
  });
});

describe('pricing: mensagens e desempate', () => {
  const u = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };

  it.each(['input', 'output', 'cacheRead', 'cacheWrite'] as const)('contador %s inválido nomeia o campo', (field) => {
    expect(() => costUsd(SONNET, { ...u, [field]: -1 }, utc('2026-12-19T12:00:00Z'))).toThrow(new RegExp(`^${field} deve ser`));
  });

  it('mensagens de erro: contexto, usd, fator e faixa base', () => {
    expect(() => selectPriceBand([band(0)], -1)).toThrow(/^contextTokens deve ser um número finito e não negativo \(recebido: -1\)$/);
    expect(() => creditsFor(-1, 1)).toThrow(/^usd deve ser/);
    expect(() => creditsFor(1, 0)).toThrow(/^creditFactor deve ser finito e positivo \(recebido: 0\)$/);
    expect(() => selectPriceBand([band(10)], 5)).toThrow('o modelo não tem faixa de preço base');
  });

  it('faixas duplicadas no mesmo limite: vale a primeira listada (determinístico)', () => {
    expect(selectPriceBand([band(100, { inputPerM: 1 }), band(100, { inputPerM: 2 }), band(0)], 500).inputPerM).toBe(1);
  });
});

describe('quality: pesos e histórico', () => {
  it('métricas com peso negativo ou zero são ignoradas', () => {
    expect(combineMetrics([{ value: 1, weight: -1, ageDays: 0 }, { value: 0.5, weight: 1, ageDays: 0 }])).toEqual({ score: 0.5, imputed: false });
    expect(combineMetrics([{ value: 1, weight: 0, ageDays: 0 }])).toBeUndefined();
  });

  it('a média é ponderada: peso 3 vale três vezes', () => {
    expect(combineMetrics([{ value: 1, weight: 3, ageDays: 0 }, { value: 0, weight: 1, ageDays: 0 }])?.score).toBeCloseTo(0.75, 12);
  });

  it('fitLinear ignora o excesso de ys quando ys é maior que xs', () => {
    const f = fitLinear([0, 1], [1, 3, 1000]);
    expect(f.a).toBeCloseTo(1, 12);
    expect(f.b).toBeCloseTo(2, 12);
  });

  it('minTrials 0 e zero tentativas não geram NaN', () => {
    const r = adjustByHistory(0.6, { successes: 0, trials: 0 }, { minTrials: 0, maxAdjustment: 0.2, baseline: 0.75 });
    expect(r).toBe(0.6);
  });
});

describe('selector: flags, razões e limites', () => {
  const base: SelectInput = {
    tier: 3,
    profile: 'equilibrio',
    candidates: [{ model: SONNET, quality: 0.55 }],
    usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
    at: utc('2026-12-19T12:00:00Z'),
    pressure: { multiplier: 1, excluded: false },
    allowOnDemand: false,
    excludeIds: new Set(),
    contextTokens: 1000,
  };

  it('qualidade exatamente no piso é aceita, com todas as flags falsas e razão fixa', () => {
    const s = selectModel(base);
    expect(s).toMatchObject({ modelId: 'claude-sonnet-5-5', floorUnreachable: false, windowExhausted: false, usedFallback: false, reason: 'menor custo com qualidade ≥ 0.55' });
    expect(selectModel({ ...base, candidates: [{ model: SONNET, quality: 0.5499 }] })).toMatchObject({ floorUnreachable: true, reason: 'ninguém atinge o piso 0.55; melhor qualidade disponível' });
  });

  it('janela esgotada e modelo seguro trazem as flags e as razões certas', () => {
    expect(selectModel({ ...base, pressure: { multiplier: 3, excluded: true } })).toMatchObject({ windowExhausted: true, floorUnreachable: false, usedFallback: false, reason: 'janela do plano esgotada; modelo mais barato' });
    expect(selectModel({ ...base, excludeIds: new Set(['claude-sonnet-5-5']), safeFallbackId: 'claude-sonnet-5-5' })).toMatchObject({ usedFallback: true, windowExhausted: false, floorUnreachable: false, reason: 'nenhum candidato elegível; modelo seguro' });
  });

  it('o modelo seguro traz a estimativa de custo real', () => {
    const s = selectModel({ ...base, excludeIds: new Set(['claude-sonnet-5-5']), safeFallbackId: 'claude-sonnet-5-5' });
    expect(s?.usd).toBeCloseTo((1000 * 2 + 100 * 10) / 1e6, 12);
    expect(s?.credits).toBeCloseTo((s?.usd ?? 0) * 10, 12);
  });

  it('contexto insuficiente exclui apenas pelo limite do modelo', () => {
    const small = { ...SONNET, id: 'pequeno', contextLimit: 999 };
    expect(selectModel({ ...base, candidates: [{ model: small, quality: 1 }] })).toBeUndefined();
    expect(selectModel({ ...base, candidates: [{ model: { ...small, contextLimit: 1000 }, quality: 1 }] })?.modelId).toBe('pequeno');
  });

  it('sem modelo atual a sobretaxa de troca não é aplicada nos créditos', () => {
    const none = selectModel({ ...base, switchPenalty: 0.5 });
    const withCurrent = selectModel({ ...base, switchPenalty: 0.5, currentModelId: 'claude-sonnet-5-5' });
    const other = selectModel({ ...base, switchPenalty: 0.5, currentModelId: 'outro' });
    expect(none?.credits).toBeCloseTo(withCurrent?.credits ?? -1, 12);
    expect(other?.credits).toBeCloseTo((withCurrent?.credits ?? 0) * 1.5, 12);
  });

  it('modelo sem variantes não devolve a chave "variant"', () => {
    const s = selectModel({ ...base, candidates: [{ model: { ...SONNET, variants: [] }, quality: 1 }] });
    expect(s).not.toHaveProperty('variant');
    expect(pickVariant([], 3, 'equilibrio')).toBeUndefined();
  });

  it('o piso de qualidade DeepSeek-vs-Sonnet em empate de créditos escolhe a maior qualidade', () => {
    const twin = { ...DEEPSEEK, id: 'a-gemeo' };
    const s = selectModel({ ...base, tier: 1, candidates: [{ model: DEEPSEEK, quality: 0.2 }, { model: twin, quality: 0.9 }], at: utc('2026-12-19T12:00:00Z') });
    expect(s?.modelId).toBe('a-gemeo');
  });
});

describe('windows: reset não finito é "desconhecido", não "passado"', () => {
  const NOW = Date.parse('2026-12-17T12:00:00Z');

  it('-Infinity não renova a janela esgotada', () => {
    expect(windowPressure({ used: 100, cap: 100, resetAtMs: Number.NEGATIVE_INFINITY }, 5 * 3600_000, NOW).excluded).toBe(true);
  });

  it('reset infinito com duração válida cai na referência do uso', () => {
    expect(windowPressure({ used: 50, cap: 100, resetAtMs: Number.POSITIVE_INFINITY }, 5 * 3600_000, NOW)).toEqual({ multiplier: 1, excluded: false });
  });
});
