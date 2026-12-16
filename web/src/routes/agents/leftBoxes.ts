/**
 * DKT-701: what Workers says of each cloud box that its worker left behind. Pure words, read by
 * the contract test over the real answer. Every sentence is in docs/decisions/DKT-701.md.
 */
import type { RouteResult } from '@docket/shared';
import { formatStamp } from '../../lib/format';

export type LeftBox = NonNullable<RouteResult<'workers.list'>['left_boxes']>[number];

const WHEN = { ended: 'ended', lost: 'was lost', parked: 'parked' } as const;
const GONE_BUTTON = 'press This box is gone';
/** The provider as its machine card names it. */
const providerOf = (box: LeftBox) => box.provider_name ?? box.provider ?? 'its provider';

/** Why the box is still there: what the sweep found or the runner said, else nothing known. */
function whyOf(box: LeftBox, provider: string): string {
  if (box.finding === 'work_not_on_origin')
    return "The runner kept it: its work isn't all on origin.";
  if (box.finding === 'work_unreadable') return "The runner kept it: it couldn't read its work.";
  if (box.finding === 'delete_failed' || box.notice === 'cant_delete')
    return 'Deleting it has failed for an hour.';
  if (box.notice === 'kept') return 'The runner kept it: its work may not be on origin.';
  if (box.notice === 'cant_list') return `The runner can't list ${provider} for more than an hour.`;
  if (box.notice === 'record_unknown')
    return "The runner can't read its record of the box, so it keeps the box and its slot.";
  return "The box isn't reported deleted.";
}

/** What the owner can do. Only a box whose worker ended or was lost has This box is gone. */
function todoOf(box: LeftBox, provider: string, work: string): string {
  const parked = box.state === 'parked';
  const kept =
    box.notice === 'kept' ||
    box.finding === 'work_not_on_origin' ||
    box.finding === 'work_unreadable';
  const sweep = `The runner sees it gone at its next sweep; if it can't list ${provider} any more, ${GONE_BUTTON}.`;
  if (kept)
    return parked
      ? `Message the worker to push its work to ${work}; the runner then deletes the box. Or save the work yourself, then delete the box at ${provider}; the runner sees it gone.`
      : `Save its work to ${work}, then delete the box at ${provider}. ${sweep}`;
  if (box.finding === 'delete_failed' || box.notice === 'cant_delete')
    return parked
      ? `Delete the box at ${provider}; the runner sees it gone at its next listing.`
      : `Delete the box at ${provider}. ${sweep}`;
  if (box.notice === 'cant_list')
    return parked
      ? `Check that ${provider} works from this PC: until the runner can list it again, it can't delete the box or see it gone.`
      : `Delete the box at ${provider}, then ${GONE_BUTTON}: the runner can't list ${provider} to see it gone.`;
  if (box.notice === 'record_unknown')
    return parked
      ? 'Update the docket-chats runner on this PC so that it can read the record; until then the box and its slot stay.'
      : `Delete the box at ${provider} once its work is on ${work}, then ${GONE_BUTTON}.`;
  return parked
    ? `It clears when the worker carries on and its runner deletes the box: message the worker to wake it. Or delete the box at ${provider} once its work is on ${work}; the runner then sees it gone.`
    : `The runner deletes it once its work is on origin. If it can't reach ${provider} any more, delete the box there, then ${GONE_BUTTON}.`;
}

/** One plain line: ticket, branch, why, whether it may still cost money, and what to do. */
export function leftBoxLine(box: LeftBox) {
  const provider = providerOf(box);
  const work = box.work ?? 'its branch';
  return {
    ticket: box.item_id,
    work: box.work ?? 'no known branch',
    why: `Its worker ${WHEN[box.state]} at ${formatStamp(box.since)}. ${whyOf(box, provider)}`,
    // Docket doesn't know whether a box was stopped, so it never says less.
    cost:
      box.hourly_price_usd === null
        ? 'It may still cost money (no hourly price is set).'
        : `It may still cost money: $${box.hourly_price_usd.toFixed(2)} an hour.`,
    todo: todoOf(box, provider, work),
    canClear: box.state !== 'parked',
  };
}

