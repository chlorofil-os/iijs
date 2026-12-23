/** IAM-08 totp-recovery, the recovery codes: ten of 50 random bits, shown once as `XXXXX-XXXXX`. */
import { randomBytes } from "node:crypto";

const RECOVERY_CODE_COUNT = 10;
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function newRecoveryCode(): string {
  const text = [...randomBytes(10)].map((byte) => ALPHABET[byte & 31]).join("");
  return `${text.slice(0, 5)}-${text.slice(5)}`;
}

export function newRecoveryCodes(): string[] {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODE_COUNT) codes.add(newRecoveryCode());
  return [...codes];
}

/** The typed form without separators and case, with the letters the alphabet leaves out read as digits. */
export function normaliseRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}
