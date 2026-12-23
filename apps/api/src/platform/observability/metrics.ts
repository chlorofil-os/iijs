// AP-15 observability, metrics (specs/16 "## AP-15", behaviour 2): the metrics the specs name
// (calculate latency, OTP send/fail, payout state counts, queue depth, error rate) in Prometheus
// text (doc 20 §1, §8). The alert rules on error rate, latency and queue depth are deployment
// configuration (OPS-09, `deploy/telemetry/`), not code.
//
// The specs name the metrics, not their identifiers, labels or buckets: those are (confirm).
// The unit that owns a figure reports it here; this unit reads no table and no queue.

export type OtpOutcome = "sent" | "failed" | "throttled";

export interface Metrics {
  /** One `calculate` call, in seconds. */
  observeCalculateLatency(seconds: number): void;
  countOtp(outcome: OtpOutcome): void;
  /** The number of payout batches in each state; replaces the previous set. */
  setPayoutStateCounts(counts: Readonly<Record<string, number>>): void;
  setQueueDepth(queue: string, depth: number): void;
  /** One job that exhausted its retries (or failed validation) and moved to its dead-letter queue (AP-08). */
  countDeadLetter(queue: string): void;
  /** One answered request; the error rate is the share of the `5xx` class. */
  countRequest(routeGroup: string, status: number): void;
  /** The Prometheus text exposition of every metric. */
  render(): string;
}

// Upper bounds in seconds, with one at the 150 ms p95 target of doc 06 §11. (confirm)
const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1, 2.5, 5, 10] as const;

const OTP_OUTCOMES: readonly OtpOutcome[] = ["sent", "failed", "throttled"];

function isCount(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function label(value: string): string {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export function createMetrics(): Metrics {
  const latencyBuckets: number[] = LATENCY_BUCKETS.map(() => 0); // not cumulative; summed in render
  let latencyCount = 0;
  let latencySum = 0;
  const otp = new Map<OtpOutcome, number>(OTP_OUTCOMES.map((outcome) => [outcome, 0]));
  let payoutStates = new Map<string, number>();
  const queueDepth = new Map<string, number>();
  const deadLetters = new Map<string, number>();
  // route group → status class → count
  const requests = new Map<string, Map<string, number>>();

  return {
    observeCalculateLatency(seconds) {
      if (!isCount(seconds)) return;
      latencyCount += 1;
      latencySum += seconds;
      const index = LATENCY_BUCKETS.findIndex((bound) => seconds <= bound);
      if (index !== -1) latencyBuckets[index] = (latencyBuckets[index] ?? 0) + 1;
    },

    countOtp(outcome) {
      const current = otp.get(outcome);
      if (current !== undefined) otp.set(outcome, current + 1);
    },

    setPayoutStateCounts(counts) {
      const next = new Map<string, number>();
      for (const [state, count] of Object.entries(counts)) {
        if (isCount(count)) next.set(state, count);
      }
      payoutStates = next;
    },

    setQueueDepth(queue, depth) {
      if (isCount(depth)) queueDepth.set(queue, depth);
    },

    countDeadLetter(queue) {
      deadLetters.set(queue, (deadLetters.get(queue) ?? 0) + 1);
    },

    countRequest(routeGroup, status) {
      if (!Number.isInteger(status) || status < 100 || status > 599) return;
      const statusClass = `${Math.floor(status / 100)}xx`;
      let group = requests.get(routeGroup);
      if (group === undefined) {
        group = new Map<string, number>();
        requests.set(routeGroup, group);
      }
      group.set(statusClass, (group.get(statusClass) ?? 0) + 1);
    },

    render() {
      const out: string[] = [];

      out.push("# HELP calc_calculate_duration_seconds Duration of a premium calculation.");
      out.push("# TYPE calc_calculate_duration_seconds histogram");
      let cumulative = 0;
      LATENCY_BUCKETS.forEach((bound, index) => {
        cumulative += latencyBuckets[index] ?? 0;
        out.push(`calc_calculate_duration_seconds_bucket{le="${bound}"} ${cumulative}`);
      });
      out.push(`calc_calculate_duration_seconds_bucket{le="+Inf"} ${latencyCount}`);
      out.push(`calc_calculate_duration_seconds_sum ${latencySum}`);
      out.push(`calc_calculate_duration_seconds_count ${latencyCount}`);

      out.push("# HELP calc_otp_total OTP sends by outcome.");
      out.push("# TYPE calc_otp_total counter");
      for (const [outcome, count] of otp) out.push(`calc_otp_total{outcome="${outcome}"} ${count}`);

      out.push("# HELP calc_payout_batches Payout batches in each state.");
      out.push("# TYPE calc_payout_batches gauge");
      for (const [state, count] of payoutStates) out.push(`calc_payout_batches{state="${label(state)}"} ${count}`);

      out.push("# HELP calc_queue_depth Jobs waiting in each queue.");
      out.push("# TYPE calc_queue_depth gauge");
      for (const [queue, depth] of queueDepth) out.push(`calc_queue_depth{queue="${label(queue)}"} ${depth}`);

      // An alert on any increase of this counter is the "alert metric" of AP-08 behaviour 3. (confirm: name)
      out.push("# HELP calc_jobs_dead_lettered_total Jobs moved to a dead-letter queue, by source queue.");
      out.push("# TYPE calc_jobs_dead_lettered_total counter");
      for (const [queue, count] of deadLetters) out.push(`calc_jobs_dead_lettered_total{queue="${label(queue)}"} ${count}`);

      out.push("# HELP calc_http_requests_total Answered requests by route group and status class.");
      out.push("# TYPE calc_http_requests_total counter");
      for (const [routeGroup, group] of requests) {
        for (const [statusClass, count] of group) {
          out.push(`calc_http_requests_total{route_group="${label(routeGroup)}",status_class="${statusClass}"} ${count}`);
        }
      }

      return `${out.join("\n")}\n`;
    },
  };
}

/** The process registry. */
export const metrics: Metrics = createMetrics();
