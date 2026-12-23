// One unit in two folders (doc 14 §7 "Source layout"): app/quoting and app/types/quoting.
import { alpha } from "@calc-v2/calc-core";
import { StrictMode } from "react";
import { host } from "../host/index.js";
import { quoteType } from "../types/quoting/quote.js";

export const Quoting = () => <StrictMode>{[alpha, host, quoteType].join(" ")}</StrictMode>;
