// CC-09 step 17 `gst` (specs/15 "## CC-09"; doc 03 §4 step 16, §5): a tax group per line, GST per group.
import { computeTax, resolveTaxRule } from "../../tax/index.js";
import type { TaxableLine } from "../../tax/index.js";
import type { Step } from "../step.js";

export const gst: Step = {
  code: "gst",
  applies: () => true,
  run(c) {
    const taxable: TaxableLine[] = [];
    c.lines = c.lines.map((line) => {
      const rule = resolveTaxRule(c.card, c.capability.cls, line.code);
      taxable.push({ amount: line.amount, tax_group: rule.group, tax_rate: rule.rate });
      return Object.freeze({ ...line, tax_group: rule.group });
    });
    c.tax = computeTax(taxable, c.policy);
  },
};
