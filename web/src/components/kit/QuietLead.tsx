import type { QuietLead } from '@docket/shared';
import { Icon } from './icons';

/** The server decides whether the lead is quiet; the browser only formats ages. */
export function quietLeadText(quiet: QuietLead, now = new Date()): string {
  const elapsed = Math.max(0, now.getTime() - Date.parse(quiet.silent_since));
  const minutes = Math.max(1, Math.floor(elapsed / 60_000));
  const silence = minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
  const left = quiet.lease_expires_at ? Date.parse(quiet.lease_expires_at) - now.getTime() : null;
  const lease =
    left === null
      ? 'no lease time recorded'
      : left <= 0
        ? 'lease expired'
        : `lease expires in ${Math.max(1, Math.ceil(left / 60_000))}m`;
  return `Quiet lead · silent ${silence} · ${lease} · holder ${quiet.holder}`;
}

/** A focusable icon outside a parent control; inside a card, that control owns focus. */
export function QuietLeadClock({
  quiet,
  withinControl = false,
  now,
}: {
  quiet: QuietLead | null | undefined;
  withinControl?: boolean;
  now?: Date;
}) {
  if (!quiet) return null;
  const detail = quietLeadText(quiet, now);
  return (
    <span
      className="quiet-lead"
      role="img"
      aria-label={detail}
      data-quiet-lead=""
      data-tip={detail}
      title={detail}
      tabIndex={withinControl ? undefined : 0}
    >
      <Icon name="clock" small />
    </span>
  );
}
