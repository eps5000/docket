/**
 * Desktop notifications and the tab title (UI_SPEC §6.7a; FR-068; T085).
 *
 * - **Opt-in:** off until the owner turns it on (Needs you callout or the
 *   Settings switch). The choice lives in `localStorage` (`docket.notifications`).
 * - **What notifies:** new for-you events on the live stream
 *   (`for_you: true`: a packet submitted, a question asked, an onboarding
 *   ready for review (decision 31; UI_SPEC §6.7d)) and unexpected usage still running.
 * - **One tab per browser:** the tab holding the Web Locks lock
 *   `docket-notifications` notifies; the others stay quiet. Seqs already
 *   notified are recorded in `localStorage` (`docket.notified`), so a seq never
 *   notifies twice in this browser, and a burst notifies once per item.
 * - **Already pending:** the stream starts at the current end on page load,
 *   so items that were already for you never notify.
 * - **Privacy:** generated here from notice reads, the stream and `GET /api/needs-you`.
 *   Nothing leaves the machine.
 */
import type { ForYouRow, NeedsYouResponse, OnboardingSession } from '@docket/shared';
import { NOTICE_KIND_WORDS, overviewNoticeWords, type NoticeRecord } from '@docket/shared';
import { apiClient } from '../app/queryClient';
import type { StreamChange } from './api';
import { paths } from './paths';
import { readJson, readString, STORAGE_KEYS, writeJson, writeString } from './persistence';

// ---- Tab title ----

/** `(N) Docket`, or `Docket` when nothing is for you. Works with notifications off. */
export function tabTitle(forYou: number | undefined): string {
  return forYou && forYou > 0 ? `(${forYou}) Docket` : 'Docket';
}

// ---- Preference and permission ----

export type NotifyPref = 'on' | 'off';
export type Permission = 'granted' | 'denied' | 'default' | 'unsupported';

/** The owner's choice, or null before they made one (the callout shows then). */
export function readPref(): NotifyPref | null {
  const v = readString(STORAGE_KEYS.notifications);
  return v === 'on' || v === 'off' ? v : null;
}

export function writePref(pref: NotifyPref): void {
  writeString(STORAGE_KEYS.notifications, pref);
  listeners.forEach((fn) => fn());
}

const listeners = new Set<() => void>();
/** Called when the preference changes in this tab (other tabs get a `storage` event). */
export function onPrefChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function permission(): Permission {
  try {
    return window.Notification?.permission ?? 'unsupported';
  } catch {
    return 'unsupported';
  }
}

/** The Settings status line (UI_SPEC §6.7). */
export function statusLine(pref: NotifyPref | null, perm: Permission, host: string): string {
  if (perm === 'denied') {
    return `Blocked by the browser. Allow notifications for ${host} in your browser settings.`;
  }
  if (perm === 'unsupported') return 'This browser can’t show desktop notifications.';
  return pref === 'on' && perm === 'granted' ? 'On' : 'Off';
}

/** *Turn on*: ask the browser, and remember the answer. */
export async function turnOn(): Promise<Permission> {
  if (permission() === 'unsupported') return 'unsupported';
  let perm = permission();
  if (perm === 'default') {
    try {
      perm = (await window.Notification.requestPermission()) as Permission;
    } catch {
      perm = permission();
    }
  }
  writePref(perm === 'granted' ? 'on' : 'off');
  return perm;
}

export function turnOff(): void {
  writePref('off');
}

// ---- What a notification says (UI_SPEC §6.7a) ----

export interface NotificationText {
  title: string;
  body: string;
  /** Where a click goes in this tab. */
  path: string;
  /** One OS notification per item and kind. */
  tag: string;
}

const truncate = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

export function notificationFor(row: ForYouRow): NotificationText {
  if (row.kind === 'packet') {
    return {
      title: `Handoff ready: ${row.item_id} ${row.title}`,
      body: `${row.to_verify} ${row.to_verify === 1 ? 'thing' : 'things'} to verify · about ${row.estimate}`,
      path: paths.review(row.item_id),
      tag: `tl-packet-${row.item_id}`,
    };
  }
  const asker = row.asked_by.split(' · ')[0] ?? row.asked_by;
  return {
    title: `${asker} asks on ${row.item_id}`,
    body: truncate(row.text, 120),
    path: paths.item(row.item_id),
    tag: `tl-question-${row.item_id}`,
  };
}

