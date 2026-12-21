#!/usr/bin/env node
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fetchArenaScores, fetchArtificialAnalysisScores, mergeBenchmarks } from '../adapters/benchmarks/refresh.ts';
import { mergeAllowances } from '../adapters/commandcode/allowance.ts';
import { COMMANDCODE_HOSTS, fetchAccount } from '../adapters/commandcode/billing.ts';
import { auditCatalogAllowances, probeBillingSemantics } from '../adapters/commandcode/calibrate.ts';
import { parseCatalog } from '../adapters/commandcode/catalog.ts';
import { loadConfig } from '../adapters/config.ts';
import { runDoctor, summarizeStats } from '../adapters/doctor.ts';
import { redact, requestText } from '../adapters/http.ts';
import { installPlugin, uninstallPlugin } from '../adapters/install.ts';
import { stateDir, writeFileAtomic } from '../adapters/store.ts';

/** Entrada/saída injetável da CLI `ccr` (facilita testes sem spawn de processo). */
export interface CliIo {
  /** Escreve uma linha na saída padrão. */
  out(line: string): void;
  /** Escreve uma linha na saída de erro. */
  err(line: string): void;
  /** Variáveis de ambiente injetáveis. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** `fetch` injetável para testes. */
  readonly fetchImpl?: typeof fetch;
  /** Raiz do repositório (opcional). */
  readonly repoRoot?: string;
}

const defaultIo: CliIo = {
  out: (line) => { process.stdout.write(`${line}\n`); },
  err: (line) => { process.stderr.write(`${line}\n`); },
};

const readRegularFile = (path: string): string => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`arquivo inválido: ${path}`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
};

const flagValue = (args: readonly string[], name: string): string | undefined => {
  const prefix = `${name}=`;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a.startsWith(prefix)) return a.slice(prefix.length) || undefined;
    if (a === name) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('-')) throw new Error(`opção ${name} exige um valor`);
      return next;
    }
  }
  return undefined;
};

const USAGE = [
  'uso: ccr <comando> [opções]',
  '  doctor [--online]                         verifica Node, config, estado, notas e rede',
  '  install [--copy] [--tui] [--dry-run]      instala loaders em ~/.config/opencode/plugins/',
  '  uninstall [--dry-run]                     remove arquivos gerenciados pelo roteador',
  '  refresh-benchmarks [--dry-run]            atualiza data/quality-manual.json (Arena + AA)',
  '  calibrate [--plan <plano>] [--before-credits <n> --model <id> --usd <n>]  audita cotas e sonda billing',
  '  stats                                     resume decisões, gasto do dia e histórico local',
  '  help                                      exibe esta ajuda',
].join('\n');

/**
 * Executa a CLI `ccr` e devolve o código de saída.
 *
 * @param argv - Argumentos após o nome do comando.
 * @param io - Fluxos de saída e dependências opcionais.
 * @returns Código de saída (`0` em sucesso, `1` em erro ou falha de diagnóstico).
 */
