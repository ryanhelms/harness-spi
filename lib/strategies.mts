// Pluggable Pipeline Execution Strategies (`abstract class SpiPipelineStrategy<TResult>`) & Invocation Middleware Chain.
import type {
  FailMode,
  PipelineInvocationResult,
  PipelineStageResult,
  PolicyDecision,
  ProviderInvokeOutcome,
  ResolutionTier,
} from './types.mts';

// --- Chain-of-Responsibility Invocation Middleware ---

export interface InvocationMiddlewareContext {
  readonly contract: string;
  readonly providerId: string;
  readonly contractVersion: string | null;
  readonly op: string;
  readonly params: Record<string, unknown>;
}

export interface SpiInvocationMiddleware {
  readonly name: string;
  around<TResult>(
    ctx: InvocationMiddlewareContext,
    next: () => Promise<ProviderInvokeOutcome<TResult>>,
  ): Promise<ProviderInvokeOutcome<TResult>>;
}

export class CircuitBreakerMiddleware implements SpiInvocationMiddleware {
  readonly name = 'circuit-breaker';
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly state = new Map<string, { failures: number; openUntil: number }>();

  constructor({ threshold = 3, cooldownMs = 30_000 }: { threshold?: number; cooldownMs?: number } = {}) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
  }

  isOpen(contract: string, providerId: string): boolean {
    const key = `${contract}:${providerId}`;
    const st = this.state.get(key);
    if (!st) return false;
    if (st.openUntil && Date.now() < st.openUntil) return true;
    if (st.openUntil && Date.now() >= st.openUntil) {
      this.state.delete(key);
    }
    return false;
  }

  recordSuccess(contract: string, providerId: string): void {
    this.state.delete(`${contract}:${providerId}`);
  }

  recordFailure(contract: string, providerId: string): void {
    const key = `${contract}:${providerId}`;
    const prev = this.state.get(key) || { failures: 0, openUntil: 0 };
    const failures = prev.failures + 1;
    const openUntil = failures >= this.threshold ? Date.now() + this.cooldownMs : 0;
    this.state.set(key, { failures, openUntil });
  }

  reset(): void {
    this.state.clear();
  }

  async around<TResult>(
    ctx: InvocationMiddlewareContext,
    next: () => Promise<ProviderInvokeOutcome<TResult>>,
  ): Promise<ProviderInvokeOutcome<TResult>> {
    const res = await next();
    if (res.ok) {
      this.recordSuccess(ctx.contract, ctx.providerId);
    } else if (res.error?.code !== 'UNSUPPORTED_OP' && res.error?.code !== 'INVALID_PARAMS') {
      this.recordFailure(ctx.contract, ctx.providerId);
    }
    return res;
  }
}

// --- Pluggable Pipeline Strategy Base Class ---

export interface PipelineStageCandidate {
  readonly id: string;
}

export interface PipelineExecutionContext<TResult = unknown> {
  readonly contract: string;
  readonly tier: ResolutionTier;
  readonly op: string;
  readonly params: Record<string, unknown>;
  readonly failMode: FailMode;
  readonly candidates: readonly PipelineStageCandidate[];
  readonly runStage: (
    candidate: PipelineStageCandidate,
    params: Record<string, unknown>,
  ) => Promise<ProviderInvokeOutcome<TResult>>;
}

export abstract class SpiPipelineStrategy<TResult = unknown> {
  abstract readonly policy: string;
  abstract execute(ctx: PipelineExecutionContext<TResult>): Promise<PipelineInvocationResult<TResult>>;
}

export class FailFastDenyStrategy extends SpiPipelineStrategy<Record<string, unknown>> {
  override readonly policy = 'fail-fast-deny';

  override async execute(
    ctx: PipelineExecutionContext<Record<string, unknown>>,
  ): Promise<PipelineInvocationResult<Record<string, unknown>>> {
    const stages: PipelineStageResult<Record<string, unknown>>[] = [];
    const rank: Record<PolicyDecision, number> = { allow: 0, ask: 1, deny: 2 };
    let finalDecision: PolicyDecision = 'allow';
    let winningStage: PipelineStageResult<Record<string, unknown>> | null = null;

    for (const entry of ctx.candidates) {
      const res = await ctx.runStage(entry, ctx.params);
      if (!res.ok) {
        const decision: PolicyDecision = ctx.failMode === 'fail-closed' ? 'deny' : 'allow';
        const st: PipelineStageResult<Record<string, unknown>> = {
          provider: entry.id,
          ok: false,
          error: res.error,
          decision,
          reason: `Stage "${entry.id}" failed (${ctx.failMode}): ${res.error?.message || 'unknown error'}`,
        };
        stages.push(st);
        if (decision === 'deny') {
          return {
            ok: true,
            contract: ctx.contract,
            tier: ctx.tier,
            shortCircuited: true,
            stages,
            verdict: { decision: 'deny', reason: st.reason ?? null, provider: entry.id, failClosed: true },
          };
        }
        continue;
      }

      const rawDec = String(res.result?.decision || 'allow').toLowerCase();
      const normalizedDec: PolicyDecision =
        rawDec === 'forbidden' || rawDec === 'deny'
          ? 'deny'
          : rawDec === 'prompt' || rawDec === 'ask'
            ? 'ask'
            : 'allow';
      const st: PipelineStageResult<Record<string, unknown>> = {
        provider: entry.id,
        ok: true,
        transport: res.transport,
        decision: normalizedDec,
        result: res.result,
      };
      stages.push(st);

      if (rank[normalizedDec] > rank[finalDecision]) {
        finalDecision = normalizedDec;
        winningStage = st;
      }

      if (normalizedDec === 'deny') {
        return {
          ok: true,
          contract: ctx.contract,
          tier: ctx.tier,
          shortCircuited: true,
          stages,
          verdict: {
            decision: 'deny',
            reason: (res.result?.reason as string) || (res.result?.justification as string) || `Denied by ${entry.id}`,
            ruleId: (res.result?.ruleId as string) || null,
            provider: entry.id,
          },
        };
      }
    }

    return {
      ok: true,
      contract: ctx.contract,
      tier: ctx.tier,
      shortCircuited: false,
      stages,
      verdict: {
        decision: finalDecision,
        reason: (winningStage?.result?.reason as string) || (winningStage?.result?.justification as string) || null,
        ruleId: (winningStage?.result?.ruleId as string) || null,
        provider: winningStage?.provider || null,
      },
    };
  }
}

