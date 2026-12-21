import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Model, Plugin } from '@opencode/plugin';
import { createQualityLookup, type QualityLookup } from '../adapters/benchmarks/manual.ts';
import { CircuitBreaker } from '../adapters/breaker.ts';
import { creditFactorFor, mergeAllowances } from '../adapters/commandcode/allowance.ts';
import { fetchAccount, ACCOUNT_API, COMMANDCODE_HOSTS, type AccountState } from '../adapters/commandcode/billing.ts';
import { parseCatalog } from '../adapters/commandcode/catalog.ts';
import { classifyWithLlm, pickClassifierModel } from '../adapters/commandcode/classifier.ts';
import { DEFAULT_CONFIG, loadConfig, type LoadedConfig } from '../adapters/config.ts';
import { createHistoryStore, wrapQualityWithHistory } from '../adapters/history.ts';
import { requestText } from '../adapters/http.ts';
import { extractUsageFromBody, readSpentToday, recordOnDemandSpend } from '../adapters/ledger.ts';
import { emitNotification } from '../adapters/notifications.ts';
import { blocksSecurityWork } from '../adapters/commandcode/restrictions.ts';
import { appendLine, ensureSecureDir, loadOrCreateSecret, pseudonym, stateDir } from '../adapters/store.ts';
import { costUsd } from '../core/pricing.ts';
import type { ModelInfo } from '../core/types.ts';
import type { WindowUsage } from '../core/windows.ts';
import { Engine, PROVIDER_ID, ROUTING_MODEL_ID, TYPICAL_USAGE, type DecisionRecord, type Resolved } from './engine.ts';

import { firstResponse } from './first-response.ts';

const CONFIG_PATH = join(process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'opencode', 'commandcode-router.jsonc');
const CATALOG_URL = 'https://api.commandcode.ai/provider/v1/models?view=client';
const CATALOG_TTL_MS = 15 * 60 * 1000;
const BILLING_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_PROMPTS = 128;
const PENDING_PROMPT_TTL_MS = 60_000;
const PROFILES = ['economia', 'equilibrio', 'qualidade'] as const;
const GOAT_PLAN = 'individual-goat';

interface ManagedAttempt {
  modelId: string;
  second: boolean;
  controller: AbortController;
  callerSignal?: AbortSignal;
  failure?: { failure: string; elapsedMs: number };
  next?: Resolved;
}

