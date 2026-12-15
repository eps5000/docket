/**
 * Which feed events count, and the pointer the coordinator gets (owner decision 46).
 *
 * The feed row has no `data` and no `actor_kind`, so an event is judged by its
 * type, its `actor` and the fixed start of its summary. A summary can quote
 * what the owner wrote, so it is matched here and never copied, stored or
 * logged. The relay confirms `actor_kind` from the item before it sends.
 */

export const ITEM_RE = /^[A-Z]{2,5}-[1-9][0-9]*$/;

const OWNER_ACTOR = /^owner( \(script: .*\))?$/;
const SYSTEM_ACTORS = new Set(['system', 'docket']);
const KEY = '[A-Z]{2,5}-[1-9][0-9]*';
const BLOCKER_ADDED = new RegExp(`^${KEY} blocks ${KEY}`);
const BLOCKER_REMOVED = new RegExp(`^Removed: ${KEY} blocks ${KEY}`);
const EDITED = new RegExp(`^You edited the (.+?)(?: and set ${KEY} to P[0-9]+)?$`);

/** The words `ownerPatch` writes for each text field. */
const EDIT_KINDS = {
  title: 'title',
  description: 'description',
  outcome: 'outcome',
  'acceptance criteria': 'acceptance',
};

/** Owner events whose type alone says what changed. */
const BY_TYPE = {
  'owner_note.added': 'note',
  'review.decided': 'review',
  'resolution.decided': 'resolution',
  'overlap.decided': 'overlap',
  'undeclared.decided': 'hold',
  'decision.published': 'decision',
  'decision.confirmed': 'decision',
  'item.archived': 'archive',
  'item.unarchived': 'archive',
};

/** The order kinds are named in a message. */
const KIND_ORDER = [
  'answer',
  'note',
  'review',
  'design review',
  'resolution',
  'overlap',
  'hold',
  'decision',
  'title',
  'description',
  'outcome',
  'acceptance',
  'status',
  'canceled',
  'archive',
  'blocker',
  'undo',
];

/** Every kind a message may name. Anything else in a state file is refused. */
export const KNOWN_KINDS = new Set([...KIND_ORDER, 'resume', 'partial', 'overdue']);

function editKinds(summary) {
  const words = EDITED.exec(summary)?.[1];
  if (!words) return [];
  const kinds = words.split(/, | and /).map((word) => EDIT_KINDS[word]);
  return kinds.every(Boolean) ? kinds : [];
}

/**
 * DKT-570: the decision an owner's answer wrote. Its answer has its own relay,
 * and a new lead sees the decision only once that answer is given.
 */
const ANSWER_DECISION = /^Owner kept an answer as a decision: /;

function kindsFor(type, summary) {
  if (type === 'decision.published' && ANSWER_DECISION.test(summary)) return [];
  if (BY_TYPE[type]) return [BY_TYPE[type]];
  switch (type) {
    case 'item.updated':
      return editKinds(summary);
    case 'item.status_changed':
      return [summary.startsWith('You canceled ') ? 'canceled' : 'status'];
    case 'link.added':
      return BLOCKER_ADDED.test(summary) ? ['blocker'] : [];
    case 'link.removed':
      return BLOCKER_REMOVED.test(summary) ? ['blocker'] : [];
    case 'design_review.decided':
      // "withdrawn" means the review ended without a decision.
      return /^You (approved|sent back) /.test(summary) ? ['design review'] : [];
    default:
      return [];
  }
}

/**
 * What an event means for the item's live lead, or null to ignore it.
 * `expect` is the `actor_kind` the item's activity must show for this event.
 */