export async function runCli(argv: readonly string[], io: CliIo = defaultIo): Promise<number> {
  const env = io.env ?? process.env;
  const secrets = [env['CMD_API_KEY'], env['AA_API_KEY']].filter((s): s is string => typeof s === 'string' && s.length > 0);
  try {
    const [cmd = 'help', ...rest] = argv;
    const repoRoot = io.repoRoot ?? resolve(dirname(decodeURIComponent(new URL(import.meta.url).pathname)), '..', '..');
    const configHome = env['XDG_CONFIG_HOME'] !== undefined && env['XDG_CONFIG_HOME'] !== '' ? env['XDG_CONFIG_HOME'] : join(homedir(), '.config');
    const openCodeConfigDir = flagValue(rest, '--config-dir') ?? join(configHome, 'opencode');
    const configPath = join(openCodeConfigDir, 'commandcode-router.jsonc');
    const dir = env['XDG_STATE_HOME'] !== undefined && env['XDG_STATE_HOME'] !== '' ? join(env['XDG_STATE_HOME'], 'commandcode-router') : stateDir();
    const qualityPath = join(repoRoot, 'data', 'quality-manual.json');

    switch (cmd) {
      case 'doctor': {
        const checks = await runDoctor({
          nodeVersion: process.versions.node,
          configPath,
          openCodeConfigDir,
          stateDir: dir,
          qualityPath,
          online: rest.includes('--online'),
          ...(env['CMD_API_KEY'] === undefined ? {} : { apiKey: env['CMD_API_KEY'] }),
          ...(io.fetchImpl === undefined ? {} : { fetchImpl: io.fetchImpl }),
        });
        for (const c of checks) io.out(`[${c.status.toUpperCase()}] ${c.name}: ${c.detail}`);
        return checks.some((c) => c.status === 'fail') ? 1 : 0;
      }
      case 'install': {
        const res = installPlugin({
          repoRoot,
          configDir: openCodeConfigDir,
          copy: rest.includes('--copy'),
          includeTui: rest.includes('--tui'),
          dryRun: rest.includes('--dry-run'),
        });
        for (const a of res.actions) io.out(a);
        return 0;
      }
      case 'uninstall': {
        const res = uninstallPlugin({ configDir: openCodeConfigDir, dryRun: rest.includes('--dry-run') });
        if (res.actions.length === 0) io.out('nada gerenciado para remover.');
        else for (const a of res.actions) io.out(a);
        return 0;
      }
      case 'refresh-benchmarks': {
        const existing = JSON.parse(readRegularFile(qualityPath)) as unknown;
        const [arena, aa] = await Promise.all([
          fetchArenaScores({ ...(io.fetchImpl === undefined ? {} : { fetchImpl: io.fetchImpl }) }),
          fetchArtificialAnalysisScores({
            apiKey: env['AA_API_KEY'],
            ...(io.fetchImpl === undefined ? {} : { fetchImpl: io.fetchImpl }),
          }),
        ]);
        if (arena.length === 0 && aa.length === 0) {
          io.err('nenhuma fonte respondeu com dados válidos; quality-manual.json não foi alterado.');
          return 1;
        }
        const asOf = new Date().toISOString().slice(0, 10);
        const merged = mergeBenchmarks({ existing, arena, aa, asOf });
        if (!rest.includes('--dry-run')) {
          writeFileAtomic(qualityPath, `${JSON.stringify(merged, null, 2)}\n`);
        }
        io.out(`benchmarks processados: arena=${String(arena.length)}, aa=${String(aa.length)}, asOf=${asOf}${rest.includes('--dry-run') ? ' (simulação)' : ''}`);
        return 0;
      }
      case 'calibrate': {
        const cfgText = (() => {
          try {
            return readRegularFile(configPath);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
              io.err(`aviso: não foi possível ler ${configPath}; usando padrões.`);
            }
            return undefined;
          }
        })();
        const loaded = loadConfig(cfgText);
        for (const w of loaded.warnings) io.err(`aviso: ${w}`);
        const allowances = mergeAllowances(loaded.config.allowanceOverrides);
        let plan = flagValue(rest, '--plan');
        const beforeRaw = flagValue(rest, '--before-credits');
        const probeModel = flagValue(rest, '--model');
        const probeUsdRaw = flagValue(rest, '--usd');
        let monthlyCredits: number | undefined;
        const apiKey = env['CMD_API_KEY'];
        if (apiKey !== undefined && apiKey !== '') {
          try {
            const acc = await fetchAccount(apiKey, Date.now(), io.fetchImpl);
            plan ??= acc.planId;
            monthlyCredits = acc.monthlyCredits;
          } catch {
            io.err('aviso: não foi possível ler billing/credits; seguindo apenas com o catálogo.');
          }
        }
        const effectivePlan = plan ?? 'individual-goat';
        if (effectivePlan !== 'individual-goat') {
          io.err(`aviso: a tabela embutida de cotas é do plano individual-goat; revise fatores para ${effectivePlan}.`);
        }
        const cat = await requestText('https://api.commandcode.ai/provider/v1/models?view=client', {
          allowedHosts: COMMANDCODE_HOSTS,
          ...(io.fetchImpl === undefined ? {} : { fetchImpl: io.fetchImpl }),
        });
        if (!cat.ok) {
          io.err(`erro: catálogo respondeu HTTP ${String(cat.status)}`);
          return 1;
        }
        const parsed = parseCatalog(JSON.parse(cat.text) as unknown, { userPlan: effectivePlan, allowances });
        const inPlan = parsed.models.filter((m) => m.includedInPlan);
        const missing = auditCatalogAllowances(parsed.models, allowances);
        io.out(`plano: ${effectivePlan}`);
        if (monthlyCredits !== undefined) {
          if (beforeRaw !== undefined && probeModel !== undefined && probeUsdRaw !== undefined) {
            const probe = probeBillingSemantics(
              { monthlyCredits: Number(beforeRaw) },
              { monthlyCredits },
              probeModel,
              Number(probeUsdRaw),
            );
            io.out(`monthlyCredits: ${String(monthlyCredits)} (semântica: ${probe.monthlyCreditsSemantics}, delta: ${String(probe.deltaCredits)}${probe.impliedAllowanceUsd === undefined ? '' : `, cota implícita US$/100 créd.: ${probe.impliedAllowanceUsd.toFixed(2)}`})`);
          } else {
            io.out(`monthlyCredits: ${String(monthlyCredits)} (semântica: não confirmada em leitura única)`);
          }
        }
        io.out(`modelos no plano: ${String(inPlan.length)}`);
        if (missing.length === 0) io.out('todos os modelos do plano têm fator de cota conhecido.');
        else io.out(`sem fator confirmado (${String(missing.length)}): ${missing.join(', ')}`);
        return 0;
      }
      case 'stats': {
        const s = summarizeStats(dir);
        io.out(`decisões: ${String(s.decisions)}`);
        io.out(`gasto on-demand hoje (US$): ${s.todaySpentUsd === undefined ? 'desconhecido' : s.todaySpentUsd.toFixed(4)}`);
        io.out(`histórico: ${String(s.historySuccesses)}/${String(s.historyTrials)} sucessos`);
        for (const [m, count] of Object.entries(s.models)) io.out(`  modelo ${m}: ${String(count)}`);
        for (const [t, count] of Object.entries(s.tiers)) io.out(`  faixa ${t}: ${String(count)}`);
        return 0;
      }
      case 'help':
      case '--help':
      case '-h':
        io.out(USAGE);
        return 0;
      default:
        io.err(`comando desconhecido: ${cmd}\n${USAGE}`);
        return 1;
    }
  } catch (e) {
    io.err(`erro: ${redact(e instanceof Error ? e.message : 'desconhecido', secrets)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2));
}
