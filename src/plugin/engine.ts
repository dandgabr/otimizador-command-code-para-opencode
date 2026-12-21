import type { AccountState } from '../adapters/commandcode/billing.ts';
import type { ClassifierResult } from '../adapters/commandcode/classifier.ts';
import { boundClassification } from '../adapters/commandcode/classifier.ts';
import { parseProviderError } from '../adapters/commandcode/errors.ts';
import type { QualityLookup } from '../adapters/benchmarks/manual.ts';
import type { RouterConfig } from '../adapters/config.ts';
import { decideBoundary, extractFiles } from '../core/complexity/boundary.ts';
import { effectiveTier, isComplaint, isRepeat, registerFailure, type EscalationState } from '../core/complexity/escalation.ts';
import { blocksSecurityWork } from '../adapters/commandcode/restrictions.ts';
import { classifyHeuristic, type Classification } from '../core/complexity/heuristics.ts';
import { decideOnDemand, type Approval } from '../core/policy.ts';
import { costCredits, costUsd } from '../core/pricing.ts';
import { DEFAULT_HISTORY, type History } from '../core/quality.ts';
import { selectModel, type Candidate, type Selection } from '../core/selector.ts';
import type { Category, ModelInfo, Profile, Tier, TokenUsage } from '../core/types.ts';
import { combinePressure, FIVE_HOUR_MS, windowPressure, WEEK_MS, type Pressure, type WindowUsage } from '../core/windows.ts';

/** ID do modelo virtual que liga o modo Roteamento. */
export const ROUTING_MODEL_ID = 'roteamento';
/** Provider ao qual o roteador se aplica. */
export const PROVIDER_ID = 'commandcode';

/** Uso típico de uma chamada de agente (ordem de grandeza do que a Command Code publica). */
export const TYPICAL_USAGE: TokenUsage = { input: 1000, output: 400, cacheRead: 50_000, cacheWrite: 0 };
/** Uso típico de chamadas auxiliares (título, compactação). */
export const AUX_USAGE: TokenUsage = { input: 2000, output: 300, cacheRead: 0, cacheWrite: 0 };
/** Contexto mínimo exigido de um modelo de agente. */
export const REQUIRED_CONTEXT = 60_000;
/** Tempo máximo que o `resolve` espera o classificador. */
export const CLASSIFIER_WAIT_MS = 1500;

/** Registro de uma decisão, para log e `/router why`. */
export interface DecisionRecord {
  /** Instante, ISO-8601. */
  readonly at: string;
  /** ID da sessão (o escritor do log o transforma em HMAC). */
  readonly sessionID: string;
  /** ID da tarefa. */
  readonly taskId: string;
  /** Faixa efetiva. */
  readonly tier: Tier;
  /** Categoria. */
  readonly category: Category;
  /** Perfil usado. */
  readonly profile: Profile;
  /** Modelo escolhido. */
  readonly modelId: string;
  /** Variante escolhida. */
  readonly variant?: string;
  /** Créditos estimados. */
  readonly credits: number;
  /** Motivo. */
  readonly reason: string;
  /** Avisos ao usuário. */
  readonly notices: readonly string[];
}

/** Pedido de confirmação ao usuário para gasto on-demand. */
export interface OnDemandConfirmRequest {
  /** ID da sessão. */
  readonly sessionID: string;
  /** ID da tarefa. */
  readonly taskId: string;
  /** Modelo fora do plano. */
  readonly modelId: string;
  /** Estimativa de custo em US$ desta chamada. */
  readonly estimateUsd: number;
  /** Gasto já registrado hoje em US$. */
  readonly spentTodayUsd: number;
  /** Teto diário configurado em US$. */
  readonly dailyCapUsd: number;
}

