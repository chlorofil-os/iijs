// Shared by the first-party card types: a thumbnail that shows the card's summary (status, text,
// up to three metrics) from `ctx.summary` only, so a tile never waits for the network.
import type { ThumbnailContext } from "@chlorofil-os/core";
import { Chip } from "./ui";

export function SummaryThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const { summary } = ctx;
  return (
    <div className="flex h-full flex-col gap-1 overflow-hidden p-2 text-sm">
      {summary.status === undefined ? null : (
        <div>
          <Chip label={summary.status.label} tone={summary.status.tone} />
        </div>
      )}
      {summary.text === undefined ? null : <p className="line-clamp-3 text-muted-foreground">{summary.text}</p>}
      {summary.metrics === undefined || summary.metrics.length === 0 ? null : (
        <dl className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {summary.metrics.slice(0, 3).map((m) => (
            <div key={m.label} className="flex gap-1">
              <dt className="text-muted-foreground">{m.label}</dt>
              <dd className="font-medium tabular-nums">
                {m.value}
                {m.unit ?? ""}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
