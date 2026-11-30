import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  INSTALL_CLIENT_LABELS,
  templateVersionLabel,
  type InstallSeeds,
  type OnboardingSession,
  type OnboardingSessionKit,
  type WorkflowMode,
} from '@docket/shared';
import { Button, Callout, Card, CardHeader } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { useShell } from '../../app/ShellState';
import { queryKeys } from '../../lib/api';
import { formatDay, plural } from '../../lib/format';
import { diffStats, lineDiff } from '../../lib/lineDiff';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showToast } from '../../lib/undo';
import { HelpLink } from '../../help/HelpLink';
import { InstallDialog, useInstallState } from '../agent-files/AgentInstall';
import { DiffView } from '../agent-files/DiffView';

const agentOf = (startedBy: string) => startedBy.split(' · ')[0] ?? startedBy;
const TEMPLATE_WORKFLOW = 'template:workflow';
const withoutComment = (text: string) => text.replace(/^\s*<!--[\s\S]*?-->\s*/, '');

/**
 * The parts of a kit text still to fill in (DKT-56 §2.3: listed, not
 * hidden): for each line holding `<fill in>`, the label before its colon,
 * else the nearest heading, else the line itself.
 */
export function fillIns(text: string): string[] {
  const out: string[] = [];
  let heading: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) heading = h[1]!.replace(/[*_`]/g, '').trim();
    if (!/<fill in/i.test(line)) continue;
    const before = line.split(/<fill in/i)[0]!;
    const label = /^[\s>*-]*(?:\d+[.)]\s*)?([^:]{2,60}):/.exec(before.replace(/[*_`]/g, ''))?.[1];
    const name = (label ?? heading ?? line.replace(/<fill in[^>]*>/gi, '…')).trim().slice(0, 60);
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** "Fresh project: no workflow material found." or "Existing project: found …". */
export function modeLine(kit: OnboardingSessionKit, mode: WorkflowMode): string {
  const found = kit.signals.map((s) => `${s.kind} (${s.path})`).join(', ');
  if (mode === 'existing') {
    return found ? `Existing project: found ${found}.` : 'Existing project.';
  }
  return found
    ? `Fresh project. Signals noted: ${found}.`
    : 'Fresh project: no workflow material found.';
}

/**
 * The onboarding review cards (UI_SPEC §6.7d; FR-139; decision 31): one per
 * onboarding ready for review, "<Project> was set up by <agent> · review".
 * The counts link to filtered views (Work with only the items the session
 * created or enriched; Settings for documents and decisions; the proposal),
 * then the agent's summary and questions, the **Workflow kit** (DKT-60
 * FR-207, when the agent reported one), *Install agent files* (B25's install
 * for that project) and *Mark reviewed*, which covers only the imported work.
 */
export function OnboardingReviews({ sessions }: { sessions: readonly OnboardingSession[] }) {
  if (sessions.length === 0) return null;
  return (
    <div className="mb" data-card="onboarding-reviews">
      {sessions.map((s) => (
        <OnboardingCard key={s.id} session={s} />
      ))}
    </div>
  );
}

