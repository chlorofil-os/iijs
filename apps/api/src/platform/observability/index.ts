// AP-15 observability: one logging, metrics and tracing setup with PII masking
// (specs/16 "## AP-15"). Public interface: `logger`, `metrics`, `tracer`, routes `/healthz` and
// `/readyz`. Other units import from here only.
import { trace } from "@opentelemetry/api";
import type { Tracer } from "@opentelemetry/api";
import { buildHealthRoutes } from "./health.js";
import type { HealthRoute, ReadinessCheck } from "./health.js";
import { logger } from "./logger.js";

export { logger } from "./logger.js";
export type { Logger } from "./logger.js";
export { mask, maskText } from "./mask.js";
export type { Fields } from "./mask.js";
export { metrics } from "./metrics.js";
export type { Metrics, OtpOutcome } from "./metrics.js";
export type { HealthResponse, HealthRoute, ReadinessCheck } from "./health.js";

/**
 * Traces via OpenTelemetry (behaviour 3). This is the API tracer: spans are no-ops until a
 * tracer provider with the OTLP exporter is registered, which is the "off" of the S profile
 * (doc 20 §8). (confirm: the tracer name; and who registers the provider for the M and L
 * profiles: AP-01 `Config` has no telemetry settings yet)
 */
export const tracer: Tracer = trace.getTracer("calc-v2-api");

/** The routes `GET /healthz` and `GET /readyz`; failures of a check are logged by `logger`. */
export function healthRoutes(checks: readonly ReadinessCheck[]): HealthRoute[] {
  return buildHealthRoutes(checks, logger);
}
