import { describe, expect, it } from 'vitest';
import { blocksSecurityWork, SECURITY_RESTRICTED_PREFIXES } from '../../src/adapters/commandcode/restrictions.ts';
import { loadConfig } from '../../src/adapters/config.ts';

describe('blocksSecurityWork: modelos com controles sobre segurança da informação', () => {
  it.each([
    'claude-haiku-5-5',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
    'gpt-6.2-sol',
    'gpt-5.4-mini',
    'o3-mini',
    'openai/gpt-x',
    'gemini-3-pro',
    'google/gemini-x',
  ])('bloqueia %s', (id) => {
    expect(blocksSecurityWork(id)).toBe(true);
  });

  it.each([
    'deepseek/deepseek-v4.1-flash',
    'meta/muse-ember-1.1',
    'zai-org/GLM-5.3',
    'moonshotai/Kimi-K3.1-Pro',
    'roteamento',
  ])('libera %s', (id) => {
    expect(blocksSecurityWork(id)).toBe(false);
  });

  it('ignora caixa e espaços em volta do ID', () => {
    expect(blocksSecurityWork('  Claude-Haiku-5-5 ')).toBe(true);
  });

  it('a tabela tem prefixos em minúsculas e não vazios', () => {
    expect(SECURITY_RESTRICTED_PREFIXES.length).toBeGreaterThan(0);
    for (const p of SECURITY_RESTRICTED_PREFIXES) expect(p).toBe(p.toLowerCase());
  });
});

describe('configuração: securityMode', () => {
  it('é desligado por padrão e aceita true', () => {
    expect(loadConfig(undefined).config.securityMode).toBe(false);
    expect(loadConfig('{ "securityMode": true }').config.securityMode).toBe(true);
  });

  it('valor que não é booleano cai nos padrões com aviso', () => {
    const r = loadConfig('{ "securityMode": "sim" }');
    expect(r.config.securityMode).toBe(false);
    expect(r.warnings).toHaveLength(1);
  });
});
