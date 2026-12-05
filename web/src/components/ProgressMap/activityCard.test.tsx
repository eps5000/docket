// @vitest-environment jsdom
/**
 * DKT-135 (UI_SPEC §5 "Activity lines", §6.3.4): the map card shows at most
 * two activity lines from the server's reading, the live mark only when the
 * reading is live, and its evidence through a Details button beside (never
 * inside) the card button: click, Enter or Space opens it; Escape closes it
 * and returns focus; a click outside closes it.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { CardActivity, WorkflowState } from '@docket/shared';
import { MapCard } from './MapCard';
import type { MapItem } from './layout';

afterEach(cleanup);

const AT = new Date(Date.now() - 42_000).toISOString();
const DUE = new Date(Date.now() + 20 * 60_000).toISOString();

const reading = (over: Partial<CardActivity> = {}): CardActivity => ({
  kind: 'live',
  live: true,
  line1: { text: 'Live · Implementing' },
  line2: [
    { text: 'Orca', age: AT },
    { text: 'next', clock: DUE },
  ],
  details: [
    { label: 'Status', text: 'In progress · live, observed now' },
    { label: 'Observed', text: 'Orca saw the agent working', at: AT },
  ],
  ...over,
});

const item = (activity: CardActivity | null, over: Partial<MapItem> = {}): MapItem =>
  ({
    id: 'RCP-17',
    project: 'RCP',
    type: 'Implementation',
    title: 'Stop status drift from agent work',
    status: 'progress',
    priority: 1,
    epic: 'RCP-1',
    labels: [],
    blocked: false,
    blocked_by: [],
    unblocks: 0,
    lead: { client: 'claude', label: 'w', run_id: 'run_1', run_state: 'reported' },
    human_review: { declared: 0, ready: 0, approved: 0, deferred: 0 },
    activity,
    ...over,
  }) as MapItem;

const show = (i: MapItem) =>
  render(
    <MemoryRouter>
      <MapCard item={i} />
    </MemoryRouter>,
  );

describe('map card activity lines', () => {
  it('names the engine substatus on hover', () => {
    const workflow: WorkflowState = {
      phase: 'build',
      status: 'progress',
      substatus: 'working',
      next_owner: 'implementer',
      next_action: 'Finish RCP-17',
      blocking: [],
      flags: {
        owner_waits: 0,
        problems: 0,
        pinned: false,
        disagrees: false,
        grandfathered: false,
        planning_historical: false,
        planning_legacy: false,
      },
      definition: { id: 'docket-default', version: 2 },
      token: 'ws1.2.RCP-17.1',
    };
    show(item(null, { workflow_state: workflow }));
    expect(screen.getByRole('button', { name: /RCP-17/ }).getAttribute('title')).toContain(
      'working',
    );
  });
  it('shows two lines under the status, with the live mark, and no lone run-state label', () => {
    const { container } = show(item(reading()));
    const lines = container.querySelectorAll('[data-activity-line]');
    expect(lines).toHaveLength(2);
    expect(lines[0]!.textContent).toBe('Live · Implementing');
    expect(lines[1]!.textContent).toMatch(/^Orca \d+s · next \d\d:\d\d$/);
    expect(container.querySelector('.wa-live .wa-dot')).toBeTruthy();
    // The run state is replaced by the reading: never "reported" on its own.
    expect(container.querySelector('.pm-status')!.textContent).not.toMatch(/reported/);
    // The Details button is a sibling of the card button.
    expect(container.querySelector('button button')).toBeNull();
    expect(container.querySelector('[data-pid="RCP-17"]')!.tagName).toBe('BUTTON');
  });

  it.each([
    ['waiting', 'Waiting for PR CI'],
    ['on_hold', 'On hold · coordinator'],
    ['queued', 'Queued · after RCP-19'],
    ['blocked', 'Blocked · blocker loop'],
    ['unknown', 'Current activity unknown'],
    ['overdue', 'Waiting on producer'],
  ] as const)('%s has no live mark', (kind, text) => {
    const { container } = show(
      item(reading({ kind, live: false, line1: { text }, line2: [{ text: 'Docket', age: AT }] })),
    );
    expect(container.querySelector('[data-activity-line="1"]')!.textContent).toBe(text);
    expect(container.querySelector('.wa-dot')).toBeNull();
    expect(container.querySelector('[data-live]')).toBeNull();
  });

  it('keeps the old card when the server has no reading', () => {
    const { container } = show(item(null, { lead: null, status: 'ready' }));
    expect(container.querySelector('.pm-cardw')).toBeNull();
    expect(container.querySelector('[data-activity-line]')).toBeNull();
  });
});

describe('the evidence disclosure', () => {
  it('opens by keyboard, names its evidence, and Escape returns focus', async () => {
    show(item(reading()));
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Details: evidence for RCP-17' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.focus();
    await user.keyboard('{Enter}');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('region', { name: 'Activity evidence for RCP-17' });
    expect(panel.textContent).toContain('Orca saw the agent working');
    expect(panel.querySelector('time')?.getAttribute('datetime')).toBe(AT);
    await user.keyboard('{Escape}');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
    await user.keyboard(' ');
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('opens by pointer or touch without opening the item, and closes on a click outside', async () => {
    show(item(reading()));
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: /Details/ });
    await user.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.pointerDown(document.body);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // A tap is a click too.
    await user.pointer({ keys: '[TouchA]', target: button });
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });
});
