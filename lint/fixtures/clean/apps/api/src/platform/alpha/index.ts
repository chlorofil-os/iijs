import { alpha as core } from "@calc-v2/calc-core";
import type { Id } from "@calc-v2/domain-types";
import type { DB } from "../../db/types.js";
import { helper } from "./helper.js";

export const alpha: Id = core + helper;
export type Tables = DB["tables"];
