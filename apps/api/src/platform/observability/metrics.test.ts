// AP-15 observability, metrics (specs/16 "## AP-15", behaviour 2): calculate latency, OTP
// send/fail, payout state counts, queue depth, error rate. Doc 20 §8: Prometheus text.
import { describe, expect, it } from "vitest";
import { metrics } from "./index.js";
import type { Metrics } from "./index.js";
import { createMetrics } from "./metrics.js";

function lines(registry: Metrics): string[] {
  return registry.render().split("\n");
}

describe("metrics", () => {
  it("exposes the five metrics the specs name, each with HELP and TYPE", () => {
    const text = createMetrics().render();
    expect(text).toContain("# TYPE calc_calculate_duration_seconds histogram");
    expect(text).toContain("# TYPE calc_otp_total counter");
    expect(text).toContain("# TYPE calc_payout_batches gauge");
    expect(text).toContain("# TYPE calc_queue_depth gauge");
    expect(text).toContain("# TYPE calc_http_requests_total counter");
    for (const name of ["calc_calculate_duration_seconds", "calc_otp_total", "calc_payout_batches", "calc_queue_depth", "calc_http_requests_total"]) {
      expect(text).toMatch(new RegExp(`^# HELP ${name} \\S`, "m"));
    }
    expect(text.endsWith("\n")).toBe(true);
  });

  it("calculate latency is a histogram in seconds with a bucket at the 150 ms target", () => {
    const registry = createMetrics();
    registry.observeCalculateLatency(0.12);
    registry.observeCalculateLatency(0.12);
    registry.observeCalculateLatency(0.4);
    const out = lines(registry);
    expect(out).toContain('calc_calculate_duration_seconds_bucket{le="0.1"} 0');
    expect(out).toContain('calc_calculate_duration_seconds_bucket{le="0.15"} 2');
    expect(out).toContain('calc_calculate_duration_seconds_bucket{le="0.5"} 3');
    expect(out).toContain('calc_calculate_duration_seconds_bucket{le="+Inf"} 3');
    expect(out).toContain("calc_calculate_duration_seconds_count 3");
    const sum = out.find((line) => line.startsWith("calc_calculate_duration_seconds_sum "));
    expect(Number(sum?.split(" ")[1])).toBeCloseTo(0.64, 10);
  });

  it("a value on a bucket bound counts in that bucket", () => {
    const registry = createMetrics();
    registry.observeCalculateLatency(0.15);
    expect(lines(registry)).toContain('calc_calculate_duration_seconds_bucket{le="0.15"} 1');
    expect(lines(registry)).toContain('calc_calculate_duration_seconds_bucket{le="0.1"} 0');
  });

  it("buckets are cumulative and end with +Inf", () => {
    const registry = createMetrics();
    for (const seconds of [0.001, 0.02, 0.07, 0.2, 3, 30]) registry.observeCalculateLatency(seconds);
    const counts = lines(registry)
      .filter((line) => line.startsWith("calc_calculate_duration_seconds_bucket"))
      .map((line) => Number(line.split(" ")[1]));
    expect(counts.length).toBeGreaterThan(2);
    expect([...counts].sort((a, b) => a - b)).toEqual(counts);
    expect(counts.at(-1)).toBe(6);
    expect(lines(registry).filter((line) => line.startsWith("calc_calculate_duration_seconds_bucket")).at(-1)).toContain('le="+Inf"');
  });

  it("counts OTPs sent, failed and throttled, each from zero", () => {
    const registry = createMetrics();
    expect(lines(registry)).toContain('calc_otp_total{outcome="sent"} 0');
    expect(lines(registry)).toContain('calc_otp_total{outcome="failed"} 0');
    expect(lines(registry)).toContain('calc_otp_total{outcome="throttled"} 0');
    registry.countOtp("sent");
    registry.countOtp("sent");
    registry.countOtp("failed");
    expect(lines(registry)).toContain('calc_otp_total{outcome="sent"} 2');
    expect(lines(registry)).toContain('calc_otp_total{outcome="failed"} 1');
    expect(lines(registry)).toContain('calc_otp_total{outcome="throttled"} 0');
  });

  it("payout state counts replace the previous set", () => {
    const registry = createMetrics();
    registry.setPayoutStateCounts({ draft: 2, approved: 1 });
    expect(lines(registry)).toContain('calc_payout_batches{state="draft"} 2');
    expect(lines(registry)).toContain('calc_payout_batches{state="approved"} 1');
    registry.setPayoutStateCounts({ approved: 0, paid: 3 });
    const out = lines(registry);
    expect(out).toContain('calc_payout_batches{state="approved"} 0');
    expect(out).toContain('calc_payout_batches{state="paid"} 3');
    expect(out.some((line) => line.includes('state="draft"'))).toBe(false);
  });

  it("queue depth is a gauge per queue: the last value stands", () => {
    const registry = createMetrics();
    registry.setQueueDepth("default", 7);
    registry.setQueueDepth("render", 2);
    registry.setQueueDepth("default", 0);
    expect(lines(registry)).toContain('calc_queue_depth{queue="default"} 0');
    expect(lines(registry)).toContain('calc_queue_depth{queue="render"} 2');
  });

  it("counts requests by route group and status class, so an error rate can be derived", () => {
    const registry = createMetrics();
    registry.countRequest("quotes", 200);
    registry.countRequest("quotes", 201);
    registry.countRequest("quotes", 422);
    registry.countRequest("quotes", 500);
    registry.countRequest("auth", 503);
    const out = lines(registry);
    expect(out).toContain('calc_http_requests_total{route_group="quotes",status_class="2xx"} 2');
    expect(out).toContain('calc_http_requests_total{route_group="quotes",status_class="4xx"} 1');
    expect(out).toContain('calc_http_requests_total{route_group="quotes",status_class="5xx"} 1');
    expect(out).toContain('calc_http_requests_total{route_group="auth",status_class="5xx"} 1');
  });

  it("escapes label values", () => {
    const registry = createMetrics();
    registry.setQueueDepth('a"b\\c\nd', 1);
    expect(lines(registry)).toContain('calc_queue_depth{queue="a\\"b\\\\c\\nd"} 1');
  });

  it("ignores a value that is not a usable number instead of throwing", () => {
    const registry = createMetrics();
    expect(() => {
      registry.observeCalculateLatency(Number.NaN);
      registry.observeCalculateLatency(-1);
      registry.observeCalculateLatency(Number.POSITIVE_INFINITY);
      registry.setQueueDepth("default", Number.NaN);
      registry.setQueueDepth("render", -3);
      registry.setPayoutStateCounts({ draft: Number.NaN, paid: 1 });
      registry.countRequest("quotes", Number.NaN);
      registry.countRequest("quotes", 99);
      registry.countRequest("quotes", 600);
    }).not.toThrow();
    const out = lines(registry);
    expect(out).toContain("calc_calculate_duration_seconds_count 0");
    expect(out.some((line) => line.startsWith("calc_queue_depth{"))).toBe(false);
    expect(out).toContain('calc_payout_batches{state="paid"} 1');
    expect(out.some((line) => line.includes('state="draft"'))).toBe(false);
    expect(out.some((line) => line.startsWith("calc_http_requests_total{"))).toBe(false);
  });

  it("two registries do not share state; the exported one is a registry", () => {
    const first = createMetrics();
    const second = createMetrics();
    first.countOtp("sent");
    expect(lines(second)).toContain('calc_otp_total{outcome="sent"} 0');
    expect(metrics.render()).toContain("# TYPE calc_otp_total counter");
  });
});