export function classifyEvent(event) {
  if (!event || typeof event.type !== 'string') return null;
  if (typeof event.item_id !== 'string' || !ITEM_RE.test(event.item_id)) return null;
  const actor = String(event.actor ?? '');
  const summary = String(event.summary ?? '');

  // B54's event: Docket itself says the wait is over. Subscribed by name only.
  if (event.type === 'run.resume_ready') {
    if (!SYSTEM_ACTORS.has(actor)) return null;
    return { kinds: ['resume'], immediate: true, expect: 'system' };
  }
  // DKT-136: Docket says the lead's declared check-in passed with no word from it.
  if (event.type === 'run.check_in_overdue') {
    if (!SYSTEM_ACTORS.has(actor)) return null;
    return { kinds: ['overdue'], immediate: true, expect: 'system' };
  }
  // Decision 61 (B78): an implementer finished partly. Its producer hears about it.
  if (event.type === 'run.finished_partly') {
    if (!actor || OWNER_ACTOR.test(actor) || SYSTEM_ACTORS.has(actor)) return null;
    return { kinds: ['partial'], immediate: true, expect: 'agent' };
  }
  if (!OWNER_ACTOR.test(actor)) return null;

  // The server creates this pointer in the answer transaction. It contains no
  // answer text; malformed or ambiguous relay summaries are never delivered.
  if (event.type === 'question.relayed') {
    const match =
      /^Answer relay (qrl_[A-Za-z0-9_-]{1,96}) for asking run (run_[A-Za-z0-9_-]{1,96}) ready for named coordinator ([^\r\n]{1,100})$/.exec(
        summary,
      );
    const legacy =
      !match &&
      /^Answer relay (qrl_[A-Za-z0-9_-]{1,96}) ready for named coordinator ([^\r\n]{1,100})$/.exec(
        summary,
      );
    return match
      ? {
          kinds: ['answer'],
          immediate: true,
          expect: 'owner',
          relay_id: match[1],
          run_id: match[2],
          coordinator_name: match[3],
        }
      : legacy
        ? {
            kinds: ['answer'],
            immediate: true,
            expect: 'owner',
            relay_id: legacy[1],
            coordinator_name: legacy[2],
          }
        : null;
  }

  const undone = summary.startsWith('Undid: ');
  const kinds = kindsFor(event.type, undone ? summary.slice('Undid: '.length) : summary);
  if (kinds.length === 0) return null;
  if (undone) return { kinds: ['undo'], immediate: false, expect: 'owner' };
  return { kinds, immediate: false, expect: 'owner' };
}

export const orderKinds = (kinds) => {
  const unique = new Set(kinds);
  return KIND_ORDER.filter((kind) => unique.has(kind));
};

/**
 * The pointer, always worded for the coordinator. It names the item, the kinds
 * of change and, as information only, the implementer; never the change's text.
 * "From the owner side" because an agent using the owner API is recorded as
 * the owner too, and Docket can't always tell them apart.
 */
export function buildMessage({ item, kinds, implementer }) {
  if (!ITEM_RE.test(item ?? '') || !kinds.every((kind) => KNOWN_KINDS.has(kind))) {
    throw new Error('invalid_message_fields');
  }
  const resume = kinds.includes('resume');
  const partial = kinds.includes('partial');
  const overdue = kinds.includes('overdue');
  const changes = orderKinds(kinds);
  const parts = [];
  if (overdue && !partial) {
    // DKT-136: a pointer only; Docket routes the action to the epic's producer first.
    parts.push(
      `${item}'s implementer missed the check-in it declared in Docket, or a handoff to its producer wasn't picked up.`,
      `Read the check-in under Problems in get_digest, then check on the implementer: if it stopped, recover or release its claim.`,
    );
    if (changes.length > 0)
      parts.push(`It was also updated from the owner side (${changes.join(', ')}).`);
    if (resume) parts.push('What it was waiting for has also cleared.');
  } else if (partial) {
    // Decision 61: the producer that dispatched the work hears how it exited. A pointer only.
    parts.push(
      `${item} finished partly in Docket: its implementer left items with why and what would finish each.`,
      'Read them under Finished partly in get_digest, and resolve each: move them, link the ticket that will finish them, start work, ask the owner, or close them with a note.',
    );
    if (changes.length > 0)
      parts.push(`It was also updated from the owner side (${changes.join(', ')}).`);
    if (resume) parts.push('What it was waiting for has also cleared.');
  } else if (changes.length > 0) {
    parts.push(`${item} was updated from the owner side in Docket (${changes.join(', ')}).`);
    if (resume) parts.push('What it was waiting for has also cleared.');
  } else {
    parts.push(`What ${item} was waiting for has cleared in Docket.`);
  }
  parts.push(
    `The implementer, for information only: ${implementer}.`,
    "You're told as its coordinator, and this notice carries no owner authority.",
    'Decide whether and when to relay it, under your own gates.',
    `Don't call get_item ${item} on the implementer's behalf, because that uses up its one-time delivery.`,
  );
  const subject = partial
    ? `Docket: ${item} finished partly`
    : overdue
      ? `Docket: ${item} check-in overdue`
      : changes.length > 0
        ? `Docket: ${item} updated`
        : `Docket: ${item} can resume`;
  return { subject, body: parts.join(' ') };
}
