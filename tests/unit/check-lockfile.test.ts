import { describe, expect, it } from 'vitest';
import { verificarLockfile } from '../../scripts/check-lockfile.ts';

const ok = { resolved: 'https://registry.npmjs.org/x/-/x-1.0.0.tgz', integrity: 'sha512-abc' };

describe('verificarLockfile', () => {
  it('aceita pacotes normais e o script de instalação autorizado', () => {
    const lock = {
      packages: {
        '': { name: 'x' },
        'node_modules/a': ok,
        'node_modules/fsevents': { ...ok, hasInstallScript: true },
        'node_modules/ligado': { link: true },
      },
    };
    expect(verificarLockfile(lock)).toEqual([]);
  });

  it('recusa script de instalação não autorizado, origem fora do registro e falta de integridade', () => {
    const lock = {
      packages: {
        'node_modules/novo': { ...ok, hasInstallScript: true },
        'node_modules/git': { resolved: 'git+ssh://git@github.com/x/y.git', integrity: 'sha512-abc' },
        'node_modules/sem-resolved': { integrity: 'sha512-abc' },
        'node_modules/sem-hash': { resolved: ok.resolved },
        'node_modules/hash-vazio': { resolved: ok.resolved, integrity: '' },
      },
    };
    const motivos = verificarLockfile(lock).map((p) => `${p.pacote}: ${p.motivo}`);
    expect(motivos).toEqual([
      'novo: tem script de instalação e não está autorizado',
      'git: não vem do registro oficial (git+ssh://git@github.com/x/y.git)',
      'sem-resolved: não vem do registro oficial (sem "resolved")',
      'sem-hash: sem hash de integridade',
      'hash-vazio: sem hash de integridade',
    ]);
  });

  it('aceita lock sem `packages`', () => {
    expect(verificarLockfile({})).toEqual([]);
  });
});
