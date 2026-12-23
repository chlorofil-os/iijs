/** The links under which a saved quote can be opened now, how often each was, and a way to end one. */
import { formatDate } from "../../../locale";
import { t, tf } from "../../../strings";
import { Button, ProblemBanner, useAction } from "../../../views/common";
import { type ShareLinkRow, withdrawShare } from "./save";

export function ShareLinks({ quoteId, links, onChanged }: { quoteId: string; links: readonly ShareLinkRow[]; onChanged: () => void }) {
  const action = useAction();
  if (links.length === 0) return null;
  const end = async (id: string) => {
    const done = await action.run(async () => {
      await withdrawShare(quoteId, id);
      return true;
    });
    if (done === true) onChanged();
  };
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-medium">{t("share.links")}</h3>
      <ProblemBanner error={action.error} />
      <ul className="divide-y divide-border">
        {links.map((link) => (
          <li key={link.id} className="flex flex-wrap items-center justify-between gap-2 py-1 text-sm">
            <span>{t(`share.channel.${link.channel}`)} · {tf("share.until", { date: formatDate(link.expires_at) })} · {tf("share.opened", { n: link.opened_count })}</span>
            <Button variant="ghost" disabled={action.pending} onClick={() => void end(link.id)}>{t("share.end")}</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
