import { describe, expect, it } from 'vitest';
import { licencaPermitida, verificarLock } from '../../scripts/check-licenses.ts';

describe('licencaPermitida', () => {
  it.each(['MIT', 'Apache-2.0', 'ISC', 'MPL-2.0', '(AFL-2.1 OR BSD-3-Clause)', '(MIT AND CC-BY-4.0)', '(GPL-2.0-only OR MIT)'])(
    'aceita %s',
    (l) => {
      expect(licencaPermitida(l)).toBe(true);
    },
  );

  it.each(['GPL-2.0-only', 'SSPL-1.0', 'BUSL-1.1', 'UNLICENSED', '(GPL-2.0-only AND MIT)', '', '   ', '(ausente)'])(
    'recusa %s',
    (l) => {
      expect(licencaPermitida(l)).toBe(false);
    },
  );
});

describe('verificarLock', () => {
  it('ignora o próprio projeto e aponta licença fora da lista ou ausente', () => {
    const lock = {
      packages: {
        '': { license: 'AGPL-3.0-only' },
        'node_modules/bom': { license: 'MIT' },
        'node_modules/a/node_modules/ruim': { license: 'SSPL-1.0' },
        'node_modules/sem': {},
        'node_modules/numero': { license: 42 },
      },
    };
    expect(verificarLock(lock)).toEqual([
      { pacote: 'ruim', licenca: 'SSPL-1.0' },
      { pacote: 'sem', licenca: '(ausente)' },
      { pacote: 'numero', licenca: '(ausente)' },
    ]);
  });

  it('aceita lock sem `packages`', () => {
    expect(verificarLock({})).toEqual([]);
  });
});
