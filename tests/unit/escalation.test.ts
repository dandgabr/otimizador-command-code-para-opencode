import { describe, expect, it } from 'vitest';
import type { EscalationState } from '../../src/core/complexity/escalation.ts';
import { effectiveTier, isComplaint, isRepeat, MAX_BUMPS, registerFailure } from '../../src/core/complexity/escalation.ts';

describe('escalonamento', () => {
  it('cada falha sobe uma faixa, com teto de MAX_BUMPS', () => {
    let s: EscalationState = { baseTier: 1, bumps: 0 };
    expect(effectiveTier(s)).toBe(1);
    s = registerFailure(s);
    expect(effectiveTier(s)).toBe(2);
    s = registerFailure(s);
    expect(effectiveTier(s)).toBe(3);
    const stuck = registerFailure(s);
    expect(stuck).toBe(s);
    expect(effectiveTier(stuck)).toBe(1 + MAX_BUMPS);
  });

  it('nunca passa da faixa 4', () => {
    const s = registerFailure({ baseTier: 4, bumps: 0 });
    expect(effectiveTier(s)).toBe(4);
    expect(s.bumps).toBe(0);
  });

  it('começar na faixa 3 com 2 falhas fica na 4', () => {
    const s = registerFailure(registerFailure({ baseTier: 3, bumps: 0 }));
    expect(effectiveTier(s)).toBe(4);
  });
});

describe('sinais do usuário', () => {
  it.each(['isso não funcionou', 'Continua com erro!', "it didn't work", 'still broken', 'não funciona ainda'])(
    'reclamação: %s',
    (t) => expect(isComplaint(t)).toBe(true),
  );

  it.each(['obrigado', 'agora adicione testes', ''])('não é reclamação: %j', (t) => expect(isComplaint(t)).toBe(false));

  it('repetição do pedido anterior', () => {
    const p = 'corrija o erro de timeout na rota de pagamentos do servidor';
    expect(isRepeat(p, p)).toBe(true);
    expect(isRepeat('adicione logs estruturados no worker de emails', p)).toBe(false);
  });

  it('prompt curto idêntico não conta como repetição', () => {
    expect(isRepeat('ok sim', 'ok sim')).toBe(false);
  });
});
