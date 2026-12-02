import { afterEach, describe, expect, it } from 'vitest';
import { startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
afterEach(async () => {
  await d?.cleanup();
});

function note(text: string) {
  return d.write(d.agent('codex', { label: 'implementer' }), (w, s) =>
    s.evidence.addNote(w, { id: 'RCP-14', text }),
  );
}

describe('DKT-192 receipt notes', () => {
  it('returns one compact event for repeated exact receipt identity, including separate submissions', () => {
    d = startDomain();
    const sha = 'a'.repeat(40);
    const first = note(`Receipt: commit ${sha}`);
    const second = note(`Receipt: commit ${sha} — Pushed to main`);
    expect(second.cursor).toBe(first.cursor);
    const rows = d.rows<{ summary: string; data: string }>(
      "SELECT summary, data FROM events WHERE item_id = 'RCP-14' AND type = 'note.added'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.summary.length).toBeLessThan(120);
    expect(JSON.parse(rows[0]!.data).receipt.key).toBe(`RCP-14:commit:${sha}`);
  });

  it('keeps narrative even when it mentions the same receipt, and keeps older notes', () => {
    d = startDomain();
    const sha = 'b'.repeat(40);
    const old = note(`Legacy account of ${sha}: the review found a missing case.`);
    note(`Receipt: commit ${sha}`);
    const newNarrative = note(`Receipt: commit ${sha} fixed the missing case after review.`);
    expect(newNarrative.cursor).not.toBe(old.cursor);
    expect(
      d
        .rows<{ summary: string }>(
          "SELECT summary FROM events WHERE item_id = 'RCP-14' AND type = 'note.added' ORDER BY seq",
        )
        .map((r) => r.summary),
    ).toContain(`Legacy account of ${sha}: the review found a missing case.`);
  });

  it('projects a compact receipt target into Activity without changing ordinary rows', () => {
    d = startDomain();
    note('An ordinary retained note.');
    note(`Receipt: commit ${'c'.repeat(40)}`);
    const activity = d.services.views.itemDetail(d.read(), { id: 'RCP-14' } as never).activity;
    const receipt = activity.find((row) => row.summary.startsWith('Receipt'));
    expect(receipt?.receipt).toMatchObject({ kind: 'commit', identity: 'c'.repeat(40) });
    expect(
      activity.find((row) => row.summary === 'An ordinary retained note.')?.receipt,
    ).toBeUndefined();
  });

  it('normalizes exact GitHub identities and distinguishes a PR state and action attempt', () => {
    d = startDomain();
    const first = note('Receipt: github-pr Owner/Repo#12:open');
    expect(note('Receipt: github-pr https://github.com/owner/repo/pull/12@open').cursor).toBe(
      first.cursor,
    );
    expect(note('Receipt: github-pr owner/repo#12:merged').cursor).not.toBe(first.cursor);
    const action = note('Receipt: github-action Owner/Repo#987:1');
    expect(
      note('Receipt: github-action https://github.com/owner/repo/actions/runs/987/attempts/1')
        .cursor,
    ).toBe(action.cursor);
    expect(note('Receipt: github-action owner/repo#987:2').cursor).not.toBe(action.cursor);
    expect(
      d.rows("SELECT seq FROM events WHERE item_id = 'RCP-14' AND type = 'note.added'"),
    ).toHaveLength(4);
  });

  it('points at existing structured check and artifact evidence without copying their payloads', () => {
    d = startDomain();
    const check = d.row<{ id: string; version: number }>(
      "SELECT id, version FROM agent_checks WHERE item_id = 'RCP-14' LIMIT 1",
    );
    const checkEvent = note(`Receipt: check ${check.id}@v${check.version} — Check evidence`);
    d.write(d.agent('codex'), (w, s) =>
      s.evidence.linkArtifact(w, {
        id: 'RCP-14',
        kind: 'test',
        label: 'Full test report',
        url: 'https://example.com/report',
      }),
    );
    const artifactEvent = note('Receipt: artifact test:https://example.com/report — Test report');
    const rows = d.rows<{ seq: number; summary: string; data: string }>(
      'SELECT seq, summary, data FROM events WHERE seq IN (?, ?) ORDER BY seq',
      Number(checkEvent.cursor),
      Number(artifactEvent.cursor),
    );
    expect(JSON.parse(rows[0]!.data).receipt).toMatchObject({
      resolved: true,
      target: '/items/RCP-14?tab=checklist',
    });
    expect(JSON.parse(rows[1]!.data).receipt).toMatchObject({
      resolved: true,
      target: 'https://example.com/report',
    });
    expect(rows.map((r) => r.summary).join(' ')).not.toContain('Full test report');
  });

  it('keeps malformed or explanatory receipt-looking text as full narrative', () => {
    d = startDomain();
    const texts = [
      'Receipt: github-pr https://evil.example/owner/repo/pull/12@merged',
      'Receipt: commit abcdef1',
      `Receipt: commit ${'d'.repeat(40)}\nThis changes the decision.`,
    ];
    texts.forEach(note);
    expect(
      d
        .rows<{ summary: string; data: string }>(
          "SELECT summary, data FROM events WHERE item_id = 'RCP-14' AND type = 'note.added' ORDER BY seq",
        )
        .map((r) => [r.summary, JSON.parse(r.data).receipt]),
    ).toEqual(texts.map((t) => [t, undefined]));
  });

  it('suppresses a repeat across producer and ordinary notes without repeating the digest preview', () => {
    d = startDomain();
    const text = `Receipt: commit ${'e'.repeat(40)} — Reviewed commit`;
    const first = d.write(d.agent('codex'), (w, s) =>
      s.evidence.addNote(w, { id: 'RCP-14', text, to: 'producer' }),
    );
    const second = note(text);
    expect(second.cursor).toBe(first.cursor);
    const digest = d.services.digest.get(d.read(d.agent('codex')), { project: 'RCP' });
    expect(digest.producer_notes?.rows.filter((r) => r.item_id === 'RCP-14')).toHaveLength(1);
    expect(digest.producer_notes?.rows.find((r) => r.item_id === 'RCP-14')?.text).toContain(
      'Receipt',
    );
  });

  it('serializes concurrent submissions and retries with different call keys', async () => {
    d = startDomain();
    const text = `Receipt: commit ${'1'.repeat(40)}`;
    const submissions = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        Promise.resolve().then(() =>
          d.write(
            d.agent(i % 2 ? 'claude' : 'codex'),
            (w, s) => s.evidence.addNote(w, { id: 'RCP-14', text }),
            `retry-${i}`,
          ),
        ),
      ),
    );
    expect(new Set(submissions.map((event) => event.cursor)).size).toBe(1);
    expect(
      d.rows("SELECT seq FROM events WHERE item_id = 'RCP-14' AND type = 'note.added'"),
    ).toHaveLength(1);
  });

  it('keeps secret-looking text out of new receipt notes', () => {
    d = startDomain();
    const input = {
      id: 'RCP-14',
      text: `Receipt: commit ${'f'.repeat(40)} — token ghp_abcdefghijklmnopqrstuvwxyz0123`,
    };
    expect(() =>
      d.server.runtime.write.run(
        { actor: d.agent('codex'), operation: 'add_note', args: input },
        (w) => d.services.evidence.addNote(w, input),
      ),
    ).toThrow(/Looks like a secret/);
    expect(
      d.rows("SELECT seq FROM events WHERE item_id = 'RCP-14' AND type = 'note.added'"),
    ).toHaveLength(0);
  });
});
