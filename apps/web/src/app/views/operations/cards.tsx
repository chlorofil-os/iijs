/**
 * WEB-08: the full views of the operation cards. A tool shows its list and, below, the records opened from it as cards; opening
 * a row goes to its card, made the first time. A record that has no id yet shows its form and takes the id when it is saved.
 */
import { type CardId, type FullContext, isRefusal } from "@chlorofil-os/core";
import { fromReact, useShellMount } from "@chlorofil-os/react";
import type { ReactNode } from "react";
import { api } from "../../api-client";
import { getMe, type Me } from "../../auth-ui";
import { renameCard } from "../../host";
import { formatAmount, formatDate } from "../../locale";
import { t, tf } from "../../strings";
import { emptyRecord, POLICY_TYPE, type RecordData, type RecordType } from "../../types/operations/data";
import { quoteForRenewal, renewalChoices } from "../../types/quoting";
import { Loading, Notice, ProblemBanner, rowsOf, useLoad } from "../common";
import { type InsurerRow, listInsurers, type Partner, type PayoutRow, type PolicyRow, type QuoteRow, type RenewalRow } from "./api";
import { Commission } from "./Commission";
import { ImportPolicies } from "./ImportPolicies";
import { Modules } from "./Modules";
import { Overview } from "./Overview";
import { word } from "./parts";
import { NewPartner, PartnerPage, Partners } from "./Partners";
import { NewPayout, PayoutPage, Payouts } from "./Payouts";
import { Book, BookFromQuote, BookRenewal, Policies, PolicyPage } from "./Policies";
import { RenewalPage, Renewals } from "./Renewals";
import { QuotePage, Quotes } from "./Quotes";

interface Session {
  readonly me: Me;
  readonly modules: readonly string[];
  readonly canConvert: boolean;
  readonly has: (...roles: string[]) => boolean;
}

/** Who is looking and what is switched on now; a tool whose module is off says so. */
function With({ module, children }: { module?: string; children: (session: Session) => ReactNode }) {
  const [state] = useLoad(async (signal): Promise<Session> => {
    const [me, { data }] = await Promise.all([getMe(signal), api.get("/me/capabilities", { signal })]);
    return { me, modules: data.modules, canConvert: data.quote_conversion, has: (...roles) => me.roles.some((role) => roles.includes(role)) };
  }, "session");
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <div className="p-4"><ProblemBanner error={state.error} /></div>;
  if (module !== undefined && !state.data.modules.includes(module)) return <div className="p-4"><Notice tone="warning">{t("console.moduleOff")}</Notice></div>;
  return <div className="space-y-4 p-4">{children(state.data)}</div>;
}

const staffOf = ({ has }: Session): boolean => has("operations", "super_admin");
const financeOf = ({ has }: Session): boolean => has("finance", "super_admin");

/** Goes to a card just added, or says why it was not. */
function go(ctx: FullContext, made: ReturnType<FullContext["addChild"]>): void {
  if (isRefusal(made)) ctx.notify({ level: "error", text: made.reason });
  else ctx.navigate(made);
}
function open(ctx: FullContext, type: RecordType, data: RecordData): void {
  const found = ctx.query({ types: [type], under: ctx.id });
  const held: CardId | undefined = isRefusal(found) ? undefined : found.items.find((item) => item.summary.facts?.["id"] === data.id)?.meta.id;
  if (held === undefined) go(ctx, ctx.addChild(type, data));
  else ctx.navigate(held);
}
const start = (ctx: FullContext, type: RecordType, origin: { from?: string; renews?: string } = {}) => go(ctx, ctx.addChild(type, { ...emptyRecord(), ...origin }));

/** Keeps the tile in step with what was read. */
function keep(ctx: FullContext<RecordData>, next: RecordData): void {
  const { id, name, text, status } = next;
  const held = ctx.data;
  if (ctx.readOnly || (held.id === id && held.name === name && held.text === text && held.status === status)) return;
  const result = ctx.callAction("refresh", { id, name, text, status });
  if (isRefusal(result)) console.warn("calc-v2: a card's summary was not stored.", result.reason);
  else if (held.id === "") void renameCard(ctx.id, name);
}

