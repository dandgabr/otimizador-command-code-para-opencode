import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from '@opencode/plugin';
import { createQualityLookup, type QualityLookup } from '../adapters/benchmarks/manual.ts';
import { CircuitBreaker } from '../adapters/breaker.ts';
import { fetchAccount, COMMANDCODE_HOSTS, type AccountState } from '../adapters/commandcode/billing.ts';
import { parseCatalog } from '../adapters/commandcode/catalog.ts';
import { classifyWithLlm, pickClassifierModel } from '../adapters/commandcode/classifier.ts';
import { DEFAULT_CONFIG, loadConfig, type LoadedConfig } from '../adapters/config.ts';
import { requestText } from '../adapters/http.ts';
import { appendLine, ensureSecureDir, loadOrCreateSecret, pseudonym, stateDir } from '../adapters/store.ts';
import type { ModelInfo } from '../core/types.ts';
import { Engine, PROVIDER_ID, ROUTING_MODEL_ID, type DecisionRecord } from './engine.ts';

const CONFIG_PATH = join(process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'opencode', 'commandcode-router.jsonc');
const CATALOG_URL = 'https://api.commandcode.ai/provider/v1/models?view=client';
const CATALOG_TTL_MS = 15 * 60 * 1000;
const BILLING_TTL_MS = 5 * 60 * 1000;
const PROFILES = ['economia', 'equilibrio', 'qualidade'] as const;

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

const loadQuality = (): QualityLookup => {
  const file = new URL('../../data/quality-manual.json', import.meta.url);
  return createQualityLookup(JSON.parse(readFileSync(file, 'utf8')) as unknown);
};

/**
 * Plugin do OpenCode que escolhe, por tarefa, o modelo Command Code mais econômico.
 *
 * Tudo que o plugin faz é opt-in pelo modelo virtual `commandcode/roteamento`; qualquer outro modelo
 * fixado pelo usuário é respeitado. Título, compactação e geração auxiliar sempre vão para o modelo
 * mais barato do plano. Falhas internas nunca interrompem o OpenCode.
 */
