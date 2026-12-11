import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import {
  AGENT_SETUP_LIMITS,
  parseSwitches,
  rulesLine,
  templateVersionLabel,
  type AgentFileDetail,
  type Workflow,
} from '@docket/shared';
import {
  Button,
  Callout,
  Card,
  CardHeader,
  Chip,
  EmptyState,
  InlineEditor,
  Skeleton,
} from '../../components/kit';
import { QueryState } from '../../app/QueryState';
import { apiClient } from '../../app/queryClient';
import { HelpLink } from '../../help/HelpLink';
import { queryKeys } from '../../lib/api';
import { formatDay, formatStamp, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showToast } from '../../lib/undo';
import { Markdown } from '../shared/Markdown';
import { DiffView } from './DiffView';
import WORKFLOW_STARTER from '../../../../docs/templates/WORKFLOW-starter.md?raw';

/**
 * The Workflow notes starter (`docs/templates/WORKFLOW-starter.md`, bundled
 * into the web build): the project questions the old AGENTS.md block asked,
 * each with a suggested answer for the owner to edit.
 */
export { WORKFLOW_STARTER };

const TEMPLATE_WORKFLOW = 'template:workflow';

/**
 * The rules line (DKT-60 FR-103; UI_SPEC §6.7b): the switches Docket reads from
 * the saved notes and their source, in the words `get_context` uses after
 * `rules: `, plus the lines it can't read. An unsaved edit doesn't change it.
 * While the project works from Docket's default notes (DKT-60 FR-202), the
 * default's switches don't apply: they stay owner-only until the kit is approved.
 */
export function workflowRules(
  wf: Pick<Workflow, 'content_md' | 'version_no' | 'source' | 'default_version'>,
) {
  if (wf.source === 'default') {
    const parsed = parseSwitches(null);
    return {
      text: [
        `${wf.default_version ?? "Docket's default"} (no notes of its own)`,
        'owner-only until the kit is approved',
        `Ready by ${parsed.ready_authority.value}`,
        `solo ${parsed.solo_mode.value}`,
        `epic run cap ${parsed.epic_run_cap.value}`,
        `production updates ${parsed.production_updates.value}`,
      ].join(' · '),
      unreadable: [],
    };
  }
  const parsed = parseSwitches(wf.content_md);
  return {
    text: rulesLine(parsed, parsed.notes === 'none' ? null : wf.version_no),
    unreadable: parsed.unreadable,
  };
}

/** "Docket default 1.1" → "1.1". */
const bareVersion = (label: string) => label.replace(/^Docket default /, '');

/** The default notes text: the current one, and the one labelled `label` if it's still stored. */
function defaultTexts(d: AgentFileDetail | undefined, label: string | null) {
  if (!d) return { current: null, then: null };
  const current = d.layers[d.effective_layer]?.versions[0]?.content ?? null;
  const all = [...(d.layers.service?.versions ?? []), ...(d.layers.bundled?.versions ?? [])];
  const then = label
    ? (all.find((v) => templateVersionLabel('template:workflow', v.content) === label)?.content ??
      null)
    : null;
  return { current, then };
}

/**
 * A project's **Workflow notes** (UI_SPEC §6.7b; FR-123), the top section of
 * Agent files with one project selected: a versioned Markdown editor whose
 * text agents get in `get_context` for every item in the project.
 *
 * DKT-60 FR-202, FR-209: a project without notes of its own shows "Using
 * Docket's default 1.0" with the default's text and *Make it <Project>'s*,
 * which opens the editor on that text (saving makes version 1, based on
 * default 1.0). When the default is newer than the one the notes were based
 * on, a callout offers *Compare*: the default's own change beside the
 * project's notes. Notes based on no default name their reconciliation
 * ticket, and the constitution's starter line is shown as Docket last read it.
 * Without a default loaded, empty notes offer *Start from template*.
 */
