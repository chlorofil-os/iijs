// OPS-07 in AP-01: the boot-time validation table of driver combinations (doc 20 §4, §13).
// A deployment profile (deploy/profiles/{s,m,l}.env.example) is a set of driver choices; a
// combination listed here is unsafe in the named environments and the server refuses to start.
// Only the combinations doc 20 §4 names are here. (confirm: whether more belong, for example the
// console OTP and mail drivers in production, which the one-host install of OPS-05 starts with.)
import { statSync } from "node:fs";
import type { Config, ConfigIssue, EnvKey, ParsedEnv } from "./schema.js";

interface DriverRule {
  /** The key the refusal names. */
  key: EnvKey;
  /** The environments in which the combination is refused. */
  refusedIn: readonly Config["env"][];
  /** A fixed text; it never holds a value. */
  reason: string;
  /** True when the parsed environment holds the unsafe combination. */
  unsafe(parsed: ParsedEnv): boolean;
}

/**
 * Others (neither the owner nor the group) can read the file. A file that cannot be examined is
 * not refused here: doc 20 §6 has the operations that need the key refuse while it is unavailable,
 * and AP-06 does so. (confirm: only the "others" read bit counts as world-readable)
 */
function worldReadable(path: string): boolean {
  try {
    return (statSync(path).mode & 0o004) !== 0;
  } catch {
    return false;
  }
}

const RULES: DriverRule[] = [
  {
    // Scan driver `none` is CLAMD_ADDRESS unset: AP-01 has no SCAN_DRIVER key, the scanner is
    // chosen by its address (AP-10). (confirm: no separate SCAN_DRIVER key)
    key: "CLAMD_ADDRESS",
    refusedIn: ["production"],
    reason: "must be set in production: uploads are never left unscanned",
    unsafe: (parsed) => parsed.scanner === false,
  },
  {
    key: "KEY_REF",
    refusedIn: ["production"],
    reason: "the key file must not be readable by others in production",
    unsafe: (parsed) => parsed.kek?.driver === "file" && worldReadable(parsed.kek.keyRef),
  },
];

const DRIVER_RULES: readonly Readonly<DriverRule>[] = Object.freeze(RULES.map((rule) => Object.freeze(rule)));

/** The rules the parsed environment breaks. Nothing is checked while NODE_ENV itself is rejected. */
export function driverIssues(parsed: ParsedEnv): ConfigIssue[] {
  const env = parsed.env;
  if (env === undefined) return [];
  return DRIVER_RULES
    .filter((rule) => rule.refusedIn.includes(env) && rule.unsafe(parsed))
    .map((rule) => ({ key: rule.key, reason: rule.reason }));
}