export class TransformChainStrategy extends SpiPipelineStrategy<Record<string, unknown>> {
  override readonly policy = 'transform-chain';

  override async execute(
    ctx: PipelineExecutionContext<Record<string, unknown>>,
  ): Promise<PipelineInvocationResult<Record<string, unknown>>> {
    const stages: PipelineStageResult<Record<string, unknown>>[] = [];
    let current: Record<string, unknown> = { ...(ctx.params || {}) };
    const annotations: unknown[] = [];

    for (const entry of ctx.candidates) {
      const res = await ctx.runStage(entry, current);
      stages.push({ provider: entry.id, ok: res.ok, transport: res.transport, result: res.result, error: res.error });
      if (!res.ok) {
        if (ctx.failMode === 'fail-closed') {
          return { ok: false, contract: ctx.contract, tier: ctx.tier, stages, error: res.error };
        }
        continue;
      }
      if (res.result?.payload !== undefined) current = { ...current, payload: res.result.payload };
      if (typeof res.result?.redactedText === 'string') {
        current = { ...current, text: res.result.redactedText };
      }
      if (res.result?.redactedPayload && typeof res.result.redactedPayload === 'object' && !Array.isArray(res.result.redactedPayload)) {
        current = { ...current, payload: res.result.redactedPayload };
      }
      if (Array.isArray(res.result?.annotations)) annotations.push(...res.result.annotations);
      if (res.result?.halt === true) {
        return {
          ok: true,
          contract: ctx.contract,
          tier: ctx.tier,
          haltedBy: entry.id,
          stages,
          payload: current.payload,
          annotations,
        };
      }
    }

    return {
      ok: true,
      contract: ctx.contract,
      tier: ctx.tier,
      stages,
      payload: current.payload,
      annotations,
    };
  }
}

export class FirstMatchStrategy extends SpiPipelineStrategy<Record<string, unknown>> {
  override readonly policy = 'first-match';

  override async execute(
    ctx: PipelineExecutionContext<Record<string, unknown>>,
  ): Promise<PipelineInvocationResult<Record<string, unknown>>> {
    const stages: PipelineStageResult<Record<string, unknown>>[] = [];
    for (const entry of ctx.candidates) {
      const res = await ctx.runStage(entry, ctx.params);
      stages.push({ provider: entry.id, ok: res.ok, transport: res.transport, result: res.result, error: res.error });
      if (res.ok && res.result?.handled === true) {
        return {
          ok: true,
          contract: ctx.contract,
          tier: ctx.tier,
          handled: true,
          provider: entry.id,
          stages,
          result: (res.result.result as Record<string, unknown>) ?? null,
        };
      }
    }
    return { ok: true, contract: ctx.contract, tier: ctx.tier, handled: false, stages, result: null };
  }
}

export interface RegisteredPipelineStrategy {
  readonly policy: string;
  execute<TResult = unknown>(ctx: PipelineExecutionContext<TResult>): Promise<PipelineInvocationResult<TResult>>;
}

function adaptPipelineStrategy<TResult>(
  strategy: SpiPipelineStrategy<TResult> | RegisteredPipelineStrategy,
): RegisteredPipelineStrategy {
  if (!(strategy instanceof SpiPipelineStrategy)) {
    return strategy;
  }
  return {
    policy: strategy.policy,
    execute<TOut = unknown>(ctx: PipelineExecutionContext<TOut>): Promise<PipelineInvocationResult<TOut>> {
      return strategy.execute(
        ctx as unknown as PipelineExecutionContext<TResult>,
      ) as unknown as Promise<PipelineInvocationResult<TOut>>;
    },
  };
}

export class PipelineStrategyRegistry {
  private readonly strategies = new Map<string, RegisteredPipelineStrategy>();

  constructor(initial: readonly RegisteredPipelineStrategy[] = []) {
    for (const s of initial) this.register(s);
  }

  static createDefault(): PipelineStrategyRegistry {
    return new PipelineStrategyRegistry()
      .register(new FailFastDenyStrategy())
      .register(new TransformChainStrategy())
      .register(new FirstMatchStrategy());
  }

  register<TResult>(strategy: SpiPipelineStrategy<TResult> | RegisteredPipelineStrategy): this {
    this.strategies.set(strategy.policy, adaptPipelineStrategy(strategy));
    return this;
  }

  get(policy: string): RegisteredPipelineStrategy | undefined {
    return this.strategies.get(policy);
  }

  policies(): string[] {
    return [...this.strategies.keys()];
  }

  clone(): PipelineStrategyRegistry {
    return new PipelineStrategyRegistry([...this.strategies.values()]);
  }
}
