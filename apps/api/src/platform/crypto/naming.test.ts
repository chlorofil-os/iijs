// AP-06 crypto (specs/16 "## AP-06", LLD tests): naming test. Only `*_hash` and `*_encrypted`
// columns carry the outputs of sha256/hmac and encryptField (doc 05 §0; 0001 "Secret columns end
// in _hash or _encrypted and nothing else does"). Two static checks:
//  1. the migrations: every `*_encrypted` column is bytea, every `*_hash` column is text, and no
//     other bytea column exists but the WebAuthn values that come from the authenticator;
//  2. the source: a snake_case column key written with a crypto output ends in _hash/_encrypted.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const MIGRATIONS = new URL("../../../db/migrations/", import.meta.url);
const SRC = new URL("../../", import.meta.url);

/**
 * bytea columns that hold no AP-06 output: the WebAuthn user handle, credential id and public
 * key (iam.users, iam.passkeys) are not secrets and are not hashed or encrypted by this unit.
 */
const NON_SECRET_BYTEA = new Set(["webauthn_handle", "credential_id", "public_key"]);

const NOT_A_COLUMN = new Set(["constraint", "primary", "unique", "check", "foreign", "exclude", "like"]);

interface Column {
  file: string;
  name: string;
  type: string;
}

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "");
}

function columns(): Column[] {
  const found: Column[] = [];
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    const sql = stripComments(readFileSync(new URL(file, MIGRATIONS), "utf8"));
    for (const table of sql.matchAll(/create table\s+[a-z_.]+\s*\(([\s\S]*?)\n\);/gi)) {
      for (const line of (table[1] ?? "").split("\n")) {
        const match = /^\s*([a-z][a-z0-9_]*)\s+([a-z]+)/i.exec(line);
        if (match === null) continue;
        const name = match[1]!.toLowerCase();
        if (NOT_A_COLUMN.has(name)) continue;
        found.push({ file, name, type: match[2]!.toLowerCase() });
      }
    }
    for (const added of sql.matchAll(/add column\s+(?:if not exists\s+)?([a-z][a-z0-9_]*)\s+([a-z]+)/gi)) {
      found.push({ file, name: added[1]!.toLowerCase(), type: added[2]!.toLowerCase() });
    }
  }
  return found;
}

function sourceFiles(dir: URL): URL[] {
  const files: URL[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) files.push(...sourceFiles(new URL(`${entry.name}/`, dir)));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push(new URL(entry.name, dir));
  }
  return files;
}

describe("naming: only *_hash/*_encrypted columns carry outputs", () => {
  const all = columns();

  it("finds the known secret columns (the scan is not empty)", () => {
    const names = new Set(all.map((c) => c.name));
    for (const known of ["pan_encrypted", "pan_hash", "bank_account_encrypted", "token_hash", "target_hash", "secret_encrypted", "code_hash"]) {
      expect(names.has(known), known).toBe(true);
    }
  });

  it("every *_encrypted column is bytea", () => {
    const wrong = all.filter((c) => c.name.endsWith("_encrypted") && c.type !== "bytea");
    expect(wrong).toEqual([]);
  });

  it("every *_hash column is text", () => {
    const wrong = all.filter((c) => c.name.endsWith("_hash") && c.type !== "text");
    expect(wrong).toEqual([]);
  });

  it("no other bytea column exists, so no ciphertext sits in a column not named *_encrypted", () => {
    const wrong = all.filter((c) => c.type === "bytea" && !c.name.endsWith("_encrypted") && !NON_SECRET_BYTEA.has(c.name));
    expect(wrong).toEqual([]);
  });

  it("a column written with sha256, hmac or encryptField in the source is named *_hash or *_encrypted", () => {
    const write = /\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*:\s*(?:await\s+)?(?:[A-Za-z_$][\w$]*\.)*(sha256|hmac|encryptField)\(/g;
    const wrong: string[] = [];
    let writes = 0;
    for (const file of sourceFiles(SRC)) {
      if (file.pathname.includes("/platform/crypto/")) continue;
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(write)) {
        writes += 1;
        const column = match[1]!;
        const expected = match[2] === "encryptField" ? "_encrypted" : "_hash";
        if (!column.endsWith(expected)) wrong.push(`${file.pathname.slice(SRC.pathname.length)}: ${column} <- ${match[2]}`);
      }
    }
    expect(writes).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
  });
});