/** The confirm before "This box is gone": what Docket can't check, and what follows. */
export function goneConfirm(box: LeftBox) {
  const provider = providerOf(box);
  return {
    title: `Is the box of ${box.item_id} gone?`,
    body: `Docket can't check ${provider} itself. Say so only after you have deleted ${box.box_name} there, or ${provider} no longer lists it. Docket then frees its slot, counts its cost up to now and stops showing it. If the box is still there, it keeps costing money and nothing here shows it again.`,
  };
}

/** A box the runner kept because its work may not be on GitHub yet. */
const holdsWork = (box: LeftBox) =>
  box.notice === 'kept' ||
  box.finding === 'work_not_on_origin' ||
  box.finding === 'work_unreadable';

/**
 * The row the closed list shows: how many boxes, what they may cost together (or that a price is
 * unknown), and how many hold work not yet on GitHub.
 */
export function leftBoxesSummary(boxes: LeftBox[]) {
  const one = boxes.length === 1;
  const prices = boxes.map((box) => box.hourly_price_usd);
  const sum = prices.reduce<number>((total, price) => total + (price ?? 0), 0);
  const held = boxes.filter(holdsWork).length;
  return {
    count: `Cloud boxes left behind: ${boxes.length}.`,
    cost: prices.some((price) => price === null)
      ? `${one ? 'It' : 'They'} may still cost money, price unknown.`
      : `${one ? 'It' : 'They'} may still cost money, $${sum.toFixed(2)} an hour.`,
    work: held ? `${held} ${held === 1 ? 'holds' : 'hold'} work not yet on GitHub.` : null,
  };
}

/** DKT-793: a box that another Docket instance named, or that was named before instances. */
export type OtherBox = NonNullable<RouteResult<'workers.list'>['other_boxes']>[number];

/**
 * What the open list says first. Never an instance id rebuilt from the box names: one wrong copy
 * onto docket-dev would make two Dockets act on the same boxes, and the sweep deletes boxes.
 */
export const OTHER_BOXES_EXPLAIN =
  "Their names don't carry this Docket's instance, so this Docket never checks, deletes or counts them: they hold no slot or weekly budget here. On docket-dev after a restage, they are production's boxes: production looks after them, and there is nothing to do here. On a production restored onto a new volume, they may be its own boxes from before the restore, still costing money: stop Docket, copy secrets/instance-id from the old volume or its backup into this one, and start it again, so that its runner looks after them. If that copy is gone, check each box at its provider and delete it there.";

/** One line: ticket, box and provider, what its worker did, and that it may still cost money. */
export function otherBoxLine(box: OtherBox) {
  const provider = box.provider_name ?? box.provider ?? 'its provider';
  const at = formatStamp(box.since);
  // Only an ended or lost worker left its box behind; a parked one may still use it.
  const why =
    box.state === 'parked'
      ? `Its worker parked at ${at}; it may still be in use by the other Docket.`
      : `Its worker ${WHEN[box.state]} at ${at} and left it behind.`;
  return {
    ticket: box.item_id,
    box: `box ${box.box_name} at ${provider}`,
    why:
      box.instance === null
        ? `${why} It was named before Docket instances, so no Docket's runner deletes it: delete it at ${provider}.`
        : why,
    cost:
      box.hourly_price_usd === null
        ? 'It may still cost money (no hourly price is set).'
        : `It may still cost money: $${box.hourly_price_usd.toFixed(2)} an hour.`,
  };
}

/** The row the closed list shows: how many, what they may cost an hour, and what Docket can't do. */
export function otherBoxesSummary(boxes: OtherBox[]) {
  const one = boxes.length === 1;
  const prices = boxes.map((box) => box.hourly_price_usd);
  const sum = prices.reduce<number>((total, price) => total + (price ?? 0), 0);
  return {
    count: `Cloud boxes of another Docket: ${boxes.length}.`,
    cost: prices.some((price) => price === null)
      ? `${one ? 'It' : 'They'} may still cost money, price unknown.`
      : `${one ? 'It' : 'They'} may still cost money, $${sum.toFixed(2)} an hour.`,
    cant: `This Docket can't check or delete ${one ? 'it' : 'them'}.`,
  };
}
