// AP-15 observability, logger (specs/16 "## AP-15", behaviour 1): structured JSON logs, one
// object per line on stdout (doc 20 §8), every field and the message masked (mask.ts).
// The caller binds `request_id`, actor kind and user id with child(); never a name or a contact.
// Retention of security logs (behaviour 5) is a deployment setting (OPS-05), not code.
import { isSpanContextValid, trace } from "@opentelemetry/api";
import { mask, maskText } from "./mask.js";
import type { Fields } from "./mask.js";

export interface Logger {
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
  child(fields: Fields): Logger;
}

/** Where a line goes, what time it is and which trace is active. */
export interface LoggerOptions {
  write(line: string): void;
  now(): Date;
  traceId(): string | undefined;
}

type Level = "info" | "warn" | "error";

// Set by the logger itself; a field of the same name is dropped. (confirm: the specs name the
// content of a line, not its key names: `time`, `level`, `msg`, `trace_id`)
const RESERVED = ["time", "level", "msg", "trace_id"] as const;

function build(options: LoggerOptions, bound: Fields): Logger {
  // Logging has no errors (LLD): a line that cannot be built is written without its fields, a
  // line that cannot be written is lost.
  function emit(level: Level, msg: string, fields: Fields | undefined): void {
    try {
      const time = options.now().toISOString();
      let line: string;
      try {
        const merged: Fields = { ...bound, ...(fields === undefined ? {} : mask(fields)) };
        for (const key of RESERVED) delete merged[key];
        let traceId: string | undefined;
        try {
          traceId = options.traceId();
        } catch {
          traceId = undefined;
        }
        line = JSON.stringify({ time, level, msg: maskText(String(msg)), ...merged, ...(traceId === undefined ? {} : { trace_id: traceId }) });
      } catch {
        line = JSON.stringify({ time, level, msg: "[unserialisable]" });
      }
      options.write(`${line}\n`);
    } catch {
      // Nothing to do: the log is the place where failures are reported.
    }
  }

  return {
    info: (msg, fields) => emit("info", msg, fields),
    warn: (msg, fields) => emit("warn", msg, fields),
    error: (msg, fields) => emit("error", msg, fields),
    child: (fields) => build(options, { ...bound, ...mask(fields) }),
  };
}

export function createLogger(options: LoggerOptions): Logger {
  return build(options, {});
}

/** The trace id of the active OpenTelemetry span; none when tracing is off (doc 20 §8). */
function activeTraceId(): string | undefined {
  const context = trace.getActiveSpan()?.spanContext();
  return context !== undefined && isSpanContextValid(context) ? context.traceId : undefined;
}

/** The process logger: masked JSON lines on stdout. */
export const logger: Logger = createLogger({
  write: (line) => {
    process.stdout.write(line);
  },
  now: () => new Date(),
  traceId: activeTraceId,
});
