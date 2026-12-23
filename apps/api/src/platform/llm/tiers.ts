// AP-19 llm, tiers and limits (specs/16 "## AP-19", behaviours 1 and 2).
//
// A tier is mapped to a model id by configuration (AP-01 LLM_MODEL_FAST / LLM_MODEL_CAPABLE);
// no model id is written in code. The per-call limits below are not given by the specs: every
// value is (confirm). The rate and cost caps are counted per process; with several nodes the
// effective cap is the value times the node count. (confirm: a shared counter, e.g. in
// PostgreSQL, if the caps must hold across nodes)
import type { LlmConfig } from "../config/index.js";

export type Tier = "fast" | "capable";

export interface TierLimits {
  /**
   * Wall-clock limit of one call, in milliseconds: one deadline over every attempt (the SDK
   * retries) and the whole streamed body, after which the call is aborted. (confirm)
   */
  timeoutMs: number;
  /** The largest maxOutputTokens a caller may ask for. */
  maxOutputTokens: number;
}

/** (confirm: all values) */
export const TIER_LIMITS: Readonly<Record<Tier, TierLimits>> = Object.freeze({
  fast: Object.freeze({ timeoutMs: 60_000, maxOutputTokens: 4_096 }),
  capable: Object.freeze({ timeoutMs: 300_000, maxOutputTokens: 32_000 }),
});

/** Caps across all tiers. (confirm: all values) */
export const CAPS = Object.freeze({
  /** Calls one user may start per minute. */
  perUserCallsPerMinute: 20,
  /** Calls the process may start per minute. */
  globalCallsPerMinute: 200,
  /** Input plus output tokens the process may spend per UTC day (the cost cap). */
  globalTokensPerDay: 5_000_000,
  /** Calls in flight at once in the process. */
  maxConcurrent: 16,
  /** SDK retries of a 408/409/429/5xx or connection failure, inside one call. */
  maxRetries: 2,
});

/** The model id of a tier; undefined when the driver is off. */
export function modelFor(config: LlmConfig, tier: Tier): string | undefined {
  return config.driver !== "off" ? config.models[tier] : undefined;
}

export type CapViolation = "user_rate" | "global_rate" | "daily_tokens" | "concurrency";

/** In-process counters for the caps. */
export class Limiter {
  readonly #userCalls = new Map<string, number[]>();
  #globalCalls: number[] = [];
  #day = "";
  #tokensToday = 0;
  #inFlight = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** Takes a slot or reports which cap is reached. Every successful acquire is followed by release(). */
  acquire(userId: string | undefined): CapViolation | null {
    const now = this.now();
    this.#rollDay(now);
    if (this.#tokensToday >= CAPS.globalTokensPerDay) return "daily_tokens";
    if (this.#inFlight >= CAPS.maxConcurrent) return "concurrency";
    const windowStart = now - 60_000;
    this.#globalCalls = this.#globalCalls.filter((at) => at > windowStart);
    if (this.#globalCalls.length >= CAPS.globalCallsPerMinute) return "global_rate";
    if (userId !== undefined) {
      const calls = (this.#userCalls.get(userId) ?? []).filter((at) => at > windowStart);
      if (calls.length >= CAPS.perUserCallsPerMinute) {
        this.#userCalls.set(userId, calls);
        return "user_rate";
      }
      calls.push(now);
      this.#userCalls.set(userId, calls);
    }
    this.#globalCalls.push(now);
    this.#inFlight += 1;
    // Users with no call in the window are dropped, so the map does not grow without bound.
    if (this.#userCalls.size > 10_000) {
      for (const [user, calls] of this.#userCalls) if (calls.every((at) => at <= windowStart)) this.#userCalls.delete(user);
    }
    return null;
  }

  release(tokens: number): void {
    this.#inFlight = Math.max(0, this.#inFlight - 1);
    this.#rollDay(this.now());
    if (Number.isFinite(tokens) && tokens > 0) this.#tokensToday += tokens;
  }

  #rollDay(now: number): void {
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== this.#day) {
      this.#day = day;
      this.#tokensToday = 0;
    }
  }
}
