import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createQualityLookup } from './benchmarks/manual.ts';
import { creditFactorFor } from './commandcode/allowance.ts';
import { fetchAccount, COMMANDCODE_HOSTS } from './commandcode/billing.ts';
import { loadConfig } from './config.ts';
import { createHistoryStore } from './history.ts';
import { requestText } from './http.ts';
import { readSpentToday } from './ledger.ts';

/** Item verificado pelo diagnóstico (`ccr doctor`). */
export interface DoctorCheck {
  /** Nome curto da checagem. */
  readonly name: string;
  /** Resultado resumido. */
  readonly status: 'ok' | 'warn' | 'fail';
  /** Explicação legível (sem segredos). */
  readonly detail: string;
}

/** Opções de {@link runDoctor}. */
export interface DoctorOptions {
  /** Versão do Node (ex.: `process.versions.node`). */
  readonly nodeVersion: string;
  /** Caminho do arquivo de configuração JSONC. */
  readonly configPath: string;
  /** Diretório de configuração do OpenCode. */
  readonly openCodeConfigDir: string;
  /** Diretório de estado do roteador. */
  readonly stateDir: string;
  /** Caminho para `data/quality-manual.json`. */
  readonly qualityPath: string;
  /** Se `true`, consulta catálogo público (e billing se `apiKey` estiver definida). */
  readonly online?: boolean;
  /** Chave da Command Code (nunca exibida). */
  readonly apiKey?: string;
  /** `fetch` injetável para testes. */
  readonly fetchImpl?: typeof fetch;
  /** Relógio. */
  readonly now?: Date;
}

/** Resumo consolidado de uso local (`ccr stats`). */
export interface StatsSummary {
  /** Total de decisões lidas em `decisions.jsonl`. */
  readonly decisions: number;
  /** Contagem por modelo escolhido. */
  readonly models: Readonly<Record<string, number>>;
  /** Contagem por faixa (1–4). */
  readonly tiers: Readonly<Record<string, number>>;
  /** Gasto on-demand acumulado hoje, ou `undefined` se ilegível. */
  readonly todaySpentUsd: number | undefined;
  /** Total de tarefas registradas no histórico de qualidade. */
  readonly historyTrials: number;
  /** Total de sucessos no histórico de qualidade. */
  readonly historySuccesses: number;
}

const readRegular = (path: string): string | undefined => {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) return undefined;
      return readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
};

/**
 * Executa o diagnóstico local (e opcionalmente online) da instalação do roteador.
 */