/** Dependências do motor, todas injetáveis. */
export interface EngineDeps {
  /** Relógio. */
  now(): Date;
  /** Configuração efetiva. */
  config(): RouterConfig;
  /** Modelos do catálogo da Command Code. */
  models(): readonly ModelInfo[];
  /** IDs que o OpenCode realmente conhece para o provider (nunca devolver um modelo fora daqui). */
  knownModelIds(): ReadonlySet<string>;
  /** Estado da conta, se disponível. */
  account(): AccountState | undefined;
  /** Notas de qualidade. */
  quality: QualityLookup;
  /** Chamada ao classificador LLM (já com timeout próprio); `undefined` em qualquer falha. */
  classify(prompt: string): Promise<ClassifierResult | undefined>;
  /** Gasto on-demand de hoje em US$; `undefined` se desconhecido. */
  spentTodayUsd(): number | undefined;
  /** Pede confirmação do usuário (modo `confirm`). Ausente quando a interface não suporta. */
  confirmOnDemand?(req: OnDemandConfirmRequest): Promise<boolean>;
  /** Registra o desfecho de uma tarefa concluída para o histórico de qualidade. */
  onTaskOutcome?(outcome: { modelId: string; category: Category; success: boolean }): void;
  /** Consulta o histórico de desempenho observado para `(modelo, categoria)`. */
  historyOf?(modelId: string, category: Category): History | undefined;
  /** Chamado a cada decisão. Erros aqui são ignorados. */
  onDecision(record: DecisionRecord): void;
}

interface TaskState {
  readonly taskId: string;
  text: string;
  files: Set<string>;
  base: Promise<Classification>;
  baseResolved?: Classification;
  esc: EscalationState;
  forcedTier?: Tier;
  profileOverride?: Profile;
  agent?: string;
  selection?: Selection;
  route?: { tier: Tier; category: Category; profile: Profile };
  notices: string[];
  dirty: boolean;
  lastUsedMs: number;
  failedModelIds?: Set<string>;
}

/** Resposta do `resolve`: o modelo (e a variante) que deve atender a chamada. */
export interface Resolved {
  /** ID do modelo no provider. */
  readonly id: string;
  /** Variante de raciocínio. */
  readonly variant?: string;
}

const MAX_SESSIONS = 200;
const SESSION_TTL_MS = 24 * 3600 * 1000;
const MAX_TEXT = 4000;
const PROFILES: readonly Profile[] = ['economia', 'equilibrio', 'qualidade'];
const MODEL_COOLDOWN_MS = 5 * 60_000;
const LATENCY_TTL_MS = 30 * 60_000;
const APPROVAL_TTL_MS = 30 * 60_000;

/**
 * Motor de decisão do roteador. Concentra o estado por tarefa e nunca lança exceção:
 * qualquer falha interna devolve `undefined`/texto de erro e o OpenCode segue com o modelo original.
 */
export class Engine {
  readonly #deps: EngineDeps;
  readonly #sessions = new Map<string, TaskState>();
  readonly #unavailable = new Map<string, number>();
  readonly #slowUntil = new Map<string, number>();
  readonly #latency = new Map<string, { ms: number; at: number }>();
  readonly #approvals = new Map<string, Approval>();
  readonly #windowBlockedUntil: { fiveHour?: number; weekly?: number } = {};
  #counter = 0;
  #disabled = false;

  /** @param deps - Dependências injetadas. */
  constructor(deps: EngineDeps) {
    this.#deps = deps;
  }

  /** `true` se o usuário desligou o roteador com `/router off`. */
  get disabled(): boolean {
    return this.#disabled || !this.#deps.config().enabled;
  }

  #prune(nowMs: number): void {
    for (const [id, s] of this.#sessions) {
      if (nowMs - s.lastUsedMs > SESSION_TTL_MS) {
        this.#finalizeTask(s);
        this.#sessions.delete(id);
      }
    }
    for (const [id, s] of this.#sessions) {
      if (this.#sessions.size <= MAX_SESSIONS) break;
      this.#finalizeTask(s);
      this.#sessions.delete(id); // a ordem de inserção do Map faz do primeiro o mais antigo
    }
    for (const [key, approval] of this.#approvals) {
      if (approval.expiresAtMs <= nowMs) this.#approvals.delete(key);
    }
  }

