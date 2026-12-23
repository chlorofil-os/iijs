// WEB-05 quoting: the `client` card's views: its tile, and a full view with the contact form,
// the buttons that add a vehicle or a quote for this client, and the grid of what is under it.
import { useEffect, useId, useState } from "react";
import { type FullContext, isRefusal } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { INPUT_CLASS } from "../../../schema-form";
import { t } from "../../../strings";
import { AddChild, ChildGrid } from "../parts";
import { QUOTE_TYPE } from "../quote";
import { ContainerTile } from "../tile";
import type { ClientData } from "./data";

function ClientView({ ctx }: { ctx: FullContext<ClientData> }) {
  const id = useId();
  const [draft, setDraft] = useState(ctx.data);
  const [error, setError] = useState<string | undefined>();
  useEffect(() => setDraft(ctx.data), [ctx.data]);

  const save = (field: keyof ClientData, value: string) => {
    if ((ctx.data[field] ?? "") === value) return;
    const result = ctx.callAction("setContact", { [field]: value });
    setError(isRefusal(result) ? result.reason : undefined);
  };

  const field = (name: keyof ClientData, label: string, inputMode: "text" | "numeric" | "email") => (
    <div className="min-w-0">
      <label htmlFor={`${id}-${name}`} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <input
        id={`${id}-${name}`}
        className={INPUT_CLASS}
        inputMode={inputMode}
        autoComplete="off"
        disabled={ctx.readOnly}
        value={draft[name] ?? ""}
        onChange={(e) => setDraft({ ...draft, [name]: name === "mobile" ? e.target.value.replace(/\D/g, "").slice(0, 10) : e.target.value })}
        onBlur={(e) => save(name, e.target.value)}
      />
    </div>
  );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
      <div className="grid gap-3 sm:grid-cols-3">
        {field("name", t("client.name"), "text")}
        {field("mobile", t("client.mobile"), "numeric")}
        {field("email", t("client.email"), "email")}
      </div>
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <AddChild ctx={ctx} type={QUOTE_TYPE} open primary>
          {t("client.newQuote")}
        </AddChild>
        <AddChild ctx={ctx} type="vehicle">
          {t("client.newVehicle")}
        </AddChild>
      </div>
      <ChildGrid ctx={ctx} />
    </div>
  );
}

export const clientThumbnail = fromReact(ContainerTile);
export const clientFull = fromReact(ClientView);
