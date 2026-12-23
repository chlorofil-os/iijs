// Deliberate cycle: alpha -> beta -> alpha.
import { beta } from "../beta/index.js";

export const alpha = (): unknown => beta;
