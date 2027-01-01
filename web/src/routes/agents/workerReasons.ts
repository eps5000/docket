/**
 * DKT-452: the one place that turns a reason which the runner or the supervisor wrote into
 * something an owner reads. Those texts are evidence for agents: a known one is shown as a plain
 * sentence, any other stands behind Details, and none is ever shown raw as Docket's own words.
 */

/** Docket's text of a loss; how its worker ended may come first. */
export const LOSS =
  /^(?:(.+); )?(exited|unreachable) reported at (\S+?); grace after latest evidence (\S+)/;

/** Says what the state beside it says already. */
const SILENT = /^(released|its worker ended|Run (finished|failed|ended|interrupted))$/;
/** What Docket's runner writes for an owner: it names the fault and often what to do. */
const PLAIN = new RegExp(
  `^(?:${[
    'Ticket no longer Ready to start',
    'Runner restarted',
    'Worker could not start',
    'Docket refused the claim: .+',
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

/** A known reason as it is, or the raw text for Details; neither when the state says it already. */
export function say(raw: string): { text: string | null; detail: string | null } {
  const loss = LOSS.exec(raw);
  const own = (loss ? loss[1] : raw)?.trim();
  if (!own || SILENT.test(own)) return { text: null, detail: null };
  return PLAIN.test(own) && !RAW.test(own)
    ? { text: own, detail: null }
    : { text: null, detail: raw };
}

/** A reason inside a sentence: "Waiting for" loses its capital, "RCP-9" and "GitHub" keep theirs. */
export const inline = (text: string) =>
  /^[A-Z][a-z]+\b/.test(text) &&
  !/^(?:(?:GitHub|Docket|Codex|Claude|Orca)\b|\w+ is not working)/.test(text)
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : text;

/** A reason as the server words it. The runner's part of it is inside it (DKT-791: then a next step), or stands apart. */
export function worded({ reason, failure }: { reason: string | null; failure?: string }) {
  if (!failure) return { text: reason, detail: null };
  const at = reason?.lastIndexOf(failure) ?? -1;
  // A failed start or wake that the sentence doesn't name stands whole behind Details.
  if (!reason || at < 0) return { text: reason, detail: failure };
  const { text, detail } = say(failure);
  const head = reason.slice(0, at);
  const tail = reason.slice(at + failure.length);
  return {
    text:
      head && !text
        ? // The server ends a quote with no period with one: it went behind Details with the quote.
          head.replace(/: $/, tail ? '.' : '') + tail.replace(/^\./, '')
        : head + inline(text ?? '') + tail,
    detail,
  };
}

/** Only promote known runner failures. Keep arbitrary stderr behind Details. */
export function snapshotFailure(raw?: string) {
  if (!raw) return null;
  const rights =
    /^Daytona refused to build ([A-Z0-9]+)'s snapshot: the saved key can't create snapshots\./.exec(
      raw,
    );
  if (rights)
    return `Daytona refused to build ${rights[1]}'s snapshot because the saved key can't create snapshots. Save a key that may create snapshots, or clear ${rights[1]}'s Dockerfile to use its setup command.`;
  if (
    /^Daytona could not build or prepare [A-Z0-9]+'s snapshot\. Check the Dockerfile and snapshot build logs\.$/.test(
      raw,
    ) ||
    /^Could not read [A-Z0-9]+'s Dockerfile\. Check the file path on the project's main branch and repository access\.$/.test(
      raw,
    )
  )
    return raw;
  return null;
}
export const daytonaQuota =
  "Daytona has no room: your account's vCPU, memory or disk limit is used up. The ticket starts when a sandbox ends; a higher Daytona tier gives more room.";
