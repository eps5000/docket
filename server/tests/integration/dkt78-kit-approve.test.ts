/**
 * DKT-78 (DKT-60 FR-207; DKT-56 onboarding modes §1.3, §2.3): the owner's
 * *Approve and install* on the onboarding card, `POST /api/onboarding/:id/kit`.
 *
 * - It approves the session's notes proposal, records the project's
 *   `workflow_mode`, `kit_approved_at` and `constitution_path`, readies the
 *   reconciliation ticket as the owner, and returns the install prefill with
 *   the seeds (the owner's inline edits saved as new document versions).
 * - *Treat as existing* / *Treat as fresh* switch the mode before approval:
 *   the ticket is created or canceled and the Transition section added or
 *   removed. After approval there is no switch; a repeat writes nothing.
 * - *Mark reviewed* covers only the imported work: it doesn't approve the kit.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { syncBundledFiles } from '../../src/jobs/bundled.js';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { ORIGIN, parseSetCookies } from './harness.js';

type S = Record<string, unknown>;
let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const NOTES = '# Workflow (Docket default 1.0)\n\n## Switches\n\n- Ready authority: producer\n';
const CONSTITUTION = '# New Constitution\n\nMission: <fill in>\n';
const PARAGRAPH = '**New**: a test project. Read the Workflow notes first.';

async function start() {
  h = await startHarness();
  syncBundledFiles(h.server.runtime);
  const app = h.server.app;
  const req = (path: string, init?: RequestInit) =>
    Promise.resolve(app.request(`${ORIGIN}${path}`, init));
  const res = await req('/api/session/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(res);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (method: string, path: string, body?: unknown) => {
    const r = await req(path, {
      method,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : { 'x-docket-csrf': cookies.docket_csrf!.value }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    const json = (r.headers.get('content-type') ?? '').includes('json');
    return { status: r.status, body: (json && text ? JSON.parse(text) : {}) as S, text };
  };
}

const sql = () => h!.server.runtime.db.sqlite;
const row = <T = S>(q: string, ...args: unknown[]) =>
  sql()
    .prepare(q)
    .get(...args) as T;

/** An agent onboards NEW: proposes notes and the kit documents, then finishes in `mode`. */
async function onboard(mode: 'fresh' | 'existing', opts: { finish?: boolean } = {}) {
  const session = (
    expectOk(await h!.call('onboard_project', { key: 'NEW', name: 'New App' })).structured as S
  ).session_id as string;
  const proposal = (
    expectOk(
      await h!.call('propose_agent_file_change', {
        project: 'NEW',
        file: 'workflow',
        content: NOTES,
        reason: 'The default with New fill-ins.',
        based_on_version_id: null,
      }),
    ).structured as S
  ).proposal_id as string;
  for (const [name, content_text] of [
    ['kit-constitution.md', CONSTITUTION],
    ['kit-agents-paragraph.md', PARAGRAPH],
  ]) {
    expectOk(
      await h!.call('put_document', { project: 'NEW', kind: 'planning', name, content_text }),
    );
  }
  if (opts.finish !== false) {
    expectOk(
      await h!.call('finish_onboarding', {
        session_id: session,
        summary: 'Set up.',
        kit: {
          mode,
          signals: mode === 'existing' ? [{ kind: 'constitution', path: 'CONSTITUTION.md' }] : [],
          constitution_path: 'docs/CONSTITUTION.md',
        },
      }),
    );
  }
  return { session, proposal };
}

const notes = (proposal: string) =>
  row<{ state: string; content: string }>(
    'SELECT state, content FROM agent_file_proposals WHERE id = ?',
    proposal,
  );
const projectKit = () =>
  row("SELECT workflow_mode, kit_approved_at, constitution_path FROM projects WHERE key = 'NEW'");
const status = (id: string) => row<{ status: string }>('SELECT status FROM items WHERE id = ?', id);

