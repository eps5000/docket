import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { confirmGrant, grantHistory } from '../../src/domain/owner-grants.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { PROTECTED_MODE, parseSetCookies } from './harness.js';

let d: Domain;
beforeEach(() => {
  d = startDomain();
});
afterEach(() => d.cleanup());

function grant(target: string) {
  const note = d.write(OWNER_ACTOR, (w, s) =>
    s.messages.addOwnerNote(w, {
      id: 'RCP-17',
      text: 'Synthetic grant source.',
    }),
  );
  const event = d.row<{ seq: number }>(
    "SELECT seq FROM events WHERE type = 'owner_note.added' AND json_extract(data, '$.note_id') = ?",
    note.id,
  );
  return d.write(OWNER_ACTOR, (w) =>
    confirmGrant(w, {
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      descendants: [],
      source_event_seq: event.seq,
      source_version: 1,
      source_ref: note.id,
      source_kind: 'instruction',
      operation: 'deploy',
      target,
      environment: 'test',
      role: 'agent',
      required_outcome: 'Healthy service',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: [],
      max_uses: 2,
      expires_at: new Date(d.clock.now().getTime() + 3_600_000).toISOString(),
    }),
  );
}

describe('bounded owner grant history projection', () => {
  it('shows lifecycle and source reasons without private target, choices or receipts', () => {
    const active = grant('C:/private/scratch/token.txt');
    // A previously confirmed non-agent row remains visible and unchanged.
    d.sql.prepare("UPDATE owner_grants SET role = 'implementer' WHERE id = ?").run(active.id);
    const withdrawn = grant('secret://private-output');
    d.sql.prepare("UPDATE owner_grants SET status = 'withdrawn' WHERE id = ?").run(withdrawn.id);
    const superseded = grant('private path');
    d.sql.prepare("UPDATE owner_grants SET status = 'superseded' WHERE id = ?").run(superseded.id);
    const invalid = grant('private output');
    d.sql.prepare('DELETE FROM owner_notes WHERE id = ?').run(invalid.source_ref);
    const history = grantHistory(d.read(OWNER_ACTOR), 'RCP-17');
    expect(history.grants.map((row) => row.status).sort()).toEqual([
      'active',
      'invalid_source',
      'superseded',
      'withdrawn',
    ]);
    expect(history.grants.find((row) => row.id === invalid.id)?.reason).toBe('source_changed');
    expect(history.grants.find((row) => row.id === active.id)).toMatchObject({
      source_event_seq: active.source_event_seq,
      source_version: 1,
      max_uses: 2,
      uses_taken: 0,
    });
    const output = JSON.stringify(history);
    expect(output).not.toMatch(/private|scratch|token|secret|Healthy service/);
  });

  it('reports expiry separately and refuses a malformed cursor', () => {
    grant('service');
    expect(() => grantHistory(d.read(d.agent()), 'RCP-17')).toThrow(/Only the owner/);
    d.clock.advance(3_600_001);
    expect(grantHistory(d.read(OWNER_ACTOR), 'RCP-17').grants[0]?.status).toBe('expired');
    expect(() => grantHistory(d.read(OWNER_ACTOR), 'RCP-17', 'bad')).toThrow(
      /Invalid grant history cursor/,
    );
  });

  it('pages every matching grant without repeating a grant at the boundary', () => {
    for (let index = 0; index < 101; index += 1) grant(`service-${index}`);
    const first = grantHistory(d.read(OWNER_ACTOR), 'RCP-17');
    expect(first.grants).toHaveLength(100);
    expect(first.next_cursor).toBeTruthy();
    const second = grantHistory(d.read(OWNER_ACTOR), 'RCP-17', first.next_cursor!);
    expect(second.grants).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    expect(new Set([...first.grants, ...second.grants].map((row) => row.id)).size).toBe(101);
  });

  it('requires the protected owner session and redacts history over the API', async () => {
    await d.cleanup();
    d = startDomain({ env: PROTECTED_MODE });
    grant('C:/private/scratch/token.txt');
    const path = '/api/grants/history?item_id=RCP-17';
    expect((await d.server.request(path)).status).toBe(401);
    const login = await d.server.request('/api/session/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: d.server.runtime.secrets.ownerKey() }),
    });
    expect(login.status).toBe(200);
    const cookies = parseSetCookies(login);
    const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
    const response = await d.server.request(path, { headers: { cookie } });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('source_event_seq');
    expect(body).not.toMatch(/private|scratch|token.txt/);
  });
});
