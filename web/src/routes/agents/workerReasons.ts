/**
 * DKT-452: the one place that turns a reason which the runner or the supervisor wrote into
 * something an owner reads. Those texts are evidence for agents: a known one is shown as a plain
 * sentence, any other stands behind Details, and none is ever shown raw as Docket's own words.
 */

/** Docket's text of a loss; how its worker ended may come first. */
export const LOSS =
  /^(?:(.+); )?(exited|unreachable) reported at (\S+?); grace after latest evidence (\S+)/;
const IN_DETAILS = 'The reason is in Details';

/** Says what the state beside it says already. */
const SILENT =
  /^(released|its worker ended|Agent started|Run (finished|failed|ended|parked|interrupted))$/;
/** What Docket's runner writes for an owner: it names the fault and often what to do. */
const PLAIN = new RegExp(
  `^(?:${[
    'Ticket no longer Ready to start',
    'Runner restarted',
    'Worker could not start',
    'Agent (?:could not start|command was not found)',
    'npx is unavailable beside Node',
    'needs a newer Node',
    'the npx install is incomplete: .+',
    '.+ needs Node [\\d.]+ or newer; found [\\d.]+',
    "The worker's Docket connection .+",
    'Docket could not record the worker start\\. .+',
    "Docket couldn't get .+",
    'Docket needs updating before .+',
    "Commit \\w+ isn't in .+",
    'SSH machine .+ is unavailable\\. .+',
    '.+ (?:folder needs to be fixed|is incomplete\\.|has the wrong repository|is missing or renamed\\.) ?.+',
    ".+ (?:has no repository set|can't start|took too long.*|could not be (?:opened|prepared))\\. .+",
    '.+ is already open in another folder\\. .+',
    '(?:SSH w|W)orker could not get .+',
    '(?:Detached worker worktree has local work|Worker worktree has a different branch)',
  ].join('|')})$`,
);
/** A time, or an ID or any other word with an underscore. */
const RAW = /\d{4}-\d\d-\d\dT|\w_\w/;

/** The words for a raw reason, if any are needed, and the raw text when the words can't say it. */
export function say(raw: string): { text: string | null; detail: string | null } {
  const loss = LOSS.exec(raw);
  const own = (loss ? loss[1] : raw)?.trim();
  if (!own || SILENT.test(own)) return { text: null, detail: null };
  if (/^Stopped by owner( during start)?$/.test(own))
    return { text: 'You stopped it', detail: null };
  return PLAIN.test(own) && !RAW.test(own)
    ? { text: own, detail: null }
    : { text: IN_DETAILS, detail: raw };
}

/** A reason inside a sentence: "Waiting for" loses its capital, "RCP-9" and "GitHub" keep theirs. */
export const inline = (text: string) =>
  /^[A-Z][a-z]+\b/.test(text) &&
  !/^(?:(?:GitHub|Docket|Codex|Claude|Orca)\b|\w+ is not working)/.test(text)
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : text;

/** A reason as the server words it, with the runner's part of it in plain words. */
export function worded({ reason, failure }: { reason: string | null; failure?: string }) {
  if (!reason || !failure) return { text: reason, detail: null };
  const { text, detail } = say(failure);
  if (reason === failure) return { text, detail };
  return { text: reason.replace(failure, () => inline(text ?? 'Its worker was lost')), detail };
}