export function WorkflowNotes({ project, projectName }: { project: string; projectName: string }) {
  const query = useQuery({
    queryKey: queryKeys.workflow(project),
    queryFn: () => apiClient['workflow.get']({ params: { key: project } }),
  });
  return (
    <Card className="afwf" data-workflow={project}>
      <QueryState
        query={query}
        skeleton={
          <div className="pad">
            <Skeleton lines={3} label="Loading the Workflow notes" />
          </div>
        }
      >
        {(wf) => <WorkflowBody wf={wf} projectName={projectName} />}
      </QueryState>
    </Card>
  );
}

function WorkflowBody({ wf, projectName }: { wf: Workflow; projectName: string }) {
  const qc = useQueryClient();
  const noteId = useId();
  const [editing, setEditing] = useState<{
    expected: number;
    initial: string;
    conflict: string | null;
  } | null>(null);
  const [note, setNote] = useState('');
  const [history, setHistory] = useState(false);
  const [diffAt, setDiffAt] = useState<number | null>(null);
  const current = wf.versions[0];
  const rules = workflowRules(wf);
  // DKT-60 FR-202, FR-209: the default's text, to start from or to compare with.
  const usingDefault = wf.source === 'default';
  const basedOn = current?.default_version ?? null;
  const template = useQuery({
    queryKey: queryKeys.agentFile(TEMPLATE_WORKFLOW),
    queryFn: () => apiClient['agentFiles.get']({ params: { key: TEMPLATE_WORKFLOW }, query: {} }),
    enabled: usingDefault || !!wf.default_changed,
  });
  const texts = defaultTexts(template.data, basedOn);
  const [compare, setCompare] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const defaultLines = texts.current?.split(/\r?\n/) ?? [];
  // UI_SPEC §6.7b: an onboarding with a kit waiting adds *Review the kit*.
  const kitQuery = { project: wf.project, state: 'ready_for_review' as const };
  const kit = useQuery({
    queryKey: queryKeys.onboarding(kitQuery),
    queryFn: () => apiClient['onboarding.list']({ query: kitQuery }),
    enabled: usingDefault,
  });
  const kitCard = kit.data?.sessions[0] ?? null;

  const save = async (content_md: string): Promise<boolean> => {
    if (!editing) return false;
    try {
      const out = await runOwnerMutation(
        () =>
          apiClient['workflow.put']({
            params: { key: wf.project },
            body: {
              content_md,
              expected_version: editing.expected,
              ...(note.trim() ? { note: note.trim() } : {}),
            },
          }),
        {
          success: (r) =>
            r.workflow.content_md.trim() === ''
              ? `Cleared the Workflow notes of ${projectName}.`
              : `Saved the Workflow notes of ${projectName} (v${r.workflow.version_no}).`,
          refetch: [queryKeys.workflow(wf.project)],
        },
      );
      if (!out) {
        const fresh = qc.getQueryData<Workflow>(queryKeys.workflow(wf.project));
        const now = fresh?.version_no ?? 0;
        setEditing({
          expected: now,
          initial: editing.initial,
          conflict: `The Workflow notes changed since you opened them (now v${now}). Save again to replace them with your text, or cancel to see the latest.`,
        });
        return false;
      }
      setEditing(null);
      setNote('');
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Couldn’t save the notes. Try again.');
      return false;
    }
  };

  return (
    <>
      <CardHeader
        title={
          <span className="withhelp">
            Workflow notes
            <HelpLink anchor="agent-files.workflow" />
          </span>
        }
        extra={
          <div className="row" style={{ gap: 6 }}>
            {current && (
              <span className="src" title={isoTitle(current.created_at)}>
                v{current.version_no} · {formatDay(current.created_at)}
              </span>
            )}
            {!editing && !usingDefault && (
              <Button
                size="sm"
                icon="pencil"
                onClick={() => {
                  setNote('');
                  setEditing({ expected: wf.version_no, initial: wf.content_md, conflict: null });
                }}
              >
                Edit
              </Button>
            )}
          </div>
        }
      />
      <div className="pad afwfbody">
        <div className="src afwfline">
          <Chip kind="info">get_context</Chip> Rules agents get with every {projectName} item (in
          get_context). They take precedence over the skills and the AGENTS.md block.
        </div>
        <div className="src afwfrules" data-workflow-rules="">
          Rules: {rules.text}
        </div>
        {rules.unreadable.map((u) => (
          <Callout key={u.line_no} tone="warn" role="status">
            <span data-workflow-unreadable={u.line_no}>
              Line {u.line_no}, “{u.line}”, can’t be read, so that switch takes its strict default.
            </span>
          </Callout>
        ))}
        {wf.default_changed && !editing && (
          <Callout tone="info" role="status">
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="grow" data-default-changed="">
                Docket’s default workflow changed since {projectName}’s notes were based on it (
                {basedOn ? bareVersion(basedOn) : '?'} →{' '}
                {wf.default_version ? bareVersion(wf.default_version) : '?'}).
              </span>
              <Button size="sm" aria-expanded={compare} onClick={() => setCompare(!compare)}>
                Compare
              </Button>
            </div>
          </Callout>
        )}
        {compare && wf.default_changed && !editing && (
          <div className="afwfcompare" data-default-compare="">
            <section>
              <h4>
                Docket’s default {basedOn ? bareVersion(basedOn) : ''} →{' '}
                {wf.default_version ? bareVersion(wf.default_version) : ''}
              </h4>
              {texts.then !== null && texts.current !== null ? (
                <DiffView
                  from={texts.then}
                  to={texts.current}
                  label={`Docket’s default Workflow notes ${basedOn ?? ''} to ${wf.default_version ?? ''}`}
                />
              ) : texts.current !== null ? (
                <>
                  <p className="src">
                    {basedOn ?? 'The older default'} isn’t stored here any more, so this is the
                    current default in full.
                  </p>
                  <Markdown text={texts.current} label="Docket’s default Workflow notes" />
                </>
              ) : (
                <Skeleton lines={3} label="Loading Docket’s default" />
              )}
            </section>
            <section>
              <h4>
                {projectName}’s notes (v{wf.version_no})
              </h4>
              <Markdown text={wf.content_md} label={`${projectName} Workflow notes`} />
            </section>
            <p className="src">
              An agent applies only the default’s change to these notes and proposes it; you approve
              it on Agent files.
            </p>
          </div>
        )}
        {wf.reconciliation !== undefined && (
          <div className="src afwfline" data-not-based="">
            <span>
              {projectName}’s notes aren’t based on Docket’s default;{' '}
              {wf.reconciliation ? (
                <>
                  reconciliation <Link to={paths.item(wf.reconciliation)}>{wf.reconciliation}</Link>
                  .
                </>
              ) : (
                'no reconciliation ticket yet.'
              )}
            </span>
          </div>
        )}
        {wf.constitution && (
          <div className="src afwfline" data-constitution="">
            Constitution (<code>{wf.constitution.path}</code> on main):{' '}
            {wf.constitution.based_on
              ? `based on Docket starter ${wf.constitution.based_on}.`
              : 'it names no Docket starter.'}
          </div>
        )}
        {wf.constitution?.changed && (
          <Callout tone="info" role="status">
            <span data-constitution-changed="">
              Docket starter {wf.constitution.current} is out; {projectName}’s constitution is based
              on {wf.constitution.based_on}. Take it in by an amendment PR in the repo.
            </span>
          </Callout>
        )}
        {editing ? (
          <div className="afedit" data-workflow-editor="">
            <InlineEditor
              field="Workflow notes"
              multiline
              initial={editing.initial}
              maxLength={AGENT_SETUP_LIMITS.workflow_md}
              onSave={save}
              onCancel={() => setEditing(null)}
              renderPreview={(t) => <Markdown text={t} label="Workflow notes preview" />}
              conflict={
                editing.conflict ? (
                  <Callout tone="warn" role="alert">
                    {editing.conflict}
                  </Callout>
                ) : undefined
              }
            />
            <div className="afnote">
              <label htmlFor={noteId}>Note (optional)</label>
              <input
                id={noteId}
                className="input"
                value={note}
                maxLength={AGENT_SETUP_LIMITS.note}
                placeholder="What changed and why"
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            <div className="src">
              Saving an empty text clears the notes. Every save is a version.
            </div>
          </div>
        ) : usingDefault ? (
          <div className="afwfempty" data-workflow-default="">
            <div className="row wrap" style={{ gap: 8 }}>
              <Chip kind="info">
                Using Docket’s default
                {wf.default_version ? ` ${bareVersion(wf.default_version)}` : ''}
              </Chip>
              <span className="src">
                Agents get Docket’s default notes, with owner-only switches until you approve{' '}
                {projectName}’s own. Project specifics are unset.
              </span>
            </div>
            <div className="row wrap" style={{ gap: 8 }}>
              <Button
                size="sm"
                variant="primary"
                disabled={texts.current === null}
                onClick={() => {
                  setNote('');
                  setEditing({
                    expected: wf.version_no,
                    initial: texts.current ?? '',
                    conflict: null,
                  });
                }}
              >
                Make it {projectName}’s
              </Button>
              <span className="src">
                Opens the default in the editor; saving makes v{wf.version_no + 1}
                {wf.default_version ? `, based on ${wf.default_version}` : ''}.
              </span>
              {kitCard && (
                <Link to={`${paths.needsYou()}#onb-${kitCard.id}`} data-review-kit="">
                  Review the kit
                </Link>
              )}
            </div>
            {texts.current !== null && (
              <>
                <Markdown
                  text={showAll ? texts.current : defaultLines.slice(0, 12).join('\n')}
                  label="Docket’s default Workflow notes"
                />
                {defaultLines.length > 12 && (
                  <div>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-expanded={showAll}
                      onClick={() => setShowAll(!showAll)}
                    >
                      {showAll ? 'Show less' : `Show all ${defaultLines.length} lines`}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        ) : wf.content_md.trim() === '' ? (
          <div className="afwfempty" data-workflow-empty="">
            <EmptyState
              text={
                wf.version_no === 0
                  ? 'No Workflow notes yet. Add this project’s rules for agents: who moves work to Ready, reviews, branches, the checks to run.'
                  : 'The Workflow notes are cleared. Agents get none.'
              }
            />
            <div className="row wrap" style={{ gap: 8 }}>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setNote('');
                  setEditing({
                    expected: wf.version_no,
                    initial: WORKFLOW_STARTER,
                    conflict: null,
                  });
                }}
              >
                Start from template
              </Button>
              <span className="src">
                Loads suggested rules into the editor, for you to change before saving.
              </span>
            </div>
          </div>
        ) : (
          <Markdown text={wf.content_md} label={`${projectName} Workflow notes`} />
        )}
        {wf.versions.length > 0 && !editing && (
          <div className="afwfhist">
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={history}
              onClick={() => setHistory(!history)}
            >
              History ({wf.versions.length})
            </Button>
            {history && (
              <ol aria-label="Workflow notes history">
                {wf.versions.map((v, i) => {
                  const prev = wf.versions[i + 1];
                  return (
                    <li key={v.version_no} data-version={v.version_no}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <b>v{v.version_no}</b>
                        {i === 0 && <Chip kind="ok">Current</Chip>}
                        {v.content_md.trim() === '' && <Chip>Cleared</Chip>}
                        {v.default_version && (
                          <span className="src" data-based-on="">
                            based on {v.default_version}
                          </span>
                        )}
                        <span className="src" title={isoTitle(v.created_at)}>
                          {v.author} · {formatStamp(v.created_at)}
                        </span>
                        <span className="grow" />
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-expanded={diffAt === v.version_no}
                          onClick={() => setDiffAt(diffAt === v.version_no ? null : v.version_no)}
                        >
                          {prev ? `Diff v${prev.version_no} → v${v.version_no}` : 'Show text'}
                        </Button>
                      </div>
                      {v.note && <div className="afhnote">{v.note}</div>}
                      {diffAt === v.version_no && (
                        <DiffView
                          from={prev?.content_md ?? ''}
                          to={v.content_md}
                          label={`Workflow notes ${prev ? `v${prev.version_no}` : 'empty'} to v${v.version_no}`}
                        />
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </div>
    </>
  );
}
