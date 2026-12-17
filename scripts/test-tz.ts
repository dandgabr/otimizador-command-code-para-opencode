/**
 * Roda a suíte inteira uma vez por fuso horário (variável `TZ` do processo) e falha se qualquer
 * rodada falhar: o roteador calcula pico e janelas sempre em UTC, então o resultado não pode mudar.
 */
import { spawnSync } from 'node:child_process';

const ZONES = ['UTC', 'America/Sao_Paulo', 'America/New_York', 'Europe/Lisbon'] as const;
const extra = process.argv.slice(2);

let failed = false;
for (const tz of ZONES) {
  process.stdout.write(`\n== TZ=${tz}\n`);
  const run = spawnSync('npx', ['vitest', 'run', ...extra], { stdio: 'inherit', env: { ...process.env, TZ: tz } });
  if (run.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