/** An onboarding ready for review (decision 31): the click opens Needs you, where its card is. */
export function onboardingNotificationFor(s: OnboardingSession): NotificationText {
  const agent = s.started_by.split(' · ')[0] ?? s.started_by;
  const c = s.changes;
  return {
    title: `Onboarding ready: ${s.project_name}`,
    body: `${agent} set it up · ${c.created} created, ${c.enriched} enriched · review it on Needs you`,
    path: paths.needsYou(),
    tag: `tl-onboarding-${s.id}`,
  };
}

// ---- Dedupe ----

/** Seqs kept in `docket.notified` (the newest; older ones can't come back on the stream). */
const NOTIFIED_KEEP = 200;
/** A burst on one item, or on one entry of questions, notifies once (UI_SPEC §6.7a). */
export const BURST_MS = 30_000;

export function alreadyNotified(seq: number): boolean {
  return readJson<number[]>(STORAGE_KEYS.notified, []).includes(seq);
}

export function markNotified(seq: number): void {
  const seen = readJson<number[]>(STORAGE_KEYS.notified, []);
  if (seen.includes(seq)) return;
  writeJson(STORAGE_KEYS.notified, [...seen, seq].slice(-NOTIFIED_KEEP));
}

const markerPrefix = 'docket.notice.';

function noticeNotification(notice: NoticeRecord, tag: string): NotificationText {
  // Only the heading crosses the desktop boundary. Exclude ticket, bug
  // and subject identifiers even from the wording inputs.
  const safe = {
    ...notice,
    id: '',
    subject: '',
    bug_id: null,
    numbers: notice.numbers && { ...notice.numbers, ticket: undefined },
  };
  return {
    title: NOTICE_KIND_WORDS.unexpected,
    body: overviewNoticeWords(safe, 'all').title,
    tag,
    path: paths.overview(),
  };
}

// ---- The notifier ----

export interface NotifierDeps {
  /** A fresh Needs you for all projects (the row says what to show). */
  fetchNeedsYou: () => Promise<NeedsYouResponse>;
  /** Go to a path in this tab. */
  navigate: (path: string) => void;
  now?: () => number;
}

/**
 * Turns usage notices and for-you stream changes into desktop notifications, in the one tab
 * that claimed the job. `start()` claims (Web Locks, held until `stop()`).
 */
export class Notifier {
  private claimed = false;
  private stopped = false;
  private timer?: number;
  private pending = Promise.resolve();
  private release: (() => void) | null = null;
  private readonly recent = new Map<string, number>();
  private readonly deps: NotifierDeps;

  constructor(deps: NotifierDeps) {
    this.deps = deps;
  }

  get isClaimed(): boolean {
    return this.claimed;
  }

  private claim(): void {
    this.claimed = true;
    void this.refresh();
    this.timer = window.setInterval(() => void this.refresh(), 60_000);
  }

