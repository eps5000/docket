/**
 * The owner's approval of an onboarding's workflow kit (DKT-60 FR-207; DKT-56
 * onboarding modes §1.3, §2.3; BUILD_SPEC §5.20): *Approve and install* and
 * *Approve without installing* on the Needs you review card, both
 * `POST /api/onboarding/:id/kit`. The card's own button decides whether the
 * install dialog opens; the server does the same either way.
 *
 * In one write, owner only, on a finished session whose agent reported a kit:
 * 1. **Mode switch** (`mode`, before approval only): to existing, Docket
 *    creates the reconciliation ticket (or keeps an open one) and puts the
 *    Transition section naming it into the session's pending notes proposal;
 *    to fresh, it cancels the ticket this onboarding made and takes the
 *    section out. After approval there is no switch (owner answer 9).
 * 2. **Notes:** the session's pending Workflow notes proposal is approved
 *    ("proposed by <agent> · approved by owner"). Saved notes are the
 *    approval that lifts the default's owner-only switches (seam 2).
 * 3. **Project fields:** `workflow_mode`, `kit_approved_at`, `constitution_path`.
 * 4. **Reconciliation ticket** (existing mode): moved to Ready by the owner,
 *    since its creator (Docket) never readies it.
 * 5. **Seeds:** the constitution and project paragraph, with the owner's
 *    inline edits (saved as new versions of the kit documents), returned as
 *    the install dialog's prefill. Writing them is the install's job
 *    (installs.ts): once, only where absent, never in the manifest.
 *
 * Recorded as `onboarding.kit_approved`, which `sessionKit` reads for the
 * approved mode, ticket and date. Calling it again after approval writes
 * nothing and returns the prefill again (a switch then is `conflict`).
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  ToolError,
  WORKFLOW_KEY,
  type InstallSeeds,
  type OnboardingKitInput,
  type OnboardingKitResponse,
  type OnboardingSessionKit,
  type RouteBody,
  type RouteParams,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { In, OwnerOut, ServiceDeps } from './contracts.js';
import { createReconciliationTicket, openReconciliation } from './reconciliation.js';
import type { WriteContext } from './write.js';

/** What onboarding.ts lends the approval: its session reads and the Transition step. */
export interface KitHelpers {
  session(db: Db, id: string): { id: string; project_key: string; state: string } | undefined;
  kit(db: Db, id: string): OnboardingSessionKit | undefined;
  stored(db: Db, id: string): OnboardingKitInput | undefined;
  workflowProposal(db: Db, session: { id: string; project_key: string }): string | null;
  addTransition(w: WriteContext, proposalId: string | null, ticket: string, paths: string[]): void;
  toSession(db: Db, id: string): OnboardingKitResponse['session'];
}

type KitInput = RouteParams<'onboarding.kit'> & RouteBody<'onboarding.kit'>;

