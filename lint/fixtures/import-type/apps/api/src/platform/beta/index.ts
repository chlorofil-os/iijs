// Deep import through an import type: the check must fail on the next line.
export type Beta = import("../alpha/internal.js").Inner;