export async function runDoctor(opts: DoctorOptions): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const now = opts.now ?? new Date();

  const major = Number(opts.nodeVersion.split('.')[0]);
  checks.push(major >= 26
    ? { name: 'node', status: 'ok', detail: `Node ${opts.nodeVersion}` }
    : { name: 'node', status: 'fail', detail: `Node ${opts.nodeVersion} (exige >= 26)` });

  const cfgText = readRegular(opts.configPath);
  const loaded = loadConfig(cfgText);
  checks.push(loaded.warnings.length === 0
    ? { name: 'config', status: 'ok', detail: cfgText === undefined ? 'padrões (sem arquivo)' : 'válida' }
    : { name: 'config', status: 'warn', detail: loaded.warnings.join('; ') });

  try {
    const st = lstatSync(opts.stateDir);
    const sameOwner = typeof process.getuid !== 'function' || st.uid === process.getuid();
    checks.push(!st.isSymbolicLink() && st.isDirectory() && sameOwner && (st.mode & 0o077) === 0
      ? { name: 'state', status: 'ok', detail: 'diretório seguro (0700)' }
      : { name: 'state', status: 'fail', detail: 'permissão insegura, dono incorreto ou symlink no diretório de estado' });
  } catch (e) {
    checks.push((e as NodeJS.ErrnoException).code === 'ENOENT'
      ? { name: 'state', status: 'warn', detail: 'diretório ainda não criado' }
      : { name: 'state', status: 'fail', detail: 'não foi possível inspecionar o diretório de estado' });
  }

  const qualityText = readRegular(opts.qualityPath);
  try {
    const parsedQuality: unknown = JSON.parse(qualityText ?? '');
    const lookup = createQualityLookup(parsedQuality);
    const sourceText = typeof parsedQuality === 'object' && parsedQuality !== null && 'source' in parsedQuality && typeof parsedQuality.source === 'string' ? parsedQuality.source : '';
    const hasArena = /arena/i.test(sourceText);
    const missingAllowance = loaded.config.pool.filter((id) => !creditFactorFor(id).known);
    checks.push({ name: 'quality', status: 'ok', detail: `asOf ${lookup.asOf}${hasArena ? ' (inclui Chatbot Arena, CC BY 4.0)' : ''}` });
    checks.push(missingAllowance.length === 0
      ? { name: 'allowances', status: 'ok', detail: 'todos os modelos do pool têm fator de cota' }
      : { name: 'allowances', status: 'warn', detail: `sem fator confirmado: ${missingAllowance.join(', ')}` });
  } catch {
    checks.push({ name: 'quality', status: 'fail', detail: 'data/quality-manual.json ausente ou inválido' });
  }

  const loader = join(opts.openCodeConfigDir, 'plugins', 'ccr.ts');
  let loaderOk = false;
  try {
    const lst = lstatSync(loader);
    loaderOk = !lst.isSymbolicLink() && lst.isFile();
  } catch {
    loaderOk = false;
  }
  checks.push(loaderOk
    ? { name: 'loader', status: 'ok', detail: loader }
    : { name: 'loader', status: 'warn', detail: 'plugins/ccr.ts não encontrado (use ccr install)' });

  if (opts.online === true) {
    try {
      const cat = await requestText('https://api.commandcode.ai/provider/v1/models?view=client', {
        allowedHosts: COMMANDCODE_HOSTS,
        ...(opts.fetchImpl === undefined ? {} : { fetchImpl: opts.fetchImpl }),
      });
      checks.push(cat.ok
        ? { name: 'catalog', status: 'ok', detail: `HTTP ${String(cat.status)}` }
        : { name: 'catalog', status: 'fail', detail: `HTTP ${String(cat.status)}` });
    } catch {
      checks.push({ name: 'catalog', status: 'fail', detail: 'falha ao consultar catálogo' });
    }
    if (opts.apiKey !== undefined && opts.apiKey !== '') {
      try {
        const acc = await fetchAccount(opts.apiKey, now.getTime(), opts.fetchImpl);
        checks.push({ name: 'billing', status: 'ok', detail: `plano ${acc.planId ?? 'desconhecido'}` });
      } catch {
        checks.push({ name: 'billing', status: 'fail', detail: 'falha ao consultar billing' });
      }
    }
  }

  return checks;
}

/**
 * Resume decisões, gasto diário e histórico local sem expor prompts ou identificadores de sessão.
 */
export function summarizeStats(dir: string, now = new Date()): StatsSummary {
  const models = Object.create(null) as Record<string, number>;
  const tiers = Object.create(null) as Record<string, number>;
  let decisions = 0;

  const log = readRegular(join(dir, 'decisions.jsonl'));
  if (log !== undefined) {
    for (const line of log.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        const raw: unknown = JSON.parse(trimmed);
        if (typeof raw !== 'object' || raw === null) continue;
        const obj = raw as { modelId?: unknown; tier?: unknown };
        decisions += 1;
        if (typeof obj.modelId === 'string') models[obj.modelId] = (models[obj.modelId] ?? 0) + 1;
        if (typeof obj.tier === 'number') {
          const k = String(obj.tier);
          tiers[k] = (tiers[k] ?? 0) + 1;
        }
      } catch {
        /* ignora linha corrompida */
      }
    }
  }

  const histRaw = readRegular(join(dir, 'quality-history.json'));
  let historyTrials = 0;
  let historySuccesses = 0;
  if (histRaw !== undefined) {
    const store = createHistoryStore(dir);
    try {
      const parsed = JSON.parse(histRaw) as Record<string, Record<string, unknown>>;
      for (const [m, cats] of Object.entries(parsed)) {
        for (const cat of Object.keys(cats)) {
          const entry = store.get(m, cat as Parameters<typeof store.get>[1]);
          if (entry !== undefined) {
            historyTrials += entry.trials;
            historySuccesses += entry.successes;
          }
        }
      }
    } catch {
      /* ignora histórico inválido */
    }
  }

  return {
    decisions,
    models,
    tiers,
    todaySpentUsd: readSpentToday(dir, now),
    historyTrials,
    historySuccesses,
  };
}
