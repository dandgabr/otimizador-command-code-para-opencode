import { describe, expect, it } from 'vitest';
import { localDayKey } from '../../src/core/policy.ts';
import { costUsd, isPeak } from '../../src/core/pricing.ts';
import { FIVE_HOUR_MS, windowPressure } from '../../src/core/windows.ts';
import { make, route } from './engine-harness.ts';
import { DEEPSEEK, DEEPSEEK_PEAK } from './helpers.ts';

/** Fusos da matriz (rodar o conjunto inteiro com `npm run test:tz` cobre também o processo inicial). */
const ZONES = ['UTC', 'America/Sao_Paulo', 'America/New_York', 'Europe/Lisbon', 'Asia/Kolkata', 'Pacific/Auckland'] as const;

async function inZone<T>(tz: string, fn: () => Promise<T> | T): Promise<T> {
  const previous = process.env['TZ'];
  process.env['TZ'] = tz;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env['TZ'];
    else process.env['TZ'] = previous;
  }
}

/**
 * Em worker threads (ex.: Stryker) `process.env.TZ` é só uma cópia e não muda o relógio do processo.
 * Nesse caso a troca em execução é pulada e a matriz fica a cargo de `npm run test:tz` (um processo por fuso).
 */
const canSwitchZone = ((): boolean => {
  const previous = process.env['TZ'];
  process.env['TZ'] = 'Asia/Kolkata';
  const effective = new Date('2026-12-17T12:00:00Z').getTimezoneOffset() === -330;
  if (previous === undefined) delete process.env['TZ'];
  else process.env['TZ'] = previous;
  return effective;
})();
const zoned = it.skipIf(!canSwitchZone);

/** Janela de 4 semanas que atravessa as trocas de horário de NY (14/03), Lisboa (28/03) e Auckland (04/04) de 2027. */
const GRID_START = Date.parse('2027-03-10T00:00:00Z');
const GRID_HOURS = 28 * 24;

function fingerprint(): string {
  const out: (number | boolean)[] = [];
  for (let h = 0; h < GRID_HOURS; h++) {
    for (const offset of [0, 1, 59 * 60_000 + 59_999]) {
      const t = new Date(GRID_START + h * 3_600_000 + offset);
      out.push(isPeak(t, DEEPSEEK_PEAK));
      out.push(costUsd(DEEPSEEK, { input: 10_000, output: 1000, cacheRead: 5000, cacheWrite: 0 }, t));
      out.push(windowPressure({ used: 5, cap: 14, resetAtMs: t.getTime() + FIVE_HOUR_MS / 2 }, FIVE_HOUR_MS, t.getTime()).multiplier);
    }
  }
  return JSON.stringify(out);
}

describe('matriz de fusos: o resultado de pico, preço e janelas não depende do TZ', () => {
  it('o TZ do processo (se definido por `npm run test:tz`) é mesmo o efetivo', () => {
    const tz = process.env['TZ'];
    if (tz !== undefined && tz !== '') expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz === 'UTC' ? 'UTC' : tz);
  });

  zoned('trocar o TZ em execução muda o relógio local (pré-condição do teste)', async () => {
    const offsets = await Promise.all(ZONES.map((z) => inZone(z, () => new Date('2026-12-17T12:00:00Z').getTimezoneOffset())));
    expect(offsets).toEqual([0, 180, 300, 0, -330, -780]);
  });

  zoned('impressão digital de 4 semanas (com trocas de horário de verão) é idêntica em todos os fusos', async () => {
    const reference = await inZone('UTC', fingerprint);
    for (const zone of ZONES) {
      expect(await inZone(zone, fingerprint), zone).toBe(reference);
    }
  });

  zoned('a escolha de modelo no pico (segunda 02:00 UTC) e fora dele (sábado) é igual em todos os fusos', async () => {
    const decide = async (iso: string): Promise<string | undefined> => {
      const h = make({}, { pool: ['deepseek/deepseek-v4.1-flash', 'claude-haiku-5-5'] });
      h.setNow(iso);
      h.engine.onPrompt({ sessionID: 's', text: 'renomeie foo para bar', isSubagent: false });
      return (await h.engine.resolve(route('s')))?.id;
    };
    for (const iso of ['2026-12-14T00:59:59Z', '2026-12-14T01:00:00Z', '2026-12-14T03:59:59Z', '2026-12-14T04:00:00Z', '2026-12-19T02:00:00Z']) {
      const reference = await inZone('UTC', () => decide(iso));
      for (const zone of ZONES) expect(await inZone(zone, () => decide(iso)), `${iso} @ ${zone}`).toBe(reference);
    }
  });

  zoned('exceção proposital: o teto diário vira à meia-noite LOCAL (localDayKey segue o fuso)', async () => {
    const at = new Date('2026-12-18T02:30:00Z');
    const keys = await Promise.all(ZONES.map((z) => inZone(z, () => localDayKey(at))));
    expect(keys).toEqual(['2026-12-18', '2026-12-17', '2026-12-17', '2026-12-18', '2026-12-18', '2026-12-18']);
  });

  zoned('localDayKey acompanha os componentes locais da data em qualquer fuso', async () => {
    for (const zone of ZONES) {
      const key = await inZone(zone, () => localDayKey(new Date(2026, 11, 17, 23, 59, 59)));
      expect(key, zone).toBe('2026-12-17');
      expect(await inZone(zone, () => localDayKey(new Date(2026, 11, 18, 0, 0, 0))), zone).toBe('2026-12-18');
    }
  });
});
