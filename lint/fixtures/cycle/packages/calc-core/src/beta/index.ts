// Deliberate cycle: beta -> alpha -> beta.
import { alpha } from "../alpha/index.js";

export const beta = (): unknown => alpha;
