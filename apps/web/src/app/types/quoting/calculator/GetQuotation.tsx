import { canSaveQuote } from "../access";
// WEB-05 quoting (specs/19 "## WEB-05" behaviour 4, 5, 7; quote-flow-rules §6.1, §6.2; ADR-05):
// Get Quotation. A short form asks for the insured name and the vehicle number (both optional,
// sent to the server only), `POST /quotes` saves with an idempotency key, then the pure `adopt`
// takes the server snapshot into the card. If the server's total differs from the preview, the
// server's wins and a notice says by how much. Pressing it again after an edit saves a new quote.
import { useRef, useState } from "react";
import type { FullContext, JsonObject } from "@chlorofil-os/core";
import { isRefusal } from "@chlorofil-os/core";
import { isProblem, newIdempotencyKey, ProblemError } from "../../../api-client";
import { fill, type FieldErrors } from "../../../schema-form";
import { INPUT_CLASS } from "../../../schema-form";
import { t } from "../../../strings";
import { amountText } from "../quote/summarize";
import { subtractAmounts } from "../quote/decimal";
import type { QuoteData } from "../quote/data";
import { isInsuredName, isRegNo, normaliseRegNo, saveQuote } from "./save";

export interface GetQuotationProps {
  readonly ctx: FullContext<QuoteData>;
  /** Whether every required control is answered and a preview exists. */
  readonly ready: boolean;
  /** Save pressed while not ready: the form shows its "required" hints. */
  readonly onNotReady: () => void;
  /** Field errors of a `422`, for the form. */
  readonly onFieldErrors: (errors: FieldErrors | undefined) => void;
}

export function GetQuotation({ ctx, ready, onNotReady, onFieldErrors }: GetQuotationProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [regNo, setRegNo] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  // One key per logical save: kept across a retry of the same inputs, new after an edit or a success.
  const attempt = useRef<{ key: string; inputs: string } | undefined>(undefined);

  const data = ctx.data;
  const inputsKey = JSON.stringify([data.vehicleClass, data.variant, data.insurerId ?? null, data.rounding, data.inputs, name, regNo]);
  const nameOk = isInsuredName(name);
  const regOk = isRegNo(regNo);

  const start = () => {
    if (!ready) {
      onNotReady();
      return;
    }
    setMessage(undefined);
    setOpen(true);
  };

  const confirm = async () => {
    if (!nameOk || !regOk || busy) return;
    if (attempt.current?.inputs !== inputsKey) attempt.current = { key: newIdempotencyKey(), inputs: inputsKey };
    const { key } = attempt.current;
    setBusy(true);
    setMessage(undefined);
    const hold = ctx.holdPage(t("quote.saving"));
    try {
      const quote = await saveQuote({
        draft: data,
        cardId: ctx.id,
        key,
        insuredName: name,
        vehicleNo: regNo,
      });
      const adopted = ctx.callAction("adopt", { quote: quote as unknown as JsonObject, verifiedAt: new Date().toISOString() });
      attempt.current = undefined;
      onFieldErrors(undefined);
      setOpen(false);
      if (isRefusal(adopted)) {
        setMessage(adopted.reason);
        return;
      }
      const result = adopted as { differs?: unknown; previewFinal?: unknown; serverFinal?: unknown };
      if (result.differs === true && typeof result.serverFinal === "string") {
        const difference = subtractAmounts(result.serverFinal, result.previewFinal);
        ctx.notify({
          level: "warning",
          text: fill(t("quote.serverDiffers"), {
            server: amountText(result.serverFinal),
            difference: difference === undefined ? "" : amountText(difference.replace(/^-/, "")),
          }),
          sticky: true,
        });
      } else {
        ctx.notify({ level: "success", text: t("quote.saved") });
      }
    } catch (error) {
      const problem = isProblem(error) ? error : new ProblemError({ status: 0, code: "failed", title: String(error) });
      if (problem.status === 422 && problem.errors !== undefined) {
        onFieldErrors(problem.errors);
        setOpen(false);
        setMessage(t("quote.fixFields"));
      } else {
        setMessage(problem.detail === undefined ? problem.message : `${problem.message}: ${problem.detail}`);
      }
    } finally {
      hold.release();
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {message === undefined || open ? null : (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      {open ? (
        <div role="dialog" aria-modal="false" aria-labelledby={`${ctx.id}-gq-title`} className="rounded-md border border-border bg-card p-3">
          <h4 id={`${ctx.id}-gq-title`} className="mb-2 font-semibold">
            {t("quote.getQuotation")}
          </h4>
          <label className="mb-1 block text-sm font-medium" htmlFor={`${ctx.id}-insured`}>
            {t("quote.insuredName")}
          </label>
          <input
            id={`${ctx.id}-insured`}
            className={INPUT_CLASS}
            value={name}
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!nameOk}
          />
          {nameOk ? null : <p className="mt-1 text-sm text-destructive">{t("quote.insuredNameInvalid")}</p>}
          <label className="mb-1 mt-3 block text-sm font-medium" htmlFor={`${ctx.id}-regno`}>
            {t("quote.vehicleNo")}
          </label>
          <input
            id={`${ctx.id}-regno`}
            className={INPUT_CLASS}
            value={regNo}
            autoComplete="off"
            autoCapitalize="characters"
            onChange={(e) => setRegNo(normaliseRegNo(e.target.value))}
            aria-invalid={!regOk}
          />
          {regOk ? null : <p className="mt-1 text-sm text-destructive">{t("quote.vehicleNoInvalid")}</p>}
          {message === undefined ? null : (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {message}
            </p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className="min-h-12 rounded-md px-4 text-sm" onClick={() => setOpen(false)} disabled={busy}>
              {t("quote.cancel")}
            </button>
            <button
              type="button"
              className="min-h-12 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60"
              onClick={() => void confirm()}
              disabled={!canSaveQuote() || busy || !nameOk || !regOk}
              aria-busy={busy}
            >
              {busy ? t("quote.saving") : t("quote.confirm")}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="min-h-12 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60"
          onClick={start}
          disabled={ctx.readOnly || !canSaveQuote()}
        >
          {t("quote.getQuotation")}
        </button>
      )}
    </div>
  );
}