/** The latest version's text of a document, or null (no document, or not readable). */
export function documentText(db: Db, docsRoot: string, documentId: string | null): string | null {
  if (!documentId) return null;
  const row = db.sqlite
    .prepare(
      'SELECT path FROM document_versions WHERE document_id = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(documentId) as { path: string } | undefined;
  if (!row) return null;
  const root = resolve(docsRoot);
  const full = resolve(root, row.path);
  const rel = relative(root, full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  try {
    return readFileSync(full, 'utf8');
  } catch {
    return null;
  }
}

/** The notes without their Transition section (DKT-56 §3.2), for a switch to fresh. */
export function withoutTransitionSection(notes: string): string {
  const lines = notes.split('\n');
  const at = lines.findIndex((l) => /^#{1,6}\s.*Transition \(remove when /.test(l));
  if (at === -1) return notes;
  let end = lines.findIndex((l, n) => n > at && /^#{1,2}\s/.test(l));
  if (end === -1) end = lines.length;
  return `${[...lines.slice(0, at), ...lines.slice(end)].join('\n').replace(/\s+$/, '')}\n`;
}

const pendingProposal = (db: Db, id: string | null) =>
  id
    ? (db.sqlite
        .prepare(
          "SELECT id, content FROM agent_file_proposals WHERE id = ? AND file_key = ? AND state = 'pending'",
        )
        .get(id, WORKFLOW_KEY) as { id: string; content: string } | undefined)
    : undefined;

export function approveKit(
  w: WriteContext,
  deps: ServiceDeps,
  h: KitHelpers,
  input: KitInput,
): OwnerOut<OnboardingKitResponse> {
  if (w.actor.kind !== 'owner') {
    throw new ToolError('forbidden', 'Only the owner approves a workflow kit.');
  }
  const row = h.session(w.db, input.id);
  const project =
    row &&
    (w.db.sqlite
      .prepare('SELECT id, key, name FROM projects WHERE key = ? AND deleted_at IS NULL')
      .get(row.project_key) as { id: string; key: string; name: string } | undefined);
  if (!row || !project) throw new ToolError('not_found', `No onboarding session ${input.id}.`);
  if (row.state === 'in_progress') {
    throw new ToolError(
      'conflict',
      `The onboarding of ${project.key} is still in progress; approve its kit once it finishes.`,
      { current: h.toSession(w.db, row.id) },
    );
  }
  const kit = h.kit(w.db, row.id);
  const stored = h.stored(w.db, row.id);
  if (!kit || !stored) {
    throw new ToolError(
      'validation',
      `The onboarding of ${project.key} reported no workflow kit, so there is nothing to approve. Review its notes proposal on Agent files instead.`,
    );
  }
  const docsRoot = deps.config.paths.docs;
  const seedsFrom = (k: OnboardingSessionKit): InstallSeeds => {
    // Only versioned kit documents can become seeds. In particular, a repeat
    // request after approval must not substitute unsaved text into the prefill.
    const constitution = documentText(w.db, docsRoot, k.constitution_document_id);
    const paragraph = documentText(w.db, docsRoot, k.paragraph_document_id);
    return {
      ...(constitution?.trim() && k.constitution_path
        ? { constitution: { path: k.constitution_path, content: constitution } }
        : {}),
      ...(paragraph?.trim() ? { agents_paragraph: { content: paragraph } } : {}),
    };
  };

  // Approved already: no switch, nothing written; the prefill again for another install.
  if (kit.approved_at) {
    if (input.mode && input.mode !== kit.mode) {
      throw new ToolError(
        'conflict',
        `The kit of ${project.key} was approved as ${kit.mode} on ${kit.approved_at.slice(0, 10)}; the mode can't be switched after approval.`,
        { current: h.toSession(w.db, row.id) },
      );
    }
    return {
      session: h.toSession(w.db, row.id),
      install: { project: project.key, seeds: seedsFrom(kit) },
      reconciliation_item_id: kit.reconciliation_item_id,
    };
  }

  const services = deps.services();
  const proposalId = h.workflowProposal(w.db, row);
  const mode = input.mode ?? kit.mode;
  let ticket = kit.reconciliation_item_id;
  const paths = (stored.inputs?.length ? stored.inputs : stored.signals).map((i) => i.path);

  // 1. The mode switch (DKT-56 §1.3): mechanical, so no agent is needed.
  if (mode !== kit.mode && mode === 'existing') {
    ticket = openReconciliation(w.db, project.key);
    if (!ticket) {
      ticket = createReconciliationTicket(w, services, {
        project: project.key,
        name: project.name,
        inputs: stored.inputs?.length ? stored.inputs : stored.signals,
        source: 'onboarding',
        source_line: `onboarding ${row.id}`,
      });
    }
    if (ticket) h.addTransition(w, proposalId, ticket, paths);
  } else if (mode !== kit.mode && mode === 'fresh') {
    if (ticket) {
      const own = w.db.sqlite
        .prepare("SELECT status, description_md FROM items WHERE id = ? AND status = 'planning'")
        .get(ticket) as { status: string; description_md: string } | undefined;
      if (own?.description_md.includes(`onboarding ${row.id}`)) {
        services.items.setStatus(w, {
          id: ticket,
          status: 'canceled',
          reason: `You switched the onboarding of ${project.name} to a fresh project, so there is nothing to reconcile.`,
        } as In<'set_status'>);
      } else {
        w.warn(`${ticket} was not made by this onboarding, so Docket left it as it is.`);
      }
    }
    ticket = null;
    const p = pendingProposal(w.db, proposalId);
    if (p) {
      const next = withoutTransitionSection(p.content);
      if (next !== p.content) w.update('agent_file_proposals', p.id, { content: next });
    }
  }

  // Inline edits become new versions of the kit documents, so the record shows what was approved.
  const saveEdit = (documentId: string | null, name: string, text: string | undefined) => {
    if (text === undefined || !documentId) return;
    if (documentText(w.db, docsRoot, documentId) === text) return;
    services.documents.put(w, {
      project: project.key,
      kind: 'planning',
      name,
      content_text: text,
    } as In<'put_document'>);
  };
  saveEdit(kit.constitution_document_id, 'kit-constitution.md', input.constitution);
  saveEdit(kit.paragraph_document_id, 'kit-agents-paragraph.md', input.agents_paragraph);

  // 2. The notes proposal: saving the notes lifts the owner-only switches (seam 2).
  const pending = pendingProposal(w.db, proposalId);
  if (pending) {
    services.agentProposals.approve(w, { id: pending.id });
  } else if (proposalId) {
    w.warn(
      `The Workflow notes proposal ${proposalId} was already decided, so the kit approval left the notes as they are.`,
    );
  }

  // 3. The project's kit fields.
  w.update('projects', project.id, {
    workflow_mode: mode,
    kit_approved_at: w.now,
    constitution_path: kit.constitution_path,
  });

  // 4. The reconciliation ticket: the owner's own move to Ready.
  if (ticket) {
    const status = (
      w.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(ticket) as
        { status: string } | undefined
    )?.status;
    if (status === 'planning') {
      try {
        services.items.setStatus(w, { id: ticket, status: 'ready' } as In<'set_status'>);
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
        w.warn(`${ticket} stays in Planning: ${err.message}`);
      }
    }
  }

  w.event({
    type: 'onboarding.kit_approved',
    summary: `You approved the workflow kit of ${project.name} (${mode} project)`,
    project_key: project.key,
    data: {
      onboarding_session: row.id,
      mode,
      ...(mode !== kit.mode ? { switched_from: kit.mode } : {}),
      reconciliation_item_id: ticket,
      proposal_id: pending?.id ?? null,
      constitution_path: kit.constitution_path,
    },
    objects: [
      { kind: 'onboarding', id: row.id },
      { kind: 'project', id: project.key },
      ...(ticket ? [{ kind: 'item' as const, id: ticket }] : []),
    ],
  });

  const after = h.kit(w.db, row.id)!;
  return {
    session: h.toSession(w.db, row.id),
    install: { project: project.key, seeds: seedsFrom(after) },
    reconciliation_item_id: ticket,
  };
}