const hasQuota = (window: WindowUsage | undefined): boolean =>
  window !== undefined && window.exceeded !== true && window.used >= 0 && window.used < window.cap;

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
    let models: readonly ModelInfo[] = [];
    let known: ReadonlySet<string> = new Set();
    let account: AccountState | undefined;
    let catalogAt = 0;
    let catalogReadAt: number | undefined;
    let catalogGoatOnly: boolean | undefined;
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
      const goatQuotaOnly = loaded.config.goatQuotaOnly;
      const allowances = mergeAllowances(loaded.config.allowanceOverrides);
      try {
        const res = await requestText(CATALOG_URL, { allowedHosts: COMMANDCODE_HOSTS, timeoutMs: 5000 });
        if (!res.ok) return;
        const parsed = parseCatalog(JSON.parse(res.text) as unknown, {
          userPlan: goatQuotaOnly ? GOAT_PLAN : account?.planId,
          allowances,
        });
        if (parsed.models.length > 0) {
          // Em modo goatQuotaOnly, exige cota confirmada na tabela embutida (override só recalibra fator de custo de modelos já incluídos).
          models = goatQuotaOnly
            ? parsed.models.filter((model) => model.includedInPlan && creditFactorFor(model.id).known)
            : parsed.models;
          catalogReadAt = nowMs;
          catalogGoatOnly = goatQuotaOnly;
        }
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
    const checkSecurityMode = async (request: Request): Promise<Response | undefined> => {
      if (!loaded.config.securityMode) return undefined;
      // Falha fechada: sem um ID de modelo legível, a chamada não sai.
      let id: unknown;
      try {
        const payload: unknown = await request.clone().json();
        id = typeof payload === 'object' && payload !== null && 'model' in payload ? payload.model : undefined;
      } catch {
        id = undefined;
      }
      if (typeof id === 'string' && id.trim() !== '' && !blocksSecurityWork(id)) return undefined;
      return Response.json(
        { error: { message: 'Roteador Command Code: modo cibersegurança ativo; este modelo tem controles sobre segurança da informação.', type: 'permission_error', code: 'security_mode_blocked' } },
        { status: 403 },
      );
    };
    const directPrimaryModels = new Map<string, string>();
    let qualityUnavailable = false;
    const notify = (
      title: string,
      message: string,
      variant: 'info' | 'success' | 'warning' | 'error',
      sessionID?: string,
    ): void => {
      if (!loaded.config.ui.toast) return;
      emitNotification(dir, {
        id: randomUUID(),
        at: Date.now(),
        title,
        message,
        variant,
        ...(sessionID === undefined ? {} : { sessionID }),
      });
    };
    let lastConfigWarning = loaded.warnings.join('; ');
    const escalationsSeen = new Map<string, number>();
    if (lastConfigWarning !== '') {
      notify('Roteador Command Code', lastConfigWarning, 'warning');
    }
    const checkQuota = async (e: {
      request: Request;
      kind: string;
      model: Model.Ref;
      sessionID: Parameters<typeof ctx.session.get>[0]['sessionID'];
    }): Promise<Response | undefined> => {
      if (!loaded.config.goatQuotaOnly) return undefined;

      const { request } = e;
      let reason: string;
      try {
        const url = new URL(request.url);
        const payload: unknown = await request.clone().json();
        const id = typeof payload === 'object' && payload !== null && 'model' in payload ? payload.model : undefined;
        const validDestination = url.origin === ACCOUNT_API && url.search === '' && url.pathname.startsWith('/provider/v1/');
        if (validDestination && e.kind === 'primary' && typeof id === 'string' &&
            e.model.id !== ROUTING_MODEL_ID &&
            (qualityUnavailable || directPrimaryModels.get(e.sessionID) === e.model.id)) {
          const session = await ctx.session.get({ sessionID: e.sessionID }).catch(() => undefined);
          if (session?.model?.id === e.model.id && session.model.providerID === e.model.providerID && session.parentID === undefined) {
            return undefined;
          }
        }
        const now = Date.now();
        // A decisão do motor pode vir do cache ou do fallback. A requisição
        // só sai após a checagem do modelo efetivo e do saldo atual.
        await refreshCatalog();
        const model = models.find((entry) => entry.id === id);
        if (!validDestination || catalogGoatOnly !== true || catalogReadAt === undefined || now - catalogReadAt >= CATALOG_TTL_MS || model === undefined) {
          reason = 'modelo sem cota GOAT confirmada no catálogo.';
        } else {
          const key = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1] ?? request.headers.get('x-api-key');
          const fresh = key === null ? undefined : await fetchAccount(key, now, undefined, true);
          if (fresh?.planId !== GOAT_PLAN) {
            reason = 'assinatura GOAT indisponível ou não confirmada.';
          } else if (fresh.purchasedCredits !== 0 || fresh.freeCredits !== 0) {
            reason = 'há saldo avulso na conta e a API pode usá-lo automaticamente.';
          } else if (fresh.monthlyCredits <= 0 || !hasQuota(fresh.fiveHour) || !hasQuota(fresh.weekly)) {
            reason = 'cota mensal, de 5 horas ou semanal esgotada ou não confirmada.';
          } else {
            account = fresh;
            return undefined;
          }
        }
      } catch {
        reason = 'não foi possível consultar a cota GOAT.';
      }
      return Response.json(
        { error: { message: `Roteador Command Code: ${reason}`, type: 'permission_error', code: 'goat_quota_required' } },
        { status: 403 },
      );
    };

    const attempts = new Map<string, ManagedAttempt>();
    await ctx.session.hook('http.request', async (e) => {
      if (e.response !== undefined) return;
      const sessionID = String(e.sessionID);
      const attempt = attempts.get(sessionID);
      const blocked = await checkSecurityMode(e.request);
      if (blocked !== undefined) {
        notify('Modo cibersegurança', 'Chamada bloqueada para modelo restrito.', 'warning', sessionID);
        e.response = blocked;
        return;
      }
      const denial = await checkQuota(e);
      if (denial !== undefined) {
        notify('Cota GOAT', 'Chamada bloqueada pela política de cota GOAT.', 'warning', sessionID);
        e.response = denial;
        return;
      }
      if (e.kind !== 'primary' || attempt?.modelId !== e.model.id) return;
      if (attempt.controller.signal.aborted || attempts.get(sessionID) !== attempt) {
        e.response = Response.json({ error: { message: 'Tentativa cancelada.', type: 'invalid_request_error' } }, { status: 400 });
        return;
      }
      if (engine.inCooldown(attempt.modelId)) {
        e.response = Response.json({ error: {
          message: 'Roteador Command Code: nenhum modelo elegível disponível durante a pausa por latência.',
          type: 'invalid_request_error',
        } }, { status: 400 });
        return;
      }
      const url = new URL(e.request.url);
      if (url.origin !== ACCOUNT_API || url.search !== '' || !url.pathname.startsWith('/provider/v1/')) return;

      const request = new Request(e.request, {
        signal: AbortSignal.any([e.request.signal, attempt.controller.signal]),
      });
      attempt.callerSignal = e.request.signal;
      try {
        const result = await firstResponse(request, engine.firstResponseTimeout(sessionID));
        if ('response' in result) {
          e.response = result.response;
          if (result.firstMs !== undefined) engine.observeLatency(attempt.modelId, result.firstMs);
        } else {
          attempt.failure = result;
          e.response = Response.json({ error: {
            message: `Roteador Command Code: ${attempt.modelId} — ${result.failure} antes da resposta.`,
            type: 'server_error',
            code: 'ccr_first_response',
          } }, { status: 503 });
        }
      } catch {
        // Nunca deixa o host reenviar por fora a requisição já interceptada.
        e.response = Response.json({ error: {
          message: request.signal.aborted ? 'Tentativa cancelada.' : 'Falha ao ler a resposta da Command Code.',
          type: 'invalid_request_error',
        } }, { status: 400 });
      }
    }, { providerID: PROVIDER_ID });

    let quality: QualityLookup;
    let historyStore: ReturnType<typeof createHistoryStore>;
    try {
      const baseQuality = loadQuality();
      historyStore = createHistoryStore(dir);
      quality = wrapQualityWithHistory(baseQuality, historyStore);
    } catch {
      qualityUnavailable = true;
      return; // sem tabela de qualidade o roteador não decide; o OpenCode segue normal
    }

    await refreshAll();
    const pendingPrompts = new Map<string, { text: string; expiresAt: number }>();
    const timer = setInterval(() => {
      const now = Date.now();
      for (const [sessionID, prompt] of pendingPrompts) {
        if (prompt.expiresAt <= now) pendingPrompts.delete(sessionID);
      }
      const next = loadConfig(readText(CONFIG_PATH));
      const warningText = next.warnings.join('; ');
      if (warningText !== '' && warningText !== lastConfigWarning) {
        notify('Roteador Command Code', warningText, 'warning');
      }
      lastConfigWarning = warningText;
      if ((loaded.config.goatQuotaOnly || loaded.config.securityMode) && next.warnings.length > 0) return;
      if (next.config.goatQuotaOnly !== loaded.config.goatQuotaOnly || JSON.stringify(next.config.allowanceOverrides) !== JSON.stringify(loaded.config.allowanceOverrides)) catalogAt = 0;
      loaded = next;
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
      spentTodayUsd: () => (dir === undefined ? undefined : readSpentToday(dir, new Date())),
      ...(typeof ctx.permission.assert === 'function'
        ? {
            confirmOnDemand: async (req) => {
              try {
                await ctx.permission.assert({
                  sessionID: req.sessionID,
                  action: 'commandcode.ondemand',
                  resources: [req.modelId],
                  metadata: {
                    taskId: req.taskId,
                    estimateUsd: req.estimateUsd,
                    spentTodayUsd: req.spentTodayUsd,
                    dailyCapUsd: req.dailyCapUsd,
                  },
                });
                return true;
              } catch {
                return false;
              }
            },
          }
        : {}),
      classify: async (prompt) => {
        if (loaded.config.goatQuotaOnly) return undefined;
        const cfg = loaded.config.classifier;
        const key = await resolveKey();
        const usable = loaded.config.securityMode ? models.filter((m) => !blocksSecurityWork(m.id)) : models;
        const model = pickClassifierModel(cfg.models, usable, new Date());
        if (key === undefined || model === undefined) return undefined;
        return classifyWithLlm({ prompt, apiKey: key, model, timeoutMs: cfg.timeoutMs });
      },
      historyOf: (modelId, category) => historyStore.get(modelId, category),
      onTaskOutcome: (outcome) => {
        historyStore.record(outcome.modelId, outcome.category, outcome.success);
      },
      onDecision: (d: DecisionRecord) => {
        const escCount = d.notices.filter((n) => n.startsWith('sinal de fracasso:')).length;
        if (escCount > (escalationsSeen.get(d.taskId) ?? 0)) {
          escalationsSeen.set(d.taskId, escCount);
          notify('Escalonamento', `Subindo faixa para ${d.modelId} (faixa ${String(d.tier)}).`, 'info', d.sessionID);
        }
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
        pendingPrompts.delete(sessionID);
        const session = await ctx.session.get({ sessionID: e.sessionID });
        if (session.model === undefined && session.parentID === undefined) {
          // A sessão nova pode usar o modelo padrão sem persistir a seleção.
          // Só classifica depois que o OpenCode pedir de fato o modelo virtual.
          pendingPrompts.set(sessionID, { text: e.prompt.text, expiresAt: Date.now() + PENDING_PROMPT_TTL_MS });
          if (pendingPrompts.size > MAX_PENDING_PROMPTS) {
            for (const oldest of pendingPrompts.keys()) {
              pendingPrompts.delete(oldest);
              break;
            }
          }
        } else if (await usesRouting(sessionID)) {
          engine.onPrompt({ sessionID, text: e.prompt.text, isSubagent: session.parentID !== undefined });
        }
      } catch {
        /* nunca derruba o prompt */
      }
    });

    await ctx.session.hook(
      'experimental.model.resolve',
      async (e) => {
        try {
          const sessionID = String(e.sessionID);
          if (e.kind === 'primary') {
            // Registra a seleção original antes que a resolução possa trocar o modelo virtual.
            if (e.model.id === ROUTING_MODEL_ID) directPrimaryModels.delete(sessionID);
            else directPrimaryModels.set(sessionID, e.model.id);
            const prompt = pendingPrompts.get(sessionID);
            pendingPrompts.delete(sessionID);
            if (prompt !== undefined && prompt.expiresAt > Date.now() && e.model.id === ROUTING_MODEL_ID) {
              engine.onPrompt({ sessionID, text: prompt.text, isSubagent: false });
            }
          }
          const previous = attempts.get(sessionID);
          const routed = e.kind === 'primary' && e.model.id === ROUTING_MODEL_ID &&
            loaded.config.failover.enabled && !engine.disabled;
          const next = routed ? previous?.next : undefined;
          const r = next ?? await engine.resolve({ sessionID, agent: String(e.agent), kind: e.kind, model: { id: String(e.model.id), providerID: String(e.model.providerID), ...(e.model.variant === undefined ? {} : { variant: String(e.model.variant) }) } });
          if (e.kind === 'primary') {
            if (routed && r !== undefined) {
              attempts.set(sessionID, { modelId: r.id, second: next !== undefined, controller: new AbortController() });
            } else {
              attempts.delete(sessionID);
            }
          }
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

    await ctx.session.hook('retry', (e) => {
      const sessionID = String(e.sessionID);
      const attempt = attempts.get(sessionID);
      if (attempt?.modelId !== e.model.id) return;
      e.decision = { retry: false };
      const failure = attempt.failure;
      if (failure === undefined || attempt.controller.signal.aborted || attempt.callerSignal?.aborted === true) return;
      const next = engine.afterSlowResponse(sessionID, attempt.modelId, failure.elapsedMs, failure.failure, !attempt.second);
      delete attempt.failure;
      if (next !== undefined) {
        attempt.next = next;
        notify('Troca automática', `${attempt.modelId}: ${failure.failure}; tentando ${next.id}.`, 'info', sessionID);
        e.decision = { retry: true, delay: 0 };
      }
    }, { providerID: PROVIDER_ID });

    await ctx.session.hook('experimental.idle', (e) => {
      const sessionID = String(e.sessionID);
      directPrimaryModels.delete(sessionID);
      attempts.get(sessionID)?.controller.abort();
      attempts.delete(sessionID);
    });

    await ctx.session.hook('model.request', (e) => {
      // Retenção zero de dados para tudo que passa pelo provider (inclusive o modo roteado).
      if (String(e.model.providerID) === PROVIDER_ID) e.headers['x-cmd-zdr'] = '1';
    });

    await ctx.session.hook('http.response', async (e) => {
      try {
        if (String(e.model.providerID) !== PROVIDER_ID) return;
        const modelId = String(e.model.id);
        if (!e.response.ok) {
          const body = await e.response.clone().text();
          engine.onHttpError({ sessionID: String(e.sessionID), modelId, status: e.response.status, body });
          return;
        }
        // Só lê o corpo quando a conta foi confirmada e o modelo não pertence ao plano (evita buffering em streaming).
        const model = models.find((m) => m.id === modelId);
        if (dir !== undefined && account !== undefined && model !== undefined && !model.includedInPlan) {
          const body = await e.response.clone().text();
          const now = new Date();
          const usage = extractUsageFromBody(body) ?? TYPICAL_USAGE;
          const usd = costUsd(model, usage, now);
          recordOnDemandSpend(dir, usd, now);
        }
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
      pendingPrompts.clear();
      directPrimaryModels.clear();
      for (const attempt of attempts.values()) attempt.controller.abort();
      attempts.clear();
    };
  },
};

export default plugin;
export { DEFAULT_CONFIG };
