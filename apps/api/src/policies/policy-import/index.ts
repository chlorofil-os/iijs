/**
 * POL-03 policy-import (specs/18 "## POL-03"): books an insurer's file row by row through the rules of a single booking. Each row
 * is its own transaction, so a bad one costs nothing else, and a file sent twice books nothing twice. A dry run makes the same
 * bookings and rolls each back, so what it reports is what would happen.
 *
 * The rows are read from the upload at once and kept as a private object only until the job is done, since they name people; the
 * queue carries the id alone. The result says row, field and reason and is removed after 30 days.
 */
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { sql } from "kysely";
import { z } from "zod";
import { resolveInsurerAlias } from "../../catalog/catalog/index.js";
import type { Partners } from "../../partners/partners/index.js";
import { audit, wasAudited } from "../../platform/audit/index.js";
import { accessFor, actorOf, principalOf, requireModule, type Principal } from "../../platform/authz/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Database } from "../../platform/db/index.js";
import type { Documents } from "../../platform/documents/index.js";
import { problem, ProblemError, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { deadLetterOf, type JobContext, type Jobs } from "../../platform/jobs/index.js";
import type { Storage } from "../../platform/storage/index.js";
import { readRows, tableFile, TabularFormatError, type TabularRow } from "../../platform/tabular/index.js";
import type { Booking, BookingRulesInForce } from "../booking/index.js";
import { mapHeaders, mapRow, type RowError, TEMPLATE_HEADERS } from "./mapping.js";

const MAX_ROWS = 5000;
const KEEP_RESULT_DAYS = 30;
const ROLL_BACK = Symbol("dry run");
const jobSchema = z.object({ importId: z.uuid(), dryRun: z.boolean(), requestedBy: z.uuid() }).strict();
type ImportJob = z.output<typeof jobSchema>;

export interface ImportResult {
  dry_run: boolean;
  total_count: number;
  booked_count: number;
  already_present_count: number;
  failed_count: number;
  errors: RowError[];
}

/** The database refused the content of a row, as opposed to being out of reach. */
const isRefusedValue = (error: unknown): boolean => error instanceof DbConstraintError || /^22/.test(String((error as { code?: unknown } | null)?.code ?? ""));

export interface PolicyImportDeps {
  db: Database;
  jobs: Jobs;
  storage: Storage;
  documents: Documents;
  booking: Booking;
  partners: Partners;
  rulesInForce: () => Promise<BookingRulesInForce>;
}

export function createPolicyImport({ db, jobs, storage, documents, booking, partners, rulesInForce }: PolicyImportDeps) {
  const rowsKey = (id: string): string => `imports/${id}`;
  const resultKey = (id: string): string => `import-results/${id}`;
  const put = (key: string, value: unknown): Promise<unknown> => {
    const bytes = Buffer.from(JSON.stringify(value));
    return storage.store.put(key, Readable.from([bytes]), { mediaType: "application/json", sizeBytes: bytes.length, sha256: storage.sha256(bytes) });
  };
  const get = async <T>(key: string): Promise<T> => JSON.parse((await buffer(await storage.store.get(key))).toString("utf8")) as T;

  const cleanup = jobs.defineQueue<{ importId: string }>({
    name: "policies.import-cleanup", schema: z.object({ importId: z.uuid() }).strict(), retryLimit: 5, retryBackoff: true, deadLetter: deadLetterOf("policies.import-cleanup"),
    async handler({ importId }) {
      await storage.store.delete(rowsKey(importId));
      await storage.store.delete(resultKey(importId));
    },
  });

  async function bookRow(ctx: JobContext, row: TabularRow, columns: Map<string, string>, job: ImportJob, rules: BookingRulesInForce, seen: Set<string>): Promise<RowError[] | "present" | "booked"> {
    const mapped = mapRow(row.rowNumber, row.cells, columns);
    if (!mapped.ok) return mapped.errors;
    const { partnerCode, insurer: insurerWord, booking: input } = mapped.value;
    const fail = (field: string, message: string): RowError[] => [{ row: row.rowNumber, field, message }];
    const actor = { userId: job.requestedBy, roles: ["operations"] } as unknown as Principal;
    let outcome: RowError[] | "present" | "booked" = "booked";
    try {
      await ctx.withTransaction(async (trx) => {
        const partner = await partners.findByCode(trx, partnerCode);
        const insurer = await resolveInsurerAlias(trx, insurerWord);
        if (partner === undefined) outcome = fail("partner_code", `Unknown partner "${partnerCode}"`);
        else if (insurer === null) outcome = fail("insurer", `Unknown insurer "${insurerWord}"`);
        if (outcome !== "booked" || partner === undefined || insurer === null) return;
        const number = `${insurer.insurerId}:${input.insurer_policy_number}`;
        if (seen.has(number)) {
          outcome = fail("insurer_policy_number", "Appears twice in this file");
          return;
        }
        seen.add(number);
        const booked = await booking.bookPolicy(trx, actor, { ...input, partner_id: partner.partnerId, insurer_id: insurer.insurerId }, rules);
        if (!booked.ok) outcome = fail("insurer_policy_number", "Already booked by another partner");
        else if (job.dryRun) await sql`set constraints all immediate`.execute(trx);
        if (job.dryRun) throw ROLL_BACK;
        if (booked.ok) await audit(trx, { action: "policy_imported", entityType: "policy_import_row", entityId: `${job.importId}:${String(row.rowNumber)}`, metadata: { policy_id: booked.policyId } });
      });
    } catch (error) {
      if (error === ROLL_BACK) return outcome;
      if (isRefusedValue(error)) return fail("row", "Holds a value that cannot be stored");
      if (!(error instanceof ProblemError)) throw error;
      if (error.code === "duplicate_policy_number") {
        const own = await ctx.withTransaction((trx) => wasAudited(trx, "policy_imported", "policy_import_row", `${job.importId}:${String(row.rowNumber)}`));
        return own ? "booked" : "present";
      }
      const named = Object.entries(error.errors ?? {}).flatMap(([field, messages]) => messages.map((message) => ({ row: row.rowNumber, field: field.split(".").at(-1) ?? field, message })));
      return named.length > 0 ? named : fail("row", error.code === "booking_not_allowed" ? "The partner is not active" : (error.detail ?? error.code));
    }
    return outcome;
  }

  const queue = jobs.defineQueue<ImportJob>({
    name: "policies.import", schema: jobSchema, retryLimit: 2, retryBackoff: true, exclusive: true, deadLetter: deadLetterOf("policies.import"),
    async handler(job, ctx) {
      const rows = await get<TabularRow[]>(rowsKey(job.importId));
      const { columns } = mapHeaders(Object.keys(rows[0]?.cells ?? {}));
      const rules = await rulesInForce();
      const result: ImportResult = { dry_run: job.dryRun, total_count: rows.length, booked_count: 0, already_present_count: 0, failed_count: 0, errors: [] };
      const seen = new Set<string>();
      for (const row of rows) {
        const outcome = await bookRow(ctx, row, columns, job, rules, seen);
        if (outcome === "booked") result.booked_count += 1;
        else if (outcome === "present") result.already_present_count += 1;
        else {
          result.failed_count += 1;
          result.errors.push(...outcome);
        }
      }
      await put(resultKey(job.importId), result);
      await ctx.withTransaction(async (trx) => {
        const { errors: _errors, ...counts } = result;
        await audit(trx, { action: "policies_imported", entityType: "policy_import", entityId: job.importId, metadata: { ...counts, requested_by_user_id: job.requestedBy } });
      });
      await storage.store.delete(rowsKey(job.importId));
    },
  });

  function checkHeaders(headers: string[]): void {
    const { unknown, missing } = mapHeaders(headers);
    const errors = [...missing.map((field) => `Missing column: ${field.replaceAll("_", " ")}`), ...unknown.map((header) => `Unknown column: ${header}`)];
    if (errors.length > 0) throw problem("validation_failed", { errors: { file: errors } });
  }

  async function readUpload(fileName: string | undefined, bytes: Uint8Array): Promise<TabularRow[]> {
    const format = bytes[0] === 0x50 && bytes[1] === 0x4b ? "xlsx" : "csv";
    const rows: TabularRow[] = [];
    try {
      for await (const row of readRows(Readable.from([Buffer.from(bytes)]), format)) {
        if (Object.values(row.cells).every((value) => value.trim() === "")) continue;
        if (rows.length === 0) checkHeaders(Object.keys(row.cells));
        rows.push(row);
        if (rows.length > MAX_ROWS) throw problem("validation_failed", { errors: { file: [`Has more than ${String(MAX_ROWS)} rows. Split it.`] } });
      }
    } catch (error) {
      if (error instanceof TabularFormatError) throw problem("validation_failed", { errors: { file: [error.message] } });
      if (error instanceof ProblemError) throw error;
      throw problem("validation_failed", { errors: { file: [`${fileName ?? "The file"} is not a readable CSV or XLSX file`] } });
    }
    if (rows.length === 0) throw problem("validation_failed", { errors: { file: ["Has no rows"] } });
    return rows;
  }

  const routes: Route[] = [
    route({ method: "GET", path: "/policies/import", access: accessFor("GET", "/policies/import"),
      handler: async ({ reply }) => {
        const file = await tableFile("csv", TEMPLATE_HEADERS.map((header) => ({ key: header, header })), []);
        void reply.type(file.mediaType).header("Content-Disposition", 'attachment; filename="Policies template.csv"');
        return file.bytes;
      } }),
    route({ method: "POST", path: "/policies/import", access: accessFor("POST", "/policies/import"), query: z.object({ dry_run: z.enum(["true", "false"]).default("true") }),
      handler: async ({ request, query, reply }) => {
        const principal = principalOf(request);
        await db.withTransaction(actorOf(request), (trx) => requireModule(trx, "policies"));
        const upload = await documents.readUpload(request);
        const rows = await readUpload(upload.fileName, upload.bytes);
        const importId = randomUUID();
        await put(rowsKey(importId), rows);
        await db.withTransaction(actorOf(request), async (trx) => {
          await jobs.enqueue(trx, queue, { importId, dryRun: query.dry_run === "true", requestedBy: principal.userId }, { singletonKey: importId });
          await jobs.enqueue(trx, cleanup, { importId }, { startAfter: new Date(Date.now() + KEEP_RESULT_DAYS * 86_400_000) });
        });
        void reply.code(202);
        return { job_id: importId, rows: rows.length };
      } }),
    route({ method: "GET", path: "/import-jobs/:id", access: accessFor("GET", "/import-jobs/:id"),
      handler: async ({ request, params, reply }) => {
        const id = z.uuid().safeParse(params["id"]);
        if (!id.success || !principalOf(request).roles.some((role) => role === "operations" || role === "super_admin")) throw problem("not_found");
        const state = await db.withTransaction(actorOf(request), (trx) => jobs.latestState(trx, queue, id.data));
        if (state === null) throw problem("not_found");
        void reply.header("Cache-Control", "private, no-store");
        return state === "completed" ? { state, result: await get<ImportResult>(resultKey(id.data)) } : { state };
      } }),
  ];
  return { queue, cleanup, routes };
}
