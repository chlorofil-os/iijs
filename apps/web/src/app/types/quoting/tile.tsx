// WEB-05 quoting: the thumbnail of the quoting types. A tile renders from the summary alone (doc
// 13 §5): its text, status chip and up to three metrics; containers add their child icons.
import type { SummaryTone, ThumbnailContext } from "@chlorofil-os/core";
import { useShellMount } from "@chlorofil-os/react";

const TONE_CLASS: Readonly<Record<SummaryTone, string>> = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-chlorofil-info/15 text-chlorofil-info",
  success: "bg-chlorofil-success/15 text-chlorofil-success",
  warning: "bg-chlorofil-warning/15 text-chlorofil-warning",
  danger: "bg-destructive/15 text-destructive",
};

export function SummaryTile({ ctx, childIcons = false }: { ctx: ThumbnailContext; childIcons?: boolean }) {
  const { summary } = ctx;
  const icons = useShellMount(ctx.mountChildIcons, childIcons);
  return (
    <div className="flex h-full min-w-0 flex-col gap-1 p-2 text-sm">
      {summary.status === undefined ? null : (
        <span className={`self-start rounded px-1.5 py-0.5 text-xs font-medium ${TONE_CLASS[summary.status.tone]}`}>
          {summary.status.label}
        </span>
      )}
      {(summary.metrics ?? []).slice(0, 3).map((m) => (
        <div key={m.label} className="flex items-baseline justify-between gap-2">
          <span className="truncate text-xs text-muted-foreground">{m.label}</span>
          <span className="font-semibold tabular-nums text-foreground">
            {m.value}
            {m.unit === undefined ? "" : ` ${m.unit}`}
          </span>
        </div>
      ))}
      {summary.text === undefined ? null : <p className="line-clamp-2 text-xs text-muted-foreground">{summary.text}</p>}
      {childIcons ? <div ref={icons} className="mt-auto min-h-0" /> : null}
    </div>
  );
}

/** The tile without child icons. */
export function LeafTile({ ctx }: { ctx: ThumbnailContext }) {
  return <SummaryTile ctx={ctx} />;
}

/** The tile with its child icons. */
export function ContainerTile({ ctx }: { ctx: ThumbnailContext }) {
  return <SummaryTile ctx={ctx} childIcons />;
}