const partnerData = (row: Partner): RecordData => ({ id: row.partner_id, name: tf("record.partner", { code: row.partner_code }), text: word("partners.type", row.partner_type), status: row.status });
const policyData = (row: PolicyRow): RecordData => ({ id: row.policy_id, name: row.insurer_policy_number, text: `${word("policies.line", row.line_of_business)} · ${formatAmount(row.net_premium_amount)}`, status: row.status });
const payoutData = (row: PayoutRow): RecordData => ({ id: row.batch_id, name: tf("record.payout", { code: row.partner_code ?? "" }), text: `${formatDate(row.period_start_on)} – ${formatDate(row.period_end_on)} · ${formatAmount(row.total_payable_amount)}`, status: row.status });
const quoteData = (row: QuoteRow): RecordData => ({ id: row.id, name: tf("record.quote", { code: row.id.slice(-8) }), text: `${word("class", row.vehicle_class)} · ${formatAmount(row.final_premium)}`, status: "" });

const renewalData = (row: RenewalRow): RecordData => ({ id: row.policy_id, name: tf("record.renewal", { what: row.vehicle_registration_number ?? row.insurer_policy_number }), text: tf("record.renewalText", { date: formatDate(row.policy_end_on), amount: formatAmount(row.net_premium_amount) }), status: row.state });

/** The records opened from a tool, as the shell's own tiles. */
function Opened({ ctx, label = t("record.opened") }: { ctx: FullContext; label?: string }) {
  const grid = useShellMount(ctx.mountChildGrid);
  return (
    <section className={ctx.children.length === 0 ? "hidden" : "space-y-2"} aria-label={label}>
      <h3 className="text-sm font-semibold">{label}</h3>
      <div ref={grid} />
    </section>
  );
}

type Tool = { ctx: FullContext };
type Rec = { ctx: FullContext<RecordData> };

export const overview = fromReact(() => <With module="reporting">{({ me }) => <Overview roles={me.roles} />}</With>);
export const commission = fromReact(() => (
  <With module="commissions">{(session) => <Commission userId={session.me.user_id} isFinance={financeOf(session)} isStaff={session.has("finance", "operations", "super_admin")} ownPartnerId={session.me.partner_id} />}</With>
));
export const modules = fromReact(() => <With>{() => <Modules />}</With>);
export const quotes = fromReact(({ ctx }: Tool) => <With module="quotations">{() => <><Quotes onOpen={(row) => open(ctx, "quote-ref", quoteData(row))} /><Opened ctx={ctx} /></>}</With>);
export const partners = fromReact(({ ctx }: Tool) => (
  <With module="partners">{(session) => <><Partners canEdit={staffOf(session)} onOpen={(row) => open(ctx, "partner-ref", partnerData(row))} onNew={() => start(ctx, "partner-ref")} /><Opened ctx={ctx} /></>}</With>
));
export const policies = fromReact(({ ctx }: Tool) => (
  <With module="policies">{(session) => (
    <>
      <Policies canImport={staffOf(session)} canBook={staffOf(session) || session.has("partner")} onOpen={(row) => open(ctx, "policy-ref", policyData(row))} onNew={() => start(ctx, "policy-ref")} onImport={() => start(ctx, "import-job")} />
      <Opened ctx={ctx} />
    </>
  )}</With>
));
export const renewals = fromReact(({ ctx }: Tool) => (
  <With module="renewals">{(session) => <><Renewals canChoosePartner={session.has("operations", "finance", "super_admin")} onOpen={(row) => open(ctx, "renewal-ref", renewalData(row))} /><Opened ctx={ctx} /></>}</With>
));
export const payouts = fromReact(({ ctx }: Tool) => <With module="payouts">{() => <><Payouts onOpen={(row) => open(ctx, "payout-batch", payoutData(row))} onNew={() => start(ctx, "payout-batch")} /><Opened ctx={ctx} /></>}</With>);