function OnboardingCard({ session: s }: { session: OnboardingSession }) {
  const qc = useQueryClient();
  const { scope, setScope } = useShell();
  const [installing, setInstalling] = useState<{ seeds?: InstallSeeds } | null>(null);
  const [busy, setBusy] = useState(false);
  const agent = agentOf(s.started_by);
  const c = s.changes;
  /** Work shows the shell's scope: follow the card's project unless All projects already covers it. */
  const followProject = () => {
    if (scope !== 'all' && scope !== s.project) setScope(s.project);
  };
  const work = (change: 'created' | 'enriched') =>
    // Done items too (B43): an onboarding (a Jira import) often brings in finished work.
    paths.work({ layout: 'list', onboarding: s.id, onboarding_change: change, show: 'done' });
  const markReviewed = async () => {
    setBusy(true);
    try {
      await runOwnerMutation(() => apiClient['onboarding.reviewed']({ params: { id: s.id } }), {
        success: `Marked the onboarding of ${s.project_name} reviewed.`,
        refetch: [queryKeys.needsYou({ scope }), queryKeys.bootstrap()],
      });
      await qc.invalidateQueries({ queryKey: queryKeys.all });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Couldn’t mark it reviewed. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const titleId = `onb-${s.id}`;
  return (
    <Card className="onb-card" data-onboarding={s.id}>
      <CardHeader
        title={
          <span id={titleId}>
            {s.project_name} was set up by {agent} · review
          </span>
        }
        extra={<HelpLink anchor="needs-you.onboarding" />}
      />
      <div className="pad" style={{ paddingTop: 0 }}>
        <ul className="onb-counts" aria-label="What the onboarding changed">
          <li>
            <Link to={work('created')} onClick={followProject} data-onb-link="created">
              <b>{c.created}</b> created
            </Link>
          </li>
          <li>
            <Link to={work('enriched')} onClick={followProject} data-onb-link="enriched">
              <b>{c.enriched}</b> enriched
            </Link>
          </li>
          <li>
            <Link to={paths.settings()} data-onb-link="documents">
              <b>{c.documents}</b> {c.documents === 1 ? 'document' : 'documents'}
            </Link>
          </li>
          <li>
            <Link to={paths.settings()} data-onb-link="decisions">
              <b>{c.decisions}</b> {c.decisions === 1 ? 'decision' : 'decisions'}
            </Link>
          </li>
          <li>
            <b>{c.proposals}</b> {c.proposals === 1 ? 'proposal' : 'proposals'}
          </li>
        </ul>
        {s.summary && <p className="onb-summary">{s.summary}</p>}
        {s.questions.length > 0 && (
          <>
            <div className="src">{plural(s.questions.length, 'open question')}</div>
            <ul className="onb-questions">
              {s.questions.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ul>
          </>
        )}
        {s.kit ? (
          <KitSection session={s} kit={s.kit} onInstall={(seeds) => setInstalling({ seeds })} />
        ) : (
          <div className="src">
            {s.workflow_proposal_id ? (
              <>
                Workflow notes proposed.{' '}
                <Link
                  to={`${paths.agentFiles({ project: s.project })}#proposals`}
                  data-onb-link="workflow"
                >
                  Review the proposal
                </Link>
              </>
            ) : (
              'No Workflow notes proposed.'
            )}
          </div>
        )}
      </div>
      <div className="cardfoot">
        <span className="src">
          {plural(c.created + c.enriched, 'item')} in {s.project} · nothing was made Ready
        </span>
        <div className="row" style={{ gap: 6 }}>
          <Button size="sm" onClick={() => setInstalling({})} aria-describedby={titleId}>
            Install agent files
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void markReviewed()}
            aria-describedby={titleId}
          >
            Mark reviewed
          </Button>
        </div>
      </div>
      {installing && (
        <InstallDialog
          project={s.project}
          projectName={s.project_name}
          {...(installing.seeds ? { seeds: installing.seeds } : {})}
          onClose={() => setInstalling(null)}
        />
      )}
    </Card>
  );
}

/** A kit document's latest text (the card knows it by document ID). */
function useKitDocument(id: string | null) {
  return useQuery({
    queryKey: [...queryKeys.onboarding(), 'kit-document', id],
    queryFn: async () => {
      const res = await fetch(`/api/documents/${encodeURIComponent(id!)}/content`, {
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(`Couldn’t load the document (HTTP ${res.status}).`);
      return res.text();
    },
    enabled: !!id,
  });
}

/**
 * The card's **Workflow kit** (DKT-56 §2.3; UI_SPEC §6.7d): the mode with its
 * signals and *Treat as fresh* / *Treat as existing* (before approval only),
 * the notes diffed against Docket's default, the constitution and paragraph
 * with their fill-ins listed (preview and inline edit), the role guidance,
 * the install target, then *Approve and install* and *Approve without
 * installing*.
 */
function KitSection({
  session: s,
  kit,
  onInstall,
}: {
  session: OnboardingSession;
  kit: OnboardingSessionKit;
  onInstall: (seeds: InstallSeeds) => void;
}) {
  const qc = useQueryClient();
  const headingId = useId();
  const approved = kit.approved_at !== null;
  const [mode, setMode] = useState<WorkflowMode>(kit.mode);
  const [open, setOpen] = useState<'notes' | 'constitution' | 'paragraph' | null>(null);
  const [edits, setEdits] = useState<{ constitution?: string; agents_paragraph?: string }>({});
  const [editing, setEditing] = useState<'constitution' | 'paragraph' | null>(null);
  const [busy, setBusy] = useState(false);

  const template = useQuery({
    queryKey: queryKeys.agentFile(TEMPLATE_WORKFLOW),
    queryFn: () => apiClient['agentFiles.get']({ params: { key: TEMPLATE_WORKFLOW }, query: {} }),
  });
  const defaultText = withoutComment(
    template.data?.layers[template.data.effective_layer]?.versions[0]?.content ?? '',
  );
  const label = templateVersionLabel(TEMPLATE_WORKFLOW, defaultText) ?? 'Docket’s default';
  const proposalsQuery = { project: s.project };
  const proposals = useQuery({
    queryKey: queryKeys.proposals(proposalsQuery),
    queryFn: () => apiClient['proposals.list']({ query: proposalsQuery }),
    enabled: !!s.workflow_proposal_id,
  });
  const proposal = proposals.data?.proposals.find((p) => p.id === s.workflow_proposal_id) ?? null;
  const projectLines =
    proposal && defaultText ? diffStats(lineDiff(defaultText, proposal.content)).added : null;

  const constitutionDoc = useKitDocument(kit.constitution_document_id);
  const paragraphDoc = useKitDocument(kit.paragraph_document_id);
  const constitution = edits.constitution ?? constitutionDoc.data ?? null;
  const paragraph = edits.agents_paragraph ?? paragraphDoc.data ?? null;

  const filesQuery = { project: s.project };
  const files = useQuery({
    queryKey: queryKeys.agentFiles(filesQuery),
    queryFn: () => apiClient['agentFiles.list']({ query: filesQuery }),
  });
  const skills = (files.data?.files ?? []).filter(
    (f) => f.key.startsWith('skill:') && !f.key.includes('--'),
  ).length;
  const installsQuery = { project: s.project };
  const installs = useQuery({
    queryKey: queryKeys.installs(installsQuery),
    queryFn: () => apiClient['installs.list']({ query: installsQuery }),
  });
  const target = installs.data?.installs.find((r) => r.target_kind === 'repo' && r.path)?.path;
  const state = useInstallState(s.project, target ?? undefined);
  const clients = (state.data?.defaults ?? []).map((c) => INSTALL_CLIENT_LABELS[c]).join(', ');

  const approve = async (install: boolean) => {
    setBusy(true);
    try {
      const out = await runOwnerMutation(
        () =>
          apiClient['onboarding.kit']({
            params: { id: s.id },
            body: {
              ...(mode !== kit.mode && !approved ? { mode } : {}),
              ...(edits.constitution !== undefined ? { constitution: edits.constitution } : {}),
              ...(edits.agents_paragraph !== undefined
                ? { agents_paragraph: edits.agents_paragraph }
                : {}),
            },
          }),
        {
          success: approved
            ? `The kit of ${s.project_name} is approved; install it into its repo.`
            : `Approved the workflow kit of ${s.project_name}.`,
          refetch: [queryKeys.onboarding()],
        },
      );
      void qc.invalidateQueries({ queryKey: queryKeys.all });
      if (out && install) onInstall(out.install.seeds);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Couldn’t approve the kit. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const constitutionFills = constitution ? fillIns(constitution) : [];
  const paragraphFills = paragraph ? fillIns(paragraph) : [];
  const toggle = (part: 'notes' | 'constitution' | 'paragraph') =>
    setOpen(open === part ? null : part);

  return (
    <section className="onb-kit" aria-labelledby={headingId} data-onb-kit={mode}>
      <div className="row wrap" style={{ gap: 8, alignItems: 'baseline' }}>
        <span className="grow" data-onb-mode={mode}>
          {modeLine(kit, mode)}
        </span>
        {!approved && (
          <Button
            size="sm"
            data-onb-switch={mode === 'fresh' ? 'existing' : 'fresh'}
            onClick={() => setMode(mode === 'fresh' ? 'existing' : 'fresh')}
          >
            {mode === 'fresh' ? 'Treat as existing' : 'Treat as fresh'}
          </Button>
        )}
      </div>
      {!approved && mode !== kit.mode && (
        <div className="src" role="status" data-onb-switch-note="">
          {mode === 'existing'
            ? 'When you approve, Docket creates the reconciliation ticket and adds the Transition section to the proposed notes.'
            : `When you approve, Docket cancels ${kit.reconciliation_item_id ?? 'the reconciliation ticket'} and removes the Transition section from the proposed notes.`}
        </div>
      )}
      <h4 id={headingId} className="onb-kit-title">
        Workflow kit · based on {label}
      </h4>
      <dl className="onb-kit-rows">
        <dt>Workflow notes</dt>
        <dd data-kit-part="notes">
          {proposal ? (
            <>
              <span>
                {label}
                {projectLines !== null && ` + ${plural(projectLines, 'project line')}`}
              </span>{' '}
              <button
                type="button"
                className="linkbtn"
                aria-expanded={open === 'notes'}
                onClick={() => toggle('notes')}
              >
                Show changes
              </button>{' '}
              {!approved && (
                <Link to={`${paths.agentFiles({ project: s.project })}#proposals`}>Edit</Link>
              )}
            </>
          ) : s.workflow_proposal_id ? (
            <span className="src">The proposal was already decided.</span>
          ) : (
            <span className="src">None proposed: the project keeps its own notes.</span>
          )}
          {open === 'notes' && proposal && (
            <DiffView
              from={defaultText}
              to={proposal.content}
              label={`Proposed notes against ${label}`}
            />
          )}
        </dd>
        <dt>Constitution</dt>
        <dd data-kit-part="constitution">
          {kit.constitution_document_id ? (
            <KitText
              text={constitution}
              fills={constitutionFills}
              head={<code>{kit.constitution_path}</code>}
              name="constitution"
              open={open === 'constitution'}
              editing={editing === 'constitution'}
              locked={approved}
              onToggle={() => toggle('constitution')}
              onEdit={() => setEditing(editing === 'constitution' ? null : 'constitution')}
              onChange={(t) => setEdits({ ...edits, constitution: t })}
            />
          ) : (
            <span className="src">
              <code>{kit.constitution_path}</code> · the project’s own; none proposed
            </span>
          )}
        </dd>
        <dt>AGENTS.md paragraph</dt>
        <dd data-kit-part="paragraph">
          {kit.paragraph_document_id ? (
            <KitText
              text={paragraph}
              fills={paragraphFills}
              head={<span>above the Docket block</span>}
              name="paragraph"
              open={open === 'paragraph'}
              editing={editing === 'paragraph'}
              locked={approved}
              onToggle={() => toggle('paragraph')}
              onEdit={() => setEditing(editing === 'paragraph' ? null : 'paragraph')}
              onChange={(t) => setEdits({ ...edits, agents_paragraph: t })}
            />
          ) : (
            <span className="src">None proposed: the project keeps its own text.</span>
          )}
        </dd>
        <dt>Role guidance</dt>
        <dd data-kit-part="roles">
          Docket’s default roles and {plural(skills, 'skill')}{' '}
          <Link to={paths.agentFiles({ project: s.project })}>What agents get</Link>
        </dd>
        <dt>Install into</dt>
        <dd data-kit-part="install">
          {target ? <code>{target}</code> : 'the repo folder you choose next'}
          {clients && ` · ${clients}`}
        </dd>
        {kit.reconciliation_item_id && mode === 'existing' && (
          <>
            <dt>Reconciliation</dt>
            <dd data-kit-part="reconciliation">
              <Link to={paths.item(kit.reconciliation_item_id)}>{kit.reconciliation_item_id}</Link>{' '}
              <span className="src">
                {approved ? 'readied when you approved' : 'moves to Ready when you approve'}
              </span>
            </dd>
          </>
        )}
      </dl>
      {approved ? (
        <Callout tone="ok" role="status">
          <div className="row wrap" style={{ gap: 8 }}>
            <span className="grow" data-kit-approved="">
              You approved the kit on {formatDay(kit.approved_at!)} ({kit.mode} project).
            </span>
            <Button size="sm" disabled={busy} onClick={() => void approve(true)}>
              Install the kit
            </Button>
          </div>
        </Callout>
      ) : (
        <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            data-kit-approve="install"
            onClick={() => void approve(true)}
          >
            Approve and install
          </Button>
          <button
            type="button"
            className="linkbtn"
            disabled={busy}
            data-kit-approve="only"
            onClick={() => void approve(false)}
          >
            Approve without installing
          </button>
        </div>
      )}
    </section>
  );
}

/** A kit document's line: its fill-ins, *Preview* and *Edit* (an inline text box). */
function KitText({
  text,
  fills,
  head,
  name,
  open,
  editing,
  locked,
  onToggle,
  onEdit,
  onChange,
}: {
  text: string | null;
  fills: string[];
  head: ReactNode;
  name: string;
  open: boolean;
  editing: boolean;
  locked: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onChange: (text: string) => void;
}) {
  const boxId = useId();
  return (
    <>
      {head}{' '}
      <button type="button" className="linkbtn" aria-expanded={open} onClick={onToggle}>
        Preview
      </button>
      {!locked && (
        <>
          {' '}
          <button type="button" className="linkbtn" aria-expanded={editing} onClick={onEdit}>
            Edit
          </button>
        </>
      )}
      {fills.length > 0 && (
        <div className="src" data-kit-fills={name}>
          {fills.length} to fill in: {fills.join(', ')}
        </div>
      )}
      {open && !editing && (
        <pre className="docpre" tabIndex={0} aria-label={`The proposed ${name}`}>
          {text ?? 'Loading…'}
        </pre>
      )}
      {editing && (
        <>
          <label htmlFor={boxId} className="sr">
            Edit the proposed {name}
          </label>
          <textarea
            id={boxId}
            className="input mono"
            rows={8}
            value={text ?? ''}
            onChange={(e) => onChange(e.target.value)}
          />
        </>
      )}
    </>
  );
}