const plugin: Plugin.Plugin = {
  id: 'commandcode-router',
  async setup(ctx) {
    let loaded: LoadedConfig = loadConfig(readText(CONFIG_PATH));
    let quality: QualityLookup;
    try {
      quality = loadQuality();
    } catch {
      return; // sem tabela de qualidade o roteador não decide; o OpenCode segue normal
    }

    let models: readonly ModelInfo[] = [];
    let known: ReadonlySet<string> = new Set();
    let account: AccountState | undefined;
    let catalogAt = 0;
    let billingAt = 0;
    let apiKey: string | undefined;
    const breaker = new CircuitBreaker();

    let dir: string | undefined;
    let secret: Buffer | undefined;
    try {
      dir = stateDir();
      ensureSecureDir(dir);
      secret = loadOrCreateSecret(dir);
    } catch {
      dir = undefined; // sem log; o roteamento continua
    }

    const resolveKey = async (): Promise<string | undefined> => {
      if (apiKey !== undefined) return apiKey;
      try {
        const conn = await ctx.integration.connection.active(PROVIDER_ID);
        if (conn !== undefined) {
          const cred = (await ctx.integration.connection.resolve(conn)) as { type?: string; key?: unknown } | undefined;
          if (cred?.type === 'key' && typeof cred.key === 'string' && cred.key !== '') apiKey = cred.key;
        }
      } catch {
        /* cai na env */
      }
      const env = process.env['CMD_API_KEY'];
      if (apiKey === undefined && env !== undefined && env !== '') apiKey = env;
      return apiKey;
    };

    const refreshKnown = async (): Promise<void> => {
      try {
        const out = await ctx.model.list();
        const ids = new Set<string>();
        for (const m of out.data as readonly { providerID?: string; id?: string; modelID?: string }[]) {
          if (m.providerID !== PROVIDER_ID) continue;
          if (m.id !== undefined) ids.add(m.id);
          if (m.modelID !== undefined) ids.add(m.modelID);
        }
        known = ids;
      } catch {
        /* mantém o anterior */
      }
    };

    const refreshCatalog = async (): Promise<void> => {
      const nowMs = Date.now();
      if (nowMs - catalogAt < CATALOG_TTL_MS) return;
      catalogAt = nowMs;
      try {
        const res = await requestText(CATALOG_URL, { allowedHosts: COMMANDCODE_HOSTS, timeoutMs: 5000 });
        if (!res.ok) return;
        const parsed = parseCatalog(JSON.parse(res.text) as unknown, {
          userPlan: account?.planId,
          extraCredits: (account?.purchasedCredits ?? 0) + (account?.freeCredits ?? 0),
        });
        if (parsed.models.length > 0) models = parsed.models;
      } catch {
        /* mantém o catálogo anterior */
      }
    };

    const refreshBilling = async (): Promise<void> => {
      const nowMs = Date.now();
      if (nowMs - billingAt < BILLING_TTL_MS || !breaker.canTry(nowMs)) return;
      billingAt = nowMs;
      const key = await resolveKey();
      if (key === undefined) return;
      try {
        account = await fetchAccount(key, nowMs);
        breaker.success();
      } catch {
        breaker.failure(nowMs);
      }
    };

    const refreshAll = async (): Promise<void> => {
      await Promise.allSettled([refreshKnown(), refreshBilling()]);
      await refreshCatalog(); // depende do plano lido no billing
    };
    await refreshAll();
    const timer = setInterval(() => {
      loaded = loadConfig(readText(CONFIG_PATH));
      void refreshAll();
    }, 60_000);
    timer.unref();

    const engine = new Engine({
      now: () => new Date(),
      config: () => loaded.config,
      models: () => models,
      knownModelIds: () => known,
      account: () => account,
      quality,
      spentTodayUsd: () => undefined, // sem ledger on-demand ainda: falha segura (tratado como teto atingido)
      classify: async (prompt) => {
        const cfg = loaded.config.classifier;
        const key = await resolveKey();
        const model = pickClassifierModel(cfg.models, models, new Date());
        if (key === undefined || model === undefined) return undefined;
        return classifyWithLlm({ prompt, apiKey: key, model, timeoutMs: cfg.timeoutMs });
      },
      onDecision: (d: DecisionRecord) => {
        if (dir === undefined || secret === undefined) return;
        const { sessionID, taskId, ...rest } = d;
        appendLine(dir, 'decisions.jsonl', JSON.stringify({ ...rest, task: pseudonym(secret, taskId), session: pseudonym(secret, sessionID) }));
      },
    });

    const usesRouting = async (sessionID: string, depth = 0): Promise<boolean> => {
      try {
        const s = (await ctx.session.get({ sessionID })) as { model?: { id?: string }; parentID?: string } | undefined;
        if (s?.model?.id === ROUTING_MODEL_ID) return true;
        if (s?.model === undefined && s?.parentID !== undefined && depth < 3) return await usesRouting(s.parentID, depth + 1);
      } catch {
        /* sessão indisponível */
      }
      return false;
    };

    await ctx.model.transform((editor) => {
      try {
        const real = (loaded.config.pool.map((id) => editor.get(PROVIDER_ID, id)).find((m) => m !== undefined)) ?? editor.get(PROVIDER_ID, loaded.config.safeFallbackModel);
        if (real === undefined) return; // provider não configurado: não cria nada
        const limits = loaded.config.pool
          .map((id) => editor.get(PROVIDER_ID, id)?.limit.context)
          .filter((n): n is number => typeof n === 'number' && n > 0);
        editor.update(PROVIDER_ID, ROUTING_MODEL_ID, (m) => {
          m.name = 'Roteamento';
          m.modelID = loaded.config.safeFallbackModel as typeof m.modelID;
          const safe = editor.get(PROVIDER_ID, loaded.config.safeFallbackModel) ?? real;
          m.capabilities = structuredClone(safe.capabilities);
          m.cost = structuredClone(safe.cost);
          m.limit = { ...structuredClone(safe.limit), ...(limits.length > 0 ? { context: Math.min(...limits) } : {}) };
          m.variants = PROFILES.map((id) => ({ id: id as (typeof m.variants)[number]['id'] }));
        });
      } catch {
        /* sem modelo virtual; o resto do plugin segue */
      }
    });

    await ctx.session.hook('prompt', async (e) => {
      try {
        const sessionID = String(e.sessionID);
        if (!(await usesRouting(sessionID))) return;
        const s = (await ctx.session.get({ sessionID: e.sessionID })) as { parentID?: string } | undefined;
        engine.onPrompt({ sessionID, text: e.prompt.text, isSubagent: s?.parentID !== undefined });
      } catch {
        /* nunca derruba o prompt */
      }
    });

    await ctx.session.hook(
      'experimental.model.resolve',
      async (e) => {
        try {
          const r = await engine.resolve({ sessionID: String(e.sessionID), agent: String(e.agent), kind: e.kind, model: { id: String(e.model.id), providerID: String(e.model.providerID), ...(e.model.variant === undefined ? {} : { variant: String(e.model.variant) }) } });
          if (r !== undefined) {
            e.model = {
              providerID: e.model.providerID,
              id: r.id as typeof e.model.id,
              ...(r.variant === undefined ? {} : { variant: r.variant as NonNullable<typeof e.model.variant> }),
            };
          }
        } catch {
          /* mantém o modelo original */
        }
      },
      { providerID: PROVIDER_ID },
    );

    await ctx.session.hook('model.request', (e) => {
      // Retenção zero de dados para tudo que passa pelo provider (inclusive o modo roteado).
      if (String(e.model.providerID) === PROVIDER_ID) e.headers['x-cmd-zdr'] = '1';
    });

    await ctx.session.hook('http.response', async (e) => {
      try {
        if (e.response.ok || String(e.model.providerID) !== PROVIDER_ID) return;
        const body = await e.response.clone().text();
        engine.onHttpError({ sessionID: String(e.sessionID), modelId: String(e.model.id), status: e.response.status, body });
      } catch {
        /* ignora */
      }
    });

    await ctx.command.transform((editor) => {
      editor.add({
        name: 'router',
        description: 'Roteador Command Code: status | why | new | tier <1-4> | profile <p> | off | on',
        execute: async ({ sessionID, prompt }) => {
          const args = prompt.text.replace(/^\/?router\s*/i, '');
          let text: string;
          try {
            text = engine.command(String(sessionID), args);
            if (loaded.warnings.length > 0) text += `\naviso: ${loaded.warnings.join('; ')}`;
          } catch {
            text = 'erro interno do roteador (ignorado).';
          }
          await ctx.session.synthetic({ sessionID, text, resume: false });
        },
      });
    });

    return () => {
      clearInterval(timer);
    };
  },
};

export default plugin;
export { DEFAULT_CONFIG };