export const partner = fromReact(({ ctx }: Rec) => (
  <With module="partners">{(session) => ctx.data.id === "" ? <NewPartner onDone={(made, sent) => {
    keep(ctx, partnerData(made));
    ctx.notify({ level: sent ? "success" : "warning", text: t(sent ? "partners.inviteSent" : "partners.inviteFailed") });
  }} /> : <PartnerPage partnerId={ctx.data.id} canEdit={staffOf(session)} isFinance={financeOf(session)} onRead={(row) => keep(ctx, partnerData(row))} />}</With>
));
export const policy = fromReact(({ ctx }: Rec) => (
  <With module="policies">{(session) => {
    const ownPartner = !session.has("operations", "finance", "super_admin");
    const { id, from, renews } = ctx.data;
    if (id !== "") return <PolicyPage policyId={id} canEdit={staffOf(session)} canUpload={staffOf(session) || session.has("partner")} onRead={(row) => keep(ctx, policyData(row))} />;
    const done = (made: PolicyRow, warnings: readonly string[]) => {
      keep(ctx, policyData(made));
      ctx.notify({ level: "success", text: t("policies.booked") });
      for (const warning of warnings) ctx.notify({ level: "warning", text: word("policies.warning", warning) });
    };
    if (renews !== undefined) return <BookRenewal renews={renews} quoteId={from} ownPartner={ownPartner} onDone={done} />;
    return from === undefined ? <Book ownPartner={ownPartner} onDone={done} /> : <BookFromQuote quoteId={from} ownPartner={ownPartner} onDone={done} />;
  }}</With>
));
export const renewal = fromReact(({ ctx }: Rec) => (
  <With module="renewals">{(session) => {
    if (ctx.data.id === "") return <Notice>{t("record.renewalBlank")}</Notice>;
    const saved = ctx.children.map((child) => child.summary.facts?.["quoteId"]).filter((id): id is string => typeof id === "string").at(-1);
    return (
      <>
        <RenewalPage policyId={ctx.data.id} savedQuote={saved} canAct={staffOf(session) || session.has("partner")} choicesFor={(policy) => (policy.motor === null ? undefined : renewalChoices(policy.motor))}
          onRead={(row) => keep(ctx, renewalData(row))}
          onQuote={(policy, answers) => void listInsurers().then((answer) => rowsOf<InsurerRow>(answer).find((row) => row.id === policy.insurer_id), () => undefined).then((insurer) => {
            const made = policy.motor === null ? undefined : quoteForRenewal(policy.motor, answers, insurer);
            if (made !== undefined) go(ctx as FullContext, ctx.addChild(made.type, made.data));
          })}
          onBook={(row) => start(ctx as FullContext, POLICY_TYPE, { renews: row.policy_id, ...(row.quote_id === null || !session.canConvert ? {} : { from: row.quote_id }) })} />
        <Opened ctx={ctx as FullContext} label={t("renewals.work")} />
      </>
    );
  }}</With>
));
export const payout = fromReact(({ ctx }: Rec) => (
  <With module="payouts">{(session) => ctx.data.id === "" ? <NewPayout onDone={(made) => keep(ctx, payoutData(made))} /> : <PayoutPage payoutId={ctx.data.id} userId={session.me.user_id} isFinance={financeOf(session)} onRead={(row) => keep(ctx, payoutData(row))} />}</With>
));
export const quote = fromReact(({ ctx }: Rec) => (
  <With module="quotations">{({ canConvert }) => ctx.data.id === "" ? <Notice>{t("record.quoteBlank")}</Notice> : <><QuotePage quoteId={ctx.data.id} canBook={canConvert} onBook={() => start(ctx as FullContext, POLICY_TYPE, { from: ctx.data.id })} /><Opened ctx={ctx as FullContext} /></>}</With>
));
export const importJob = fromReact(({ ctx }: Rec) => (
  <With module="policies">{() => <ImportPolicies importId={ctx.data.id} onRead={(id, name, result) => keep(ctx, { id, name, text: tf(result.dry_run ? "imports.checked" : "imports.done", { ok: result.booked_count, total: result.total_count, present: result.already_present_count, bad: result.failed_count }), status: result.dry_run ? "checked" : "done" })} />}</With>
));
