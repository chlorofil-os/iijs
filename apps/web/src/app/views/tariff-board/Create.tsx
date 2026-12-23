// WEB-09 tariff-board: the full view of a tariff card that names no server document yet: create a
// draft (code, source reference; an override also names its insurer and a published guideline) or
// open an existing one. Either way the card stores the id and summary with its `refresh` action.
import { useState } from "react";
import { t } from "../../strings";
import { Button, fieldErrors, Loading, ProblemBanner, Section, SelectField, TextField, useAction, useLoad } from "../common";
import { createDraft, listDocs, listInsurers, type TariffHeader, type TariffKind } from "./api";

function OverrideChoices({
  insurerId,
  guidelineId,
  onInsurer,
  onGuideline,
  error,
}: {
  insurerId: string;
  guidelineId: string;
  onInsurer: (id: string) => void;
  onGuideline: (id: string) => void;
  error: unknown;
}) {
  const [insurers] = useLoad((signal) => listInsurers(signal), "insurers");
  const [guidelines] = useLoad((signal) => listDocs("guideline", signal), "guidelines");
  if (insurers.status === "loading" || guidelines.status === "loading") return <Loading />;
  if (insurers.status === "error") return <ProblemBanner error={insurers.error} />;
  if (guidelines.status === "error") return <ProblemBanner error={guidelines.error} />;
  const published = guidelines.data.filter((g) => g.status === "published");
  return (
    <>
      <SelectField
        label={t("tariff.create.insurer")}
        value={insurerId}
        options={[{ value: "", label: t("tariff.create.pick") }, ...insurers.data.map((i) => ({ value: i.id, label: i.name }))]}
        onChange={onInsurer}
        errors={fieldErrors(error, "insurer_id")}
      />
      <SelectField
        label={t("tariff.create.guideline")}
        value={guidelineId}
        options={[{ value: "", label: t("tariff.create.pick") }, ...published.map((g) => ({ value: g.id, label: `${g.code}${g.validFrom === undefined ? "" : ` (${g.validFrom})`}` }))]}
        onChange={onGuideline}
        errors={fieldErrors(error, "guideline_id")}
      />
    </>
  );
}

export function CreateOrOpen({ kind, readOnly, onAttach }: { kind: TariffKind; readOnly: boolean; onAttach: (header: TariffHeader) => void }) {
  const [code, setCode] = useState("");
  const [source, setSource] = useState("");
  const [insurerId, setInsurerId] = useState("");
  const [guidelineId, setGuidelineId] = useState("");
  const [existing, setExisting] = useState("");
  const [docs] = useLoad((signal) => listDocs(kind, signal), `list:${kind}`);
  const action = useAction();
  const codeField = kind === "rate-card" ? "rate_card_code" : kind === "guideline" ? "guideline_code" : "override_code";
  const ready = code.trim() !== "" && (kind !== "insurer-override" || (insurerId !== "" && guidelineId !== ""));

  const create = async () => {
    const header = await action.run(() =>
      createDraft(kind, {
        code,
        sourceReference: source,
        ...(kind === "insurer-override" ? { insurerId, guidelineId } : {}),
      }),
    );
    if (header !== undefined) onAttach(header);
  };

  return (
    <div className="space-y-4 p-4">
      <Section title={t("tariff.create.title")}>
        <TextField label={t("tariff.create.code")} value={code} onChange={setCode} errors={fieldErrors(action.error, codeField)} />
        <TextField label={t("tariff.create.source")} value={source} onChange={setSource} errors={fieldErrors(action.error, "source_reference")} />
        {kind === "insurer-override" ? (
          <OverrideChoices insurerId={insurerId} guidelineId={guidelineId} onInsurer={setInsurerId} onGuideline={setGuidelineId} error={action.error} />
        ) : null}
        <ProblemBanner error={action.error} />
        <Button variant="primary" disabled={readOnly || action.pending || !ready} onClick={() => void create()}>
          {t("tariff.create.run")}
        </Button>
      </Section>
      <Section title={t("tariff.create.openTitle")}>
        {docs.status === "loading" ? <Loading /> : null}
        {docs.status === "error" ? <ProblemBanner error={docs.error} /> : null}
        {docs.status === "ok" ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-64 flex-1">
              <SelectField
                label={t("tariff.create.existing")}
                value={existing}
                options={[{ value: "", label: t("tariff.create.pick") }, ...docs.data.map((d) => ({ value: d.id, label: `${d.code} (${d.status})` }))]}
                onChange={setExisting}
              />
            </div>
            <Button
              disabled={readOnly || existing === ""}
              onClick={() => {
                const header = docs.data.find((d) => d.id === existing);
                if (header !== undefined) onAttach(header);
              }}
            >
              {t("tariff.create.open")}
            </Button>
          </div>
        ) : null}
      </Section>
    </div>
  );
}
