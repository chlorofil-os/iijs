// WEB-09 tariff-board (specs/19 "## WEB-09"): the full view of a tariff card, one pattern for rate
// cards, guidelines and insurer overrides (behaviour 5): the header, the content, and the steps
// import → validate → diff (rate cards) → publish. It reads the document through WEB-02 and stores
// the fetched summary in the card with the pure `refresh` action; when the API refuses (403/404),
// the card keeps its last cache and the view says so.
import { type FullContext, type JsonObject, isRefusal } from "@chlorofil-os/core";
import { useEffect, useState } from "react";
import { type StringKey, t, tf } from "../../strings";
import { istDate, PHASE_TEXTS, phaseOf, type TariffCache } from "../../types/tariff-board/ref";
import { Chip, isForbidden, Loading, Notice, ProblemBanner, Tabs, type Tone, useLoad } from "../common";
import { cacheOf, type Content, getDoc, ID_KEYS, type TariffHeader, type TariffKind, type ValidationReport } from "./api";
import { CreateOrOpen } from "./Create";
import { DiffStep } from "./Diff";
import { ImportStep } from "./Import";
import { PublishStep } from "./Publish";
import { ContentTables } from "./Rows";
import { ValidateStep } from "./Validate";

/** What every tariff card's data has (the id key differs per kind). */
export type AnyTariffData = Readonly<Record<string, unknown>> & { readonly cached: TariffCache };

type Step = "content" | "import" | "validate" | "diff" | "publish";

const STEP_TEXTS: Readonly<Record<Step, StringKey>> = {
  content: "tariff.step.content",
  import: "tariff.step.import",
  validate: "tariff.step.validate",
  diff: "tariff.step.diff",
  publish: "tariff.step.publish",
};

const PHASE_TONES: Readonly<Record<string, Tone>> = {
  draft: "neutral",
  validated: "info",
  scheduled: "info",
  active: "success",
  published: "success",
  retired: "neutral",
};

/** Stores `header` in the card when its summary differs from the cache (pure `refresh` action). */
function refresh(ctx: FullContext<AnyTariffData>, header: TariffHeader, fallbackId: string): void {
  const cached = cacheOf(header);
  if (JSON.stringify(cached) === JSON.stringify(ctx.data.cached) && header.id === fallbackId) return;
  const result = ctx.callAction("refresh", { id: header.id === "" ? fallbackId : header.id, cached: cached as unknown as JsonObject });
  if (isRefusal(result)) console.warn("calc-v2: the tariff card's summary was not stored.", result.reason);
}

function Header({ header }: { header: TariffHeader }) {
  const phase = phaseOf(cacheOf(header), istDate(new Date().toISOString()));
  return (
    <header className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{header.code}</h2>
        <Chip label={t(PHASE_TEXTS[phase])} tone={PHASE_TONES[phase] ?? "neutral"} />
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {header.insurerName === undefined ? null : <div>{header.insurerName}</div>}
        {header.validFrom === undefined ? null : <div>{tf("tariff.header.from", { from: header.validFrom })}</div>}
        {header.validTo === undefined ? null : <div>{tf("tariff.header.to", { to: header.validTo })}</div>}
        {header.checksum === undefined ? null : <div className="font-mono text-xs">{tf("tariff.header.checksum", { checksum: header.checksum.slice(0, 12) })}</div>}
        {header.sourceReference === undefined ? null : <div>{tf("tariff.header.source", { source: header.sourceReference })}</div>}
      </dl>
    </header>
  );
}

function defaultStep(kind: TariffKind, header: TariffHeader, content: Content): Step {
  if (header.status === "validated") return "publish";
  if (header.status === "draft") return Object.keys(content).length === 0 ? "import" : "validate";
  return kind === "rate-card" ? "diff" : "content";
}

function Doc({ ctx, kind, id }: { ctx: FullContext<AnyTariffData>; kind: TariffKind; id: string }) {
  const [doc, reload] = useLoad((signal) => getDoc(kind, id, signal), `${kind}:${id}`);
  const [step, setStep] = useState<Step | undefined>(undefined);
  const [report, setReport] = useState<ValidationReport | undefined>(undefined);

  useEffect(() => {
    if (doc.status === "ok") refresh(ctx, doc.data.header, id);
    // `ctx` changes on every update; the refresh follows the fetched document only.
  }, [doc]);

  if (doc.status === "loading") return <Loading />;
  if (doc.status === "error") {
    return (
      <div className="space-y-3 p-4">
        {isForbidden(doc.error) || (doc.error as { status?: number }).status === 404 ? (
          <Notice tone="warning">{tf("tariff.documentUnavailable", { code: ctx.data.cached.code })}</Notice>
        ) : (
          <ProblemBanner error={doc.error} />
        )}
      </div>
    );
  }

  const { header, content } = doc.data;
  const steps: Step[] = ["content", ...(header.status === "draft" ? (["import"] as const) : []), "validate", ...(kind === "rate-card" ? (["diff"] as const) : []), "publish"];
  const active = step !== undefined && steps.includes(step) ? step : defaultStep(kind, header, content);

  return (
    <div className="space-y-4 p-4">
      <Header header={header} />
      <Tabs label={t("tariff.steps")} tabs={steps.map((s) => ({ key: s, label: t(STEP_TEXTS[s]) }))} active={active} onChange={setStep} />
      {active === "content" ? <ContentTables content={content} findings={report?.errors ?? []} /> : null}
      {active === "import" ? (
        <ImportStep
          kind={kind}
          header={header}
          readOnly={ctx.readOnly}
          onImported={() => {
            setReport(undefined);
            reload();
          }}
        />
      ) : null}
      {active === "validate" ? (
        <>
          <ValidateStep
            kind={kind}
            header={header}
            readOnly={ctx.readOnly}
            report={report}
            onReport={(next) => {
              setReport(next);
              reload();
            }}
          />
          {report !== undefined && report.errors.some((f) => f.row !== undefined) ? <ContentTables content={content} findings={report.errors} /> : null}
        </>
      ) : null}
      {active === "diff" ? <DiffStep header={header} /> : null}
      {active === "publish" ? (
        <PublishStep
          ctx={ctx as FullContext<unknown>}
          kind={kind}
          header={header}
          report={report}
          onPublished={(published) => {
            refresh(ctx, published, id);
            reload();
          }}
        />
      ) : null}
    </div>
  );
}

export function TariffDocView({ ctx, kind }: { ctx: FullContext<AnyTariffData>; kind: TariffKind }) {
  const value = ctx.data[ID_KEYS[kind]];
  const id = typeof value === "string" ? value : "";
  if (id === "") return <CreateOrOpen kind={kind} readOnly={ctx.readOnly} onAttach={(header) => refresh(ctx, header, header.id)} />;
  return <Doc ctx={ctx} kind={kind} id={id} />;
}
