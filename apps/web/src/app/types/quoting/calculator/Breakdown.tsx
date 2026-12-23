// WEB-05 quoting (specs/19 "## WEB-05" behaviour 9; quote-flow-rules §5; doc 07 §3 item 6): the
// result. Lines are grouped by the disclosure sections of the guideline in force, in its order,
// each with its total; lines outside every section (loading) follow; then net premium, GST by group,
// the rounding adjustment (the `round_off` line, which adjusts the payable total and belongs to no
// premium section) as a signed amount, and the final premium. Charges carry "(+)", deductions "(-)";
// amounts are rupees with Indian grouping and two decimals. Every line used in a total is shown, so
// they add up. A quote saved before engine 2.2.0 has its round-off inside a section; it stays there.
import { fill, labelText } from "../../../schema-form";
import { t } from "../../../strings";
import { amountText, gstLabel } from "../quote/summarize";
import type { Snapshot, SnapshotLine } from "../quote/data";

/** Lines shown without a sign: the base figures the others add to or take from. */
const UNSIGNED: ReadonlySet<string> = new Set(["basic_od", "basic_third_party"]);

function lineLabel(line: SnapshotLine): string {
  const label = labelText(`line.${line.code}`, line.label);
  if (UNSIGNED.has(line.code)) return label;
  return `${line.amount.startsWith("-") ? "(-)" : "(+)"} ${label}`;
}

/** The line code of the rounding adjustment (calc-core `ROUND_OFF`). */
const ROUND_OFF = "round_off";

const abs = (amount: string): string => (amount.startsWith("-") ? amount.slice(1) : amount);

/** `−₹0.08` / `+₹0.40`: the sign shown, with a true minus sign. */
const signedText = (amount: string): string => `${amount.startsWith("-") ? "\u2212" : "+"}${amountText(abs(amount))}`;

function Row({ label, amount, strong, note, signed }: {
  label: string; amount: string; strong?: boolean; note?: string; signed?: boolean;
}) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-1 ${strong === true ? "font-semibold" : ""}`}>
      <dt className="min-w-0">
        {label}
        {note === undefined ? null : <span className="ml-1 text-xs text-chlorofil-warning">{note}</span>}
      </dt>
      <dd className="shrink-0 tabular-nums">{signed === true ? signedText(amount) : amountText(abs(amount))}</dd>
    </div>
  );
}

export interface BreakdownProps {
  readonly snapshot: Snapshot;
}

export function Breakdown({ snapshot }: BreakdownProps) {
  const { totals, lines } = snapshot;
  const sections = [...totals.disclosure_sections].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const inSection = new Set(sections.map((s) => s.code));
  const outside = lines.filter((l) => !inSection.has(l.disclosure_section));
  const adjustments = outside.filter((l) => l.code === ROUND_OFF);
  const loose = outside.filter((l) => l.code !== ROUND_OFF);
  const review = (line: SnapshotLine) => (line.is_review_required === true ? t("calc.reviewRequired") : undefined);

  return (
    <div className="flex flex-col gap-3 text-sm text-foreground">
      {(snapshot.warnings ?? []).length === 0 ? null : (
        <ul className="rounded-md border border-chlorofil-warning/40 bg-chlorofil-warning/10 p-2 text-xs" role="status">
          {(snapshot.warnings ?? []).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {sections.map((section) => {
        const sectionLines = lines.filter((l) => l.disclosure_section === section.code);
        return (
          <section key={section.code} aria-label={section.label}>
            <h4 className="flex items-center gap-2 border-b border-border pb-1 font-semibold">
              {labelText(`disclosure.${section.code}`, section.label)}
              <span className="text-xs font-normal text-muted-foreground">
                {section.is_mandatory ? t("calc.mandatory") : t("calc.optional")}
              </span>
            </h4>
            <dl>
              {sectionLines.map((line, index) => {
                const note = review(line);
                return (
                  <Row key={`${line.code}-${String(index)}`} label={lineLabel(line)} amount={line.amount} {...(note === undefined ? {} : { note })} />
                );
              })}
              <Row label={fill(t("calc.sectionTotal"), { section: section.label })} amount={section.amount} strong />
            </dl>
          </section>
        );
      })}
      {loose.length === 0 ? null : (
        <dl>
          {loose.map((line, index) => (
            <Row key={`${line.code}-${String(index)}`} label={lineLabel(line)} amount={line.amount} />
          ))}
        </dl>
      )}
      <dl className="border-t border-border pt-2">
        <Row label={t("calc.netPremium")} amount={totals.net_premium} strong />
        {totals.gst === undefined || totals.gst.length === 0 ? (
          <Row label={t("calc.gst")} amount={totals.gst_total} />
        ) : (
          totals.gst.map((g) => (
            <Row key={g.group} label={gstLabel(g, totals.gst?.length ?? 0)} amount={g.amount} />
          ))
        )}
        {adjustments.map((line, index) => (
          <Row key={`${line.code}-${String(index)}`} label={t("calc.roundingAdjustment")} amount={line.amount} signed />
        ))}
        <Row label={t("calc.finalPremium")} amount={totals.final_premium} strong />
      </dl>
    </div>
  );
}
