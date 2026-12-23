// AP-00 command line (specs/16 "## AP-00"): `node dist/main.js --role web|worker`.
// Loads the AP-01 config (fail fast on a failed boot check), builds the server of the role and
// runs it until SIGTERM / SIGINT, then drains and exits.
import { loadConfig } from "./platform/config/index.js";
import { logger } from "./platform/observability/index.js";
import { buildServer } from "./server.js";
import type { ProcessRole } from "./server.js";

function roleOf(argv: readonly string[]): ProcessRole {
  const index = argv.findIndex((arg) => arg === "--role" || arg.startsWith("--role="));
  if (index === -1) return "web";
  const arg = argv[index] ?? "";
  const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[index + 1];
  if (value === "web" || value === "worker") return value;
  throw new Error(`--role must be web or worker`);
}

async function main(): Promise<void> {
  const role = roleOf(process.argv.slice(2));
  const config = loadConfig(process.env);
  // (confirm) No KMS client is passed: the specs name no KMS product, so KEY_DRIVER kms and
  // kms-public-key (profiles M and L) refuse to start here until one is wired (PlatformOptions.kms).
  const server = await buildServer(config, role);

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info("api stopping", { signal });
    server.stop().then(
      () => process.exit(0),
      (err: unknown) => {
        logger.error("api stop failed", { err });
        process.exit(1);
      },
    );
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  await server.start();
}

main().catch((err: unknown) => {
  // A wiring or config error aborts start-up with a logged cause (ConfigError names keys only).
  logger.error("api start failed", { err });
  process.exit(1);
});