  #newTask(sessionID: string, text: string, isSubagent: boolean, prev?: TaskState): TaskState {
    const cfg = this.#deps.config();
    this.#counter += 1;
    const heuristic = classifyHeuristic({ text, ...(prev?.agent === undefined ? {} : { agent: prev.agent }) });
    const useLlm = cfg.classifier.enabled && heuristic.confidence < cfg.classifier.confidenceThreshold;
    const base: Promise<Classification> = useLlm
      ? this.#deps
          .classify(text)
          .then((r) => (r === undefined ? heuristic : boundClassification(heuristic, r)))
          .catch(() => heuristic)
      : Promise.resolve(heuristic);
    const state: TaskState = {
      taskId: `${sessionID}:${String(this.#counter)}`,
      text: text.slice(0, MAX_TEXT),
      files: extractFiles(text),
      base,
      esc: { baseTier: heuristic.tier, bumps: 0 },
      notices: isSubagent ? ['subagente: tarefa própria'] : [],
      dirty: true,
      lastUsedMs: this.#deps.now().getTime(),
    };
    if (useLlm) {
      // a resposta do LLM (mesmo tardia) refaz a decisão; sem LLM a heurística já vale desde o início
      void base.then((c) => {
        state.baseResolved = c;
        state.esc = { baseTier: c.tier, bumps: state.esc.bumps };
        state.dirty = true;
      });
    } else {
      state.baseResolved = heuristic;
    }
    return state;
  }

  /**
   * Registra um prompt do usuário: detecta se começa uma tarefa nova e prepara a classificação.
   * Não bloqueia: a classificação LLM (se houver) roda em segundo plano.
   *
   * @param p - Dados do prompt.
   */
  onPrompt(p: { sessionID: string; text: string; isSubagent: boolean; forceNew?: boolean }): void {
    try {
      const nowMs = this.#deps.now().getTime();
      this.#prune(nowMs);
      const prev = this.#sessions.get(p.sessionID);
      const failureSignal = prev !== undefined && !p.isSubagent && p.forceNew !== true && (isComplaint(p.text) || isRepeat(p.text, prev.text));
      const decision = failureSignal
        ? { isNewTask: false }
        : decideBoundary({
        text: p.text,
        previousText: prev?.text ?? '',
        previousFiles: prev?.files ?? new Set(),
        isFirstMessage: prev === undefined,
        isSubagent: p.isSubagent,
        ...(p.forceNew === undefined ? {} : { forceNew: p.forceNew }),
      });
      if (prev === undefined || decision.isNewTask) {
        if (prev !== undefined) this.#finalizeTask(prev);
        this.#sessions.delete(p.sessionID);
        this.#sessions.set(p.sessionID, this.#newTask(p.sessionID, p.text, p.isSubagent, prev));
        this.#prune(nowMs);
        return;
      }
      if (failureSignal) {
        this.#recordFailure(prev, prev.selection?.modelId);
        prev.esc = registerFailure(prev.esc);
        prev.dirty = true;
        prev.notices.push('sinal de fracasso: subindo uma faixa');
      }
      prev.text = `${prev.text}\n${p.text}`.slice(-MAX_TEXT);
      for (const f of extractFiles(p.text)) prev.files.add(f);
      prev.lastUsedMs = nowMs;
    } catch {
      /* o roteador nunca derruba o prompt */
    }
  }

  #pressure(): Pressure {
    const nowMs = this.#deps.now().getTime();
    const acc = this.#deps.account();
    const parts: Pressure[] = [];
    const add = (w: WindowUsage | undefined, duration: number, blockedUntil: number | undefined): void => {
      if (blockedUntil !== undefined && blockedUntil > nowMs) parts.push({ multiplier: 3, excluded: true });
      else if (w !== undefined) parts.push(windowPressure(w, duration, nowMs));
    };
    add(acc?.fiveHour, FIVE_HOUR_MS, this.#windowBlockedUntil.fiveHour);
    add(acc?.weekly, WEEK_MS, this.#windowBlockedUntil.weekly);
    return combinePressure(parts);
  }

  #poolModels(): ModelInfo[] {
    const cfg = this.#deps.config();
    const known = this.#deps.knownModelIds();
    const nowMs = this.#deps.now().getTime();
    const catalog = this.#deps.models();
    return cfg.pool
      .filter((id) => !cfg.excludeModels.includes(id) && known.has(id) && !this.#unavailableNow(id, nowMs) && !this.#securityBlocked(id))
      .map((id) => catalog.find((m) => m.id === id))
      .filter((m): m is ModelInfo => m !== undefined);
  }

  /** `true` se o modo cibersegurança proíbe o modelo (controles do provedor sobre o tema). */
  #securityBlocked(id: string): boolean {
    return this.#deps.config().securityMode && blocksSecurityWork(id);
  }

  /** Modelo seguro para usar agora; no modo cibersegurança, o mais barato do plano que não é bloqueado. */
  #safeFallback(): Resolved | undefined {
    const cfg = this.#deps.config();
    if (!this.#securityBlocked(cfg.safeFallbackModel)) return { id: cfg.safeFallbackModel };
    const alt = this.#cheapest();
    return alt === undefined ? undefined : { id: alt };
  }

  #unavailableNow(id: string, nowMs: number): boolean {
    return (this.#unavailable.get(id) ?? 0) > nowMs ||
      (this.#deps.config().failover.enabled && this.inCooldown(id, nowMs));
  }

  /** Impede que o fallback de emergência volte a usar um modelo ainda em pausa. */
  inCooldown(id: string, nowMs = this.#deps.now().getTime()): boolean {
    return (this.#slowUntil.get(id) ?? 0) > nowMs;
  }

  #recentLatency(nowMs: number): Map<string, number> {
    const recent = new Map<string, number>();
    for (const [id, sample] of this.#latency) {
      if (nowMs - sample.at < LATENCY_TTL_MS) recent.set(id, sample.ms);
    }
    return recent;
  }

  /** Prazo aplicável à decisão do turno, incluindo a faixa efetiva do agente. */
  firstResponseTimeout(sessionID: string): number {
    const tier = this.#sessions.get(sessionID)?.route?.tier ?? 1;
    const timeouts = this.#deps.config().failover.firstResponseTimeoutMs;
    return tier <= 2 ? timeouts.simple : timeouts.complex;
  }

  /** Observa latência de uma chamada principal, sem armazenar seu conteúdo. */
  observeLatency(modelId: string, ms: number): void {
    this.#latency.set(modelId, { ms, at: this.#deps.now().getTime() });
  }

  /** Marca a falha e, quando ainda há tentativa disponível, decide o próximo modelo do plano. */
  afterSlowResponse(sessionID: string, modelId: string, elapsedMs: number, reason: string, canRetry: boolean): Resolved | undefined {
    const at = this.#deps.now();
    this.#slowUntil.set(modelId, at.getTime() + MODEL_COOLDOWN_MS);
    const state = this.#sessions.get(sessionID);
    const route = state?.route ?? { tier: 1, category: 'geracao', profile: this.#deps.config().profile } as const;
    const message = `${modelId}: ${reason} após ${String(Math.round(elapsedMs))} ms`;
    if (state !== undefined) {
      this.#recordFailure(state, modelId);
      state.notices.push(message);
      state.dirty = true;
    }
    const pressure = this.#pressure();
    if (!canRetry || pressure.excluded) return undefined;
    const selection = selectModel({
      ...route,
      candidates: this.#poolModels().map((model) => ({ model, quality: this.#deps.quality.get(model.id, route.category).score })),
      usage: TYPICAL_USAGE,
      contextTokens: REQUIRED_CONTEXT,
      at,
      pressure,
      allowOnDemand: false,
      excludeIds: new Set([modelId]),
      latencyMs: this.#recentLatency(at.getTime()),
    });
    if (selection === undefined) return undefined;
    if (state !== undefined) {
      state.notices.push(`nova tentativa com ${selection.modelId}`);
      this.#record(sessionID, state, selection, route, at);
    }
    return { id: selection.modelId, ...(selection.variant === undefined ? {} : { variant: selection.variant }) };
  }

  #record(sessionID: string, state: TaskState, selection: Selection, route: NonNullable<TaskState['route']>, at: Date): void {
    state.selection = selection;
    state.route = route;
    state.dirty = false;
    try {
      this.#deps.onDecision({
        at: at.toISOString(),
        sessionID,
        taskId: state.taskId,
        ...route,
        modelId: selection.modelId,
        ...(selection.variant === undefined ? {} : { variant: selection.variant }),
        credits: selection.credits,
        reason: selection.reason,
        notices: [...state.notices],
      });
    } catch {
      /* log falhou: segue */
    }
  }

  /** Modelo mais barato do plano (para título, compactação e geração auxiliar). */
  #cheapest(): string | undefined {
    const at = this.#deps.now();
    const scored = this.#poolModels()
      .filter((m) => m.includedInPlan)
      .map((m) => {
        try {
          return { id: m.id, credits: costCredits(m, AUX_USAGE, at) };
        } catch {
          return undefined;
        }
      })
      .filter((x): x is { id: string; credits: number } => x !== undefined)
      .sort((a, b) => a.credits - b.credits || a.id.localeCompare(b.id));
    return scored[0]?.id;
  }

  async #select(sessionID: string, state: TaskState, profile: Profile, tier: Tier, category: Category): Promise<Selection | undefined> {
    const cfg = this.#deps.config();
    const at = this.#deps.now();
    const pool = this.#poolModels();
    const candidates: Candidate[] = pool.map((model) => ({ model, quality: this.#deps.quality.get(model.id, category).score }));
    const base = {
      tier,
      profile,
      candidates,
      usage: TYPICAL_USAGE,
      at,
      pressure: this.#pressure(),
      excludeIds: new Set<string>(),
      contextTokens: REQUIRED_CONTEXT,
      switchPenalty: cfg.switchPenalty,
      safeFallbackId: cfg.safeFallbackModel,
      ...(cfg.failover.enabled ? { latencyMs: this.#recentLatency(at.getTime()) } : {}),
      ...(state.selection === undefined ? {} : { currentModelId: state.selection.modelId }),
    };
    const inPlan = selectModel({ ...base, allowOnDemand: false });
    if (inPlan === undefined || !inPlan.floorUnreachable || tier < 3) return inPlan;

    const onDemand = candidates.filter((c) => !c.model.includedInPlan).sort((a, b) => b.quality - a.quality)[0];
    if (onDemand === undefined || onDemand.quality <= inPlan.quality) return inPlan;
    let estimate = 0;
    try {
      estimate = costUsd(onDemand.model, TYPICAL_USAGE, at);
    } catch {
      return inPlan;
    }
    const spentTodayUsd = this.#deps.spentTodayUsd();
    const canAsk = this.#deps.confirmOnDemand !== undefined;
    const approvalKey = `${state.taskId}:${onDemand.model.id}`;
    const policy = { mode: cfg.onDemand, dailyCapUsd: cfg.dailyOnDemandCapUsd };
    const otherOnDemand = new Set(candidates.filter((c) => !c.model.includedInPlan && c.model.id !== onDemand.model.id).map((c) => c.model.id));
    const req = {
      taskId: state.taskId,
      modelId: onDemand.model.id,
      estimateUsd: estimate,
      spentTodayUsd,
      canAsk,
      approval: this.#approvals.get(approvalKey),
      nowMs: at.getTime(),
    };
    const verdict = decideOnDemand(policy, req);
    if (verdict.action === 'allow') return selectModel({ ...base, excludeIds: otherOnDemand, allowOnDemand: true });
    if (verdict.action === 'deny' || spentTodayUsd === undefined || this.#deps.confirmOnDemand === undefined) {
      state.notices.push(`tarefa crítica: ${onDemand.model.id} renderia mais, mas está fora do plano (${verdict.reason}). Use /model para escolher.`);
      return inPlan;
    }
    const approved = await this.#deps.confirmOnDemand({
      sessionID,
      taskId: state.taskId,
      modelId: onDemand.model.id,
      estimateUsd: estimate,
      spentTodayUsd,
      dailyCapUsd: cfg.dailyOnDemandCapUsd,
    }).catch(() => false);
    const afterCfg = this.#deps.config();
    const afterAt = this.#deps.now();
    const afterSpent = this.#deps.spentTodayUsd();
    if (approved && !this.disabled && this.#sessions.get(sessionID) === state) {
      const approval: Approval = {
        taskId: state.taskId,
        modelId: onDemand.model.id,
        capUsd: estimate,
        expiresAtMs: afterAt.getTime() + APPROVAL_TTL_MS,
      };
      const recheck = decideOnDemand(
        { mode: afterCfg.onDemand, dailyCapUsd: afterCfg.dailyOnDemandCapUsd },
        { ...req, spentTodayUsd: afterSpent, approval, nowMs: afterAt.getTime() },
      );
      if (recheck.action === 'allow') {
        this.#approvals.set(approvalKey, approval);
        return selectModel({ ...base, at: afterAt, pressure: this.#pressure(), excludeIds: otherOnDemand, allowOnDemand: true });
      }
      state.notices.push(`tarefa crítica: ${onDemand.model.id} indisponível após confirmação (${recheck.reason}).`);
      return inPlan;
    }
    state.notices.push(`on-demand recusado pelo usuário: ${onDemand.model.id}`);
    return inPlan;
  }

  /**
   * Resolve o modelo de uma chamada. Só atua em modelos do provider `commandcode`.
   *
   * - Chamadas auxiliares (título, compactação, geração): sempre o modelo mais barato do plano.
   * - Chamada principal com o modelo virtual `roteamento`: o modelo escolhido para a tarefa.
   * - Qualquer outro modelo fixado pelo usuário: não mexe.
   *
   * @param e - Evento do hook de resolução.
   * @returns O modelo que deve atender a chamada, ou `undefined` para manter o original.
   */
  async resolve(e: { sessionID: string; agent?: string; kind: string; model: { id: string; providerID: string; variant?: string } }): Promise<Resolved | undefined> {
    try {
      if (e.model.providerID !== PROVIDER_ID) return undefined;
      const cfg = this.#deps.config();
      if (e.kind !== 'primary') {
        const cheap = this.#cheapest();
        return cheap === undefined || cheap === e.model.id ? undefined : { id: cheap };
      }
      if (e.model.id !== ROUTING_MODEL_ID) return undefined;
      const safe = this.#safeFallback();
      if (this.disabled) return safe;

      const state = this.#sessions.get(e.sessionID);
      if (state === undefined) return safe;
      if (e.agent !== undefined) state.agent = e.agent;
      if (state.baseResolved === undefined) {
        // só espera enquanto o classificador LLM ainda não respondeu; depois disso `resolve` não cria timers
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<void>((r) => {
          timer = setTimeout(r, CLASSIFIER_WAIT_MS);
        });
        try {
          await Promise.race([state.base, timeout]);
        } finally {
          clearTimeout(timer);
        }
      }
      const classification = state.baseResolved;
      const variant = e.model.variant;
      const fromVariant = variant !== undefined && (PROFILES as readonly string[]).includes(variant) ? (variant as Profile) : undefined;
      const pinned: Profile = state.profileOverride ?? fromVariant ?? cfg.profile;

      const current = state.selection;
      const unavailable = current !== undefined && (this.#unavailableNow(current.modelId, this.#deps.now().getTime()) || this.#securityBlocked(current.modelId));
      let chosen: Selection;
      if (current === undefined || state.dirty || unavailable) {
        let tier = state.forcedTier ?? effectiveTier(state.esc);
        if (state.agent === 'plan' && tier < 3 && state.forcedTier === undefined) tier = 3;
        const category = classification?.category ?? 'geracao';
        const sel = await this.#select(e.sessionID, state, pinned, tier, category);
        if (sel === undefined) return safe;
        chosen = sel;
        this.#record(e.sessionID, state, sel, { tier, category, profile: pinned }, this.#deps.now());
      } else {
        chosen = current;
      }
      if (!this.#deps.knownModelIds().has(chosen.modelId)) return safe;
      return { id: chosen.modelId, ...(chosen.variant === undefined ? {} : { variant: chosen.variant }) };
    } catch {
      return e.model.id === ROUTING_MODEL_ID ? this.#safeFallback() : undefined;
    }
  }

  /**
   * Interpreta uma resposta HTTP de erro do provider e ajusta o estado: modelo fora do plano fica
   * indisponível por 24 h; limite de janela bloqueia a janela até o reset.
   *
   * @param p - Sessão, modelo, status e corpo da resposta.
   */
  onHttpError(p: { sessionID: string; modelId: string; status: number; body: string }): void {
    try {
      const err = parseProviderError(p.status, p.body);
      if (err === undefined) return;
      const nowMs = this.#deps.now().getTime();
      if (err.kind === 'model_not_in_plan') this.#unavailable.set(p.modelId, nowMs + 24 * 3600 * 1000);
      else if (err.kind === 'rate_limited') {
        const until = err.resetAtMs ?? nowMs + FIVE_HOUR_MS;
        if (err.window === 'weekly') this.#windowBlockedUntil.weekly = until;
        else this.#windowBlockedUntil.fiveHour = until;
      } else {
        this.#unavailable.set(p.modelId, nowMs + 3600 * 1000);
      }
      const s = this.#sessions.get(p.sessionID);
      if (s !== undefined) {
        s.dirty = true;
        s.notices.push(`${err.kind}: ${p.modelId}`);
      }
    } catch {
      /* ignora */
    }
  }

  #recordFailure(state: TaskState, modelId: string | undefined): void {
    if (modelId === undefined || state.route === undefined) return;
    state.failedModelIds ??= new Set();
    if (state.failedModelIds.has(modelId)) return;
    state.failedModelIds.add(modelId);
    try {
      this.#deps.onTaskOutcome?.({ modelId, category: state.route.category, success: false });
    } catch {
      /* ignora */
    }
  }

  #finalizeTask(state: TaskState | undefined): void {
    if (state?.selection === undefined || state.route === undefined) return;
    const modelId = state.selection.modelId;
    if (state.failedModelIds?.has(modelId) === true) return;
    try {
      this.#deps.onTaskOutcome?.({ modelId, category: state.route.category, success: true });
    } catch {
      /* ignora */
    }
  }

  /**
   * Executa um subcomando de `/router`.
   *
   * @param sessionID - Sessão que chamou.
   * @param args - Texto depois de `/router`.
   * @returns Texto de resposta para o usuário.
   */
  command(sessionID: string, args: string): string {
    const [cmd = '', arg = ''] = args.trim().split(/\s+/, 2);
    const s = this.#sessions.get(sessionID);
    switch (cmd.toLowerCase()) {
      case 'off':
        this.#disabled = true;
        return `roteador desligado; o modelo "${ROUTING_MODEL_ID}" usa ${this.#deps.config().safeFallbackModel}.`;
      case 'on':
        this.#disabled = false;
        return 'roteador ligado.';
      case 'new':
        this.#finalizeTask(s);
        if (s !== undefined) {
          for (const key of this.#approvals.keys()) {
            if (key.startsWith(`${s.taskId}:`)) this.#approvals.delete(key);
          }
        }
        this.#sessions.delete(sessionID);
        return 'a próxima mensagem abre uma tarefa nova.';
      case 'tier': {
        const n = Number(arg);
        if (!Number.isInteger(n) || n < 1 || n > 4) return 'uso: /router tier <1-4>';
        if (s === undefined) return 'ainda não há tarefa nesta sessão.';
        s.forcedTier = n as Tier;
        s.dirty = true;
        return `faixa fixada em ${String(n)} para esta tarefa.`;
      }
      case 'profile': {
        if (!(PROFILES as readonly string[]).includes(arg)) return `uso: /router profile ${PROFILES.join('|')}`;
        if (s === undefined) return 'ainda não há tarefa nesta sessão.';
        s.profileOverride = arg as Profile;
        s.dirty = true;
        return `perfil desta sessão: ${arg}.`;
      }
      case 'why':
      case 'status':
      case '': {
        if (s?.selection === undefined || s.route === undefined) return `roteador ${this.disabled ? 'desligado' : 'ligado'}; sem decisão nesta sessão.`;
        const c = s.baseResolved;
        const sel = s.selection;
        const acc = this.#deps.account();
        const hist = this.#deps.historyOf?.(sel.modelId, s.route.category);
        const q = this.#deps.quality;
        const hasArena = /arena/i.test(q.source ?? '');
        return [
          `roteador ${this.disabled ? 'desligado' : 'ligado'} · plano ${acc?.planId ?? 'desconhecido'}`,
          `tarefa ${s.taskId}: faixa ${String(s.forcedTier ?? effectiveTier(s.esc))}, categoria ${c?.category ?? '?'} (confiança ${String(c?.confidence ?? '?')})`,
          `modelo: ${sel.modelId}${sel.variant === undefined ? '' : `#${sel.variant}`} · ${sel.reason}`,
          `notas: ${q.asOf}${hasArena ? ' (inclui Chatbot Arena, CC BY 4.0)' : ''}`,
          ...(hist !== undefined && hist.trials >= DEFAULT_HISTORY.minTrials
            ? [`histórico: ${String(hist.successes)}/${String(hist.trials)} tarefas`]
            : []),
          ...(c === undefined ? [] : [`motivos: ${c.reasons.join('; ')}`]),
          ...s.notices.map((n) => `aviso: ${n}`),
        ].join('\n');
      }
      default:
        return 'uso: /router status|why|new|tier <1-4>|profile <economia|equilibrio|qualidade>|off|on';
    }
  }

  /** Quantas sessões estão em memória (para testes e diagnóstico). */
  get sessionCount(): number {
    return this.#sessions.size;
  }
}
