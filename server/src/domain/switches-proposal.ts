/**
 * The Switches block proposal (DKT-60 FR-102; BUILD_SPEC §5.48). A project
 * whose saved Workflow notes have no `## Switches` block works with Docket's
 * default switches (Ready by producer, solo off, epic run cap 4) without the
 * notes saying so. At startup Docket files one proposal per such project that
 * adds the block with those values, for the owner to approve, edit or decline
 * on Agent files like any agent proposal.
 *
 * Once per project: a project that already had one (pending, approved or
 * declined) never gets another, so a declined proposal stays declined. The
 * marker is the `agent_file.proposed` event's `switches_block` flag. Projects
 * with no notes get none (they raise `workflow_missing` instead), and neither
 * do deleted projects or ones already holding the most pending proposals.
 */
import {
  DOCKET_DEFAULT_SWITCHES,
  WORKFLOW_KEY,
  parseSwitches,
  switchesBlock,
} from '@docket/shared';
import { MAX_PENDING_PER_TARGET } from './agent-proposals.js';
import { currentTarget } from './agent-files.js';
import { newId } from './ids.js';
import type { WriteContext } from './write.js';

/** Who the proposal is from, as the owner's proposal list shows it. */
export const SWITCHES_PROPOSED_BY = 'Docket';

export const SWITCHES_PROPOSAL_REASON =
  "Docket reads three switches from a Switches block, and these notes have none, so Docket's defaults apply: Ready by producer, solo mode off, epic run cap 4. This adds the block with those values so they're visible and you can change them.";

/** The notes with the block added before the first `##` section (else at the end). */
export function withSwitchesBlock(notes: string): string {
  const block = switchesBlock(DOCKET_DEFAULT_SWITCHES);
  const lines = notes.split('\n');
  const at = lines.findIndex((l) => /^\s{0,3}##\s/.test(l));
  if (at === -1) return `${notes.replace(/\s+$/, '')}\n\n${block}\n`;
  return [...lines.slice(0, at), block, '', ...lines.slice(at)].join('\n');
}

function alreadyProposed(w: WriteContext, project: string): boolean {
  return !!w.db.sqlite
    .prepare(
      `SELECT 1 FROM events WHERE type = 'agent_file.proposed' AND project_key = ?
       AND json_extract(data, '$.switches_block') = 1 LIMIT 1`,
    )
    .get(project);
}

/** File the proposals (one write). Returns the projects that got one. */
export function proposeSwitchesBlocks(w: WriteContext): string[] {
  const projects = w.db.sqlite
    .prepare('SELECT key FROM projects WHERE deleted_at IS NULL ORDER BY key')
    .all() as { key: string }[];
  const filed: string[] = [];
  for (const { key } of projects) {
    const notes = currentTarget(w.db, WORKFLOW_KEY, key);
    if (!notes || notes.content.trim() === '') continue;
    if (parseSwitches(notes.content).block) continue;
    if (alreadyProposed(w, key)) continue;
    const pending = (
      w.db.sqlite
        .prepare(
          `SELECT count(*) AS n FROM agent_file_proposals WHERE file_key = ? AND project_key = ? AND state = 'pending'`,
        )
        .get(WORKFLOW_KEY, key) as { n: number }
    ).n;
    if (pending >= MAX_PENDING_PER_TARGET) continue;
    const id = newId('afp', Date.parse(w.now));
    const inverse = w.insert('agent_file_proposals', {
      id,
      project_key: key,
      file_key: WORKFLOW_KEY,
      content: withSwitchesBlock(notes.content),
      reason: SWITCHES_PROPOSAL_REASON,
      based_on_version_id: notes.id,
      run_id: null,
      proposed_by: SWITCHES_PROPOSED_BY,
      state: 'pending',
    });
    w.event({
      type: 'agent_file.proposed',
      summary: `Docket proposed adding a Switches block to the Workflow notes of ${key}`,
      project_key: key,
      data: {
        key: WORKFLOW_KEY,
        project: key,
        proposal_id: id,
        based_on_version_id: notes.id,
        replaced: null,
        switches_block: true,
      },
      objects: [{ kind: 'agent_file_proposal', id }],
      inverse: [inverse],
    });
    filed.push(key);
  }
  return filed;
}
