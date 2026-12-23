// Deliberate deep import: the check must fail on the next line.
import { alpha } from "../alpha/internal.js";

export const beta = alpha;