  start(): void {
    this.stopped = false;
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks) {
      // No Web Locks: every tab notifies, and the seq record still dedupes.
      this.claim();
      return;
    }
    void locks
      .request('docket-notifications', { mode: 'exclusive' }, () => {
        if (this.stopped) return;
        this.claim();
        return new Promise<void>((resolve) => {
          this.release = resolve;
        });
      })
      .catch(() => {});
  }

  stop(): void {
    this.stopped = true;
    window.clearInterval(this.timer);
    this.claimed = false;
    this.release?.();
    this.release = null;
  }

  private enabled(): boolean {
    return this.claimed && readPref() === 'on' && permission() === 'granted';
  }

  // The stream and the minute tick can overlap. Never decide from an event
  // payload or an earlier list snapshot, even when a change arrives late.
  private refresh(): Promise<void> {
    if (!this.enabled()) return Promise.resolve();
    this.pending = this.pending
      .then(async () => {
        if (!this.enabled()) return;
        const ids = new Set<string>();
        let cursor: string | undefined;
        // Like Overview, only gaps can precede the newest usage spell.
        do {
          const page = await apiClient['notices.list']({
            query: { scope: 'all', limit: 5, cursor },
          });
          const spell = page.notices.find((n) => n.kind !== 'missing');
          if (
            spell?.kind === 'unexpected' &&
            spell.ended_at === null &&
            spell.acknowledged_at === null
          )
            ids.add(spell.id);
          cursor = spell ? undefined : (page.next_cursor ?? undefined);
        } while (cursor && this.enabled());

        // Include previously sent spells even after they leave the first page.
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith(markerPrefix)) ids.add(key.slice(markerPrefix.length));
        }
        for (const id of ids) {
          if (!this.enabled()) return;
          await this.checkNotice(id);
        }
      })
      .catch(() => {
        // Unavailable data or browser storage is not a notification.
      });
    return this.pending;
  }

  private async checkNotice(id: string): Promise<void> {
    const { notice } = await apiClient['notices.read']({ params: { id } });
    if (!this.enabled() || notice.id !== id) return;
    const tag = markerPrefix + id;
    if (notice.ended_at || notice.acknowledged_at) {
      localStorage.removeItem(tag);
      return;
    }
    if (
      notice.kind !== 'unexpected' ||
      notice.ended_at !== null ||
      notice.acknowledged_at !== null ||
      notice.state === 'grew' ||
      notice.numbers?.prior_at ||
      localStorage.getItem(tag) !== null
    )
      return;
    const text = noticeNotification(notice, tag);
    localStorage.setItem(tag, '1');
    if (!this.show(text)) localStorage.removeItem(tag);
  }

  async handle(change: StreamChange): Promise<NotificationText | null> {
    if (change.type === 'notice.raised' || change.type === 'notice.updated') {
      await this.refresh();
      return null;
    }
    if (!change.for_you || !this.claimed) return null;
    const onboarding = change.type === 'onboarding.finished';
    if (change.type !== 'packet.submitted' && change.type !== 'question.asked' && !onboarding) {
      return null;
    }
    if (readPref() !== 'on' || permission() !== 'granted') return null;
    if (alreadyNotified(change.seq)) return null;
    markNotified(change.seq);
    const now = (this.deps.now ?? Date.now)();
    let view: NeedsYouResponse;
    try {
      view = await this.deps.fetchNeedsYou();
    } catch {
      return null;
    }
    let key: string;
    let text: NotificationText;
    if (onboarding) {
      // Decision 31 (US15, T165): the session's card, if it still waits for review.
      const ids = change.objects.filter((o) => o.kind === 'onboarding').map((o) => o.id);
      const session = (view.onboarding_reviews ?? []).find((s) => ids.includes(s.id));
      if (!session) return null; // Already reviewed by the time we looked.
      key = `onboarding:${session.id}`;
      text = onboardingNotificationFor(session);
    } else {
      const kind = change.type === 'packet.submitted' ? 'packet' : 'question';
      const itemIds = change.objects.filter((o) => o.kind === 'item').map((o) => o.id);
      const questionIds = change.objects.filter((o) => o.kind === 'question').map((o) => o.id);
      const rows: ForYouRow[] = view.for_you_now.filter(
        (r) => r.kind === kind && itemIds.includes(r.item_id),
      );
      // The question this event asked, when it says so; else the item's first.
      const row =
        rows.find((r) => r.kind === 'question' && questionIds.includes(r.question_id)) ?? rows[0];
      if (!row) return null; // Already handled (answered, decided) by the time we looked.
      // DKT-659: all questions of an epic are one entry, so a burst on the
      // entry (the epic and its tickets) notifies once, not once per ticket.
      const entry =
        row.kind === 'question'
          ? view.question_groups?.find((g) => g.needed.some((q) => q.id === row.question_id))
          : undefined;
      key = entry ? `questions:${entry.item_id}` : `${row.kind}:${row.item_id}`;
      text = notificationFor(row);
    }
    const last = this.recent.get(key);
    if (last !== undefined && now - last < BURST_MS) return null;
    this.recent.set(key, now);
    return this.show(text);
  }

  private show(text: NotificationText): NotificationText | null {
    try {
      const n = new window.Notification(text.title, { body: text.body, tag: text.tag });
      n.onclick = () => {
        window.focus();
        this.deps.navigate(text.path);
        n.close();
      };
    } catch {
      return null;
    }
    return text;
  }
}

/** *Send a test notification* (Settings). True when the browser accepted it. */
export function sendTestNotification(): boolean {
  if (permission() !== 'granted') return false;
  try {
    new window.Notification('Docket notifications are on', {
      body: 'You’ll see one when a handoff or an onboarding is ready, or an agent asks you something.',
      tag: 'tl-test',
    });
    return true;
  } catch {
    return false;
  }
}