describe('Approve and install (FR-207)', () => {
  it('fresh: approves the notes, records the kit fields, returns the seeds with the owner’s edits', async () => {
    const owner = await start();
    const { session, proposal } = await onboard('fresh');
    const edited = `${PARAGRAPH} Edited by the owner.`;
    const r = await owner('POST', `/api/onboarding/${session}/kit`, { agents_paragraph: edited });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.install).toEqual({
      project: 'NEW',
      seeds: {
        // Text fields are trimmed; the install writes the file with its final newline.
        constitution: { path: 'docs/CONSTITUTION.md', content: CONSTITUTION.trim() },
        agents_paragraph: { content: edited },
      },
    });
    expect(r.body.reconciliation_item_id).toBeNull();
    expect((r.body.session as S).kit).toMatchObject({
      mode: 'fresh',
      approved_at: expect.any(String),
    });
    expect(notes(proposal).state).toBe('approved');
    expect(projectKit()).toEqual({
      workflow_mode: 'fresh',
      kit_approved_at: expect.any(String),
      constitution_path: 'docs/CONSTITUTION.md',
    });
    // Saved notes: the project's own notes and switches apply now (seam 2).
    const wf = await owner('GET', '/api/projects/NEW/workflow');
    expect(wf.body).toMatchObject({ source: 'project', content_md: NOTES });
    // The edit is a new version of the paragraph document.
    expect(
      row<{ n: number }>(
        "SELECT max(v.version_no) AS n FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.project_key = 'NEW' AND d.name = 'kit-agents-paragraph.md'",
      ).n,
    ).toBe(2);
    expect(
      row("SELECT actor_kind FROM events WHERE type = 'onboarding.kit_approved' ORDER BY seq DESC"),
    ).toEqual({ actor_kind: 'owner' });
    // The session is still for review: Mark reviewed stays its own step.
    expect((r.body.session as S).state).toBe('ready_for_review');
  });

  it('existing: readies the reconciliation ticket as the owner', async () => {
    const owner = await start();
    const { session, proposal } = await onboard('existing');
    const ticket = row<{ kit: string }>(
      "SELECT json_extract(data, '$.kit.reconciliation_item_id') AS kit FROM events WHERE type = 'onboarding.finished' ORDER BY seq DESC",
    ).kit;
    expect(status(ticket).status).toBe('planning');
    const r = await owner('POST', `/api/onboarding/${session}/kit`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.reconciliation_item_id).toBe(ticket);
    expect(status(ticket).status).toBe('ready');
    expect(
      row(
        "SELECT actor_kind FROM events WHERE type = 'item.status_changed' AND item_id = ? ORDER BY seq DESC",
        ticket,
      ),
    ).toEqual({ actor_kind: 'owner' });
    expect(notes(proposal).content).toContain(`Transition (remove when ${ticket} is decided)`);
    expect(projectKit()).toMatchObject({ workflow_mode: 'existing' });
  });

  it('Treat as existing: creates the ticket, adds the Transition section, readies it', async () => {
    const owner = await start();
    const { session, proposal } = await onboard('fresh');
    const r = await owner('POST', `/api/onboarding/${session}/kit`, { mode: 'existing' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const ticket = r.body.reconciliation_item_id as string;
    expect(ticket).toMatch(/^NEW-\d+$/);
    expect(status(ticket).status).toBe('ready');
    expect(
      row<{ type_info: string }>('SELECT type_info FROM items WHERE id = ?', ticket).type_info,
    ).toBe('{"kind":"reconciliation"}');
    expect(notes(proposal)).toMatchObject({ state: 'approved' });
    expect(notes(proposal).content).toContain(`Transition (remove when ${ticket} is decided)`);
    expect((r.body.session as S).kit).toMatchObject({
      mode: 'existing',
      reconciliation_item_id: ticket,
    });
    expect(projectKit()).toMatchObject({ workflow_mode: 'existing' });
  });

  it('Treat as fresh: cancels the ticket this onboarding made and removes the Transition section', async () => {
    const owner = await start();
    const { session, proposal } = await onboard('existing');
    const before = notes(proposal).content;
    const ticket = /Transition \(remove when (NEW-\d+) is decided\)/.exec(before)![1]!;
    const r = await owner('POST', `/api/onboarding/${session}/kit`, { mode: 'fresh' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.reconciliation_item_id).toBeNull();
    expect(status(ticket).status).toBe('canceled');
    expect(notes(proposal).content).toBe(NOTES);
    expect((r.body.session as S).kit).toMatchObject({
      mode: 'fresh',
      reconciliation_item_id: null,
    });
    expect(projectKit()).toMatchObject({ workflow_mode: 'fresh' });
  });

  it('after approval there is no switch, and a repeat writes nothing but returns the prefill', async () => {
    const owner = await start();
    const { session } = await onboard('fresh');
    expect((await owner('POST', `/api/onboarding/${session}/kit`, {})).status).toBe(200);
    const events = row<{ n: number }>('SELECT count(*) AS n FROM events').n;
    const switched = await owner('POST', `/api/onboarding/${session}/kit`, { mode: 'existing' });
    expect(switched.status).toBe(409);
    expect((switched.body.error as S).message).toMatch(/can't be switched after approval/);
    const again = await owner('POST', `/api/onboarding/${session}/kit`, {
      constitution: 'Unapproved replacement',
      agents_paragraph: 'Unapproved paragraph',
    });
    expect(again.status).toBe(200);
    expect((again.body.install as S).seeds).toEqual({
      constitution: { path: 'docs/CONSTITUTION.md', content: CONSTITUTION.trim() },
      agents_paragraph: { content: PARAGRAPH },
    });
    expect(row<{ n: number }>('SELECT count(*) AS n FROM events').n).toBe(events);
  });

  it('refuses a session in progress or without a kit; Mark reviewed leaves the kit unapproved', async () => {
    const owner = await start();
    const { session } = await onboard('fresh', { finish: false });
    expect((await owner('POST', `/api/onboarding/${session}/kit`, {})).status).toBe(409);
    expectOk(await h!.call('finish_onboarding', { session_id: session, summary: 'No kit.' }));
    expect((await owner('POST', `/api/onboarding/${session}/kit`, {})).status).toBe(400);
    expect((await owner('POST', '/api/onboarding/onb_nope/kit', {})).status).toBe(404);
    const reviewed = await owner('POST', `/api/onboarding/${session}/reviewed`);
    expect(reviewed.status).toBe(200);
    expect(projectKit()).toEqual({
      workflow_mode: null,
      kit_approved_at: null,
      constitution_path: null,
    });
  });

  it('the card previews a kit document by its ID (latest version)', async () => {
    const owner = await start();
    const { session } = await onboard('fresh');
    await owner('POST', `/api/onboarding/${session}/kit`, { constitution: 'v2 text\n' });
    const doc = row<{ id: string }>(
      "SELECT id FROM documents WHERE project_key = 'NEW' AND name = 'kit-constitution.md'",
    ).id;
    const res = await owner('GET', `/api/documents/${doc}/content`);
    expect(res.status).toBe(200);
    expect(res.text).toBe('v2 text');
    const list = await owner('GET', '/api/onboarding?project=NEW');
    expect(((list.body.sessions as S[])[0]!.kit as S).constitution_document_id).toBe(doc);
  });
});
