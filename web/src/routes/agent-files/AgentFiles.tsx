import { NoProjectsPointer } from '../needs-you/Welcome';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import {
  AGENT_FILE_KEY_RE,
  LAUNCH_SNIPPETS,
  PROJECT_KEY_RE,
  isTemplateKey,
  templateVersionLabel,
  type AgentFileRow,
  type Drift,
  type InstallClient,
} from '@docket/shared';
import { Button, Card, Chip, EmptyState, ErrorState, Icon, Skeleton } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { useShell } from '../../app/ShellState';
import { useBootstrap } from '../../app/useBootstrap';
import { HelpLink } from '../../help/HelpLink';
import { queryKeys } from '../../lib/api';
import { formatAgo, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { showToast } from '../../lib/undo';
import { AgentFileView, type FileViewMode } from './AgentFileView';
import { InstallDialog, InstallLog, InstallStateCard, SetUpPushLink } from './AgentInstall';
import { InstallOverviewCard } from './InstallScope';
import { usePushTarget } from './install-common';
import { kindLabel, possessive, rowCopyOutdated, rowDefaultOutdated } from './model';
import { DriftChip, DriftSection, driftCounts, useOpenDrift } from './Drift';
import { ProposalChip, ProposalsSection, proposalCounts, usePendingProposals } from './Proposals';
import { useResetDefault, useSwitchToDefault } from './mutations';
import { WorkflowNotes } from './WorkflowNotes';
import '../screens.css';
import './agent-files.css';

/** How a file opens, passed in the navigation state by the list's buttons. */
interface OpenState {
  mode?: FileViewMode;
  /** A fresh value per click, so clicking again on an open file reopens it in that mode. */
  n?: number;
}

/**
 * Agent files (`/agent-files`, UI_SPEC §6.7b; FR-121 to FR-127; US13): the
 * skills and the AGENTS.md block agents work from. It follows the project
 * switcher:
 * - **one project:** its Workflow notes, then each file as that project uses
 *   it, the default or the project's own copy (*Customize for …*, *Edit*,
 *   *Use default*), *Install into …’s repo*, and that project's install log;
 * - **All projects:** each file's default (*Reset* to Docket's version),
 *   where it's customized, each project's real install state with a choice
 *   of project to install into (decision 50), and the full install log.
 *
 * `?project=<KEY|all>` switches the scope (links from elsewhere), then drops
 * out of the URL; `?file=<key>` opens a file under the list.
 */
export function AgentFiles() {
  const { scope, setScope } = useShell();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const boot = useBootstrap();
  /** The Install dialog: for a project, with no client (the defaults) or the state row's client. */
  const [installing, setInstalling] = useState<{
    project: string;
    client?: InstallClient;
  } | null>(null);

  const rawProject = params.get('project');
  const fromUrl =
    rawProject === 'all' || (rawProject && PROJECT_KEY_RE.test(rawProject)) ? rawProject : null;
  useEffect(() => {
    if (!fromUrl) return;
    if (fromUrl !== scope) setScope(fromUrl);
    const next = new URLSearchParams(params);
    next.delete('project');
    // Keep the hash (#proposals, #drift-…): links from Needs you and the ticket land on it.
    const search = next.toString();
    void navigate(
      { search: search ? `?${search}` : '', hash: location.hash },
      { replace: true, state: location.state as unknown },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromUrl]);
  const current = fromUrl ?? scope;
  const projects = boot.data?.projects ?? [];
  const project = current === 'all' ? null : current;
  const projectName = project
    ? (projects.find((p) => p.key === project)?.short_name ?? project)
    : null;

  const rawFile = params.get('file');
  const file = rawFile && AGENT_FILE_KEY_RE.test(rawFile) ? rawFile : null;
  // A template (DKT-60 FR-201) has no project copy: it always opens as the default.
  const fileProject = file && isTemplateKey(file) ? null : project;
  const open = (location.state ?? {}) as OpenState;
  const openFile = (key: string, mode: FileViewMode = 'view') => {
    const next = new URLSearchParams(params);
    next.delete('project');
    next.set('file', key);
    void navigate({ search: `?${next.toString()}` }, { state: { mode, n: Date.now() } });
  };
  const closeFile = () => {
    const next = new URLSearchParams(params);
    next.delete('file');
    next.delete('project');
    setParams(next);
  };

  const q = project ? { project } : {};
  const list = useQuery({
    queryKey: queryKeys.agentFiles(q),
    queryFn: async ({ signal }) => {
      const timeout = AbortSignal.timeout(8_000);
      try {
        return await apiClient['agentFiles.list'](
          { query: q },
          { signal: AbortSignal.any([signal, timeout]) },
        );
      } catch (error) {
        if (timeout.aborted) throw new Error('Agent files took too long to load. Try again.');
        throw error;
      }
    },
    retry: false,
  });
  const push = usePushTarget();
  const pending = usePendingProposals(project);
  const counts = proposalCounts(pending.data?.proposals, project);
  const openDrift = useOpenDrift(project);
  const drifted = driftCounts(openDrift.data?.drift, project);
  const shippedKeys = new Set((list.data?.files ?? []).map((f) => f.key));

  return (
    <div className="agent-files stack">
      <div className="afpagehead row wrap">
        <div className="withhelp">
          <h1>
            Agent files <span className="afscope">· {projectName ?? 'Defaults'}</span>
          </h1>
          <HelpLink anchor="agent-files.page" />
        </div>
        <span className="grow" />
        {project && (
          <Button variant="primary" icon="upload" onClick={() => setInstalling({ project })}>
            {`Install into ${possessive(projectName!)} repo`}
          </Button>
        )}
      </div>
      {list.isPending && (
        <Card className="aflist pad">
          <Skeleton lines={4} label="Loading agent files" />
        </Card>
      )}
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {/* First run (B32): the defaults still show, with a pointer to the Welcome page. */}
      {boot.isSuccess && projects.length === 0 && <NoProjectsPointer />}
      <p className="src aflede">
        {project
          ? `The skills and the AGENTS.md block ${possessive(projectName!)} agents work from. Each file is the default unless you customize it for ${projectName}.`
          : 'The skills and the AGENTS.md block every project uses, unless you customize a file for one project. Pick a project in the switcher to see what it uses.'}
        {push.data && !push.data.configured && (
          <>
            {' '}
            Install gives you a command to paste; to let Docket write the files itself,{' '}
            <SetUpPushLink />.
          </>
        )}
      </p>

      <LaunchCard />

      <DriftSection project={project} projects={projects} shippedKeys={shippedKeys} />

      <ProposalsSection project={project} projectName={projectName} projects={projects} />

      {project && <WorkflowNotes project={project} projectName={projectName!} />}

      {list.data && !list.isError && (
        <Card className="aflist">
          {list.data.files.length === 0 ? (
            <EmptyState text="No agent files loaded yet. They load when Docket starts." />
          ) : project ? (
            <ProjectTable
              files={list.data.files.filter((f) => f.kind !== 'template')}
              project={project}
              projectName={projectName!}
              selected={file}
              onOpen={openFile}
              proposals={counts}
              drifted={drifted}
            />
          ) : (
            <>
              <DefaultsTable
                files={list.data.files.filter((f) => f.kind !== 'template')}
                projects={projects}
                customizedIn={list.data.customized_in ?? {}}
                selected={file}
                onOpen={openFile}
                proposals={counts}
                drifted={drifted}
              />
              <TemplatesTable
                files={list.data.files.filter((f) => f.kind === 'template')}
                selected={file}
              />
            </>
          )}
        </Card>
      )}

      {file && (
        <AgentFileView
          key={`${file}|${fileProject ?? ''}|${open.n ?? ''}`}
          fileKey={file}
          project={fileProject}
          projectName={fileProject ? projectName : null}
          mode={open.mode ?? 'view'}
          onClose={closeFile}
        />
      )}

      {project ? (
        <InstallStateCard
          project={project}
          projectName={projectName}
          onInstall={(client) => setInstalling({ project, client })}
        />
      ) : (
        <InstallOverviewCard
          projects={projects}
          onInstall={(key) => setInstalling({ project: key })}
        />
      )}

      <InstallLog project={project} projectName={projectName} />

      {installing && (
        <InstallDialog
          key={installing.project}
          project={installing.project}
          projectName={
            projects.find((p) => p.key === installing.project)?.short_name ?? installing.project
          }
          {...(installing.client ? { initialClients: [installing.client] } : {})}
          onClose={() => setInstalling(null)}
        />
      )}
    </div>
  );
}

/**
 * Decision 42: a command that starts one session with Docket connected, for
 * when a client hasn't loaded the repo's connection file (Codex skips it until
 * the folder is trusted). It changes no config file.
 */
function LaunchCard() {
  const rows = [
    { key: 'claude', label: 'Claude Code', text: LAUNCH_SNIPPETS.claude },
    { key: 'codex', label: 'Codex', text: LAUNCH_SNIPPETS.codex },
    {
      key: 'codex_protected',
      label: 'Codex, protected mode',
      text: LAUNCH_SNIPPETS.codex_protected,
    },
  ];
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => showToast('Copied.'),
      () => showToast('Couldn’t copy. Select the text instead.'),
    );
  };
  return (
    <Card padded data-card="launch-snippets">
      <h2 style={{ margin: 0 }}>Start a session with Docket connected</h2>
      <p className="src" style={{ marginTop: 6 }}>
        Run one in the repo when a session can’t see Docket. It applies to that session only and
        changes no config file. In protected mode, set DOCKET_TOKEN first.
      </p>
      {rows.map((r) => (
        <div key={r.key} className="row wrap" style={{ marginTop: 8 }} data-launch={r.key}>
          <span className="src" style={{ minWidth: 150 }}>
            {r.label}
          </span>
          <code
            tabIndex={0}
            aria-label={`${r.label} launch command`}
            style={{ overflowWrap: 'anywhere', flex: 1 }}
          >
            {r.text}
          </code>
          <Button
            size="sm"
            icon="copy"
            aria-label={`Copy the ${r.label} command`}
            onClick={() => copy(r.text)}
          >
            Copy
          </Button>
        </div>
      ))}
    </Card>
  );
}

function FileName({ f, proposals, drift }: { f: AgentFileRow; proposals?: number; drift?: Drift }) {
  return (
    <>
      <Link className="mono" to={{ search: `?file=${encodeURIComponent(f.key)}` }}>
        {f.name}
      </Link>
      <span className="src"> · {kindLabel(f.kind)}</span>
      {proposals || drift ? (
        <span className="afchips">
          {' '}
          <ProposalChip count={proposals} /> <DriftChip drift={drift} />
        </span>
      ) : null}
    </>
  );
}

/** One project: FILE · USING · actions, and a "default changed" line under a flagged copy. */
function ProjectTable({
  files,
  project,
  projectName,
  selected,
  onOpen,
  proposals,
  drifted,
}: {
  files: readonly AgentFileRow[];
  project: string;
  projectName: string;
  selected: string | null;
  onOpen: (key: string, mode?: FileViewMode) => void;
  /** Pending proposals per file (the "1 proposal" chip). */
  proposals: ReadonlyMap<string, number>;
  /** Open drift per file (the "changed outside Docket" chip). */
  drifted: ReadonlyMap<string, Drift>;
}) {
  const switchToDefault = useSwitchToDefault();
  return (
    <div className="tablewrap">
      <table aria-label={`Agent files ${projectName} uses`} className="aftable">
        <thead>
          <tr>
            <th scope="col">File</th>
            <th scope="col">Using</th>
            <th scope="col">
              <span className="sr">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {files.map((f) => {
            const copy = f.effective_layer === 'project' ? f.layers.project : null;
            const outdated = rowCopyOutdated(f);
            return [
              <tr
                key={f.key}
                data-agent-file={f.key}
                data-using={copy ? 'copy' : 'default'}
                aria-current={f.key === selected || undefined}
                className={outdated ? 'hasflag' : undefined}
              >
                <td>
                  <FileName f={f} proposals={proposals.get(f.key)} drift={drifted.get(f.key)} />
                </td>
                <td>
                  {copy ? (
                    <span title={isoTitle(copy.created_at)}>
                      <b>{possessive(projectName)} copy</b>
                      <span className="src"> · edited {formatAgo(copy.created_at)}</span>
                    </span>
                  ) : (
                    <span>
                      Default
                      {f.layers.service && <span className="src"> (edited)</span>}
                    </span>
                  )}
                </td>
                <td className="afacts">
                  {copy ? (
                    <>
                      <Button size="sm" onClick={() => onOpen(f.key, 'edit')}>
                        Edit<span className="sr"> {f.name}</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void switchToDefault(f, project, projectName)}
                      >
                        Use default<span className="sr"> {f.name}</span>
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" onClick={() => onOpen(f.key, 'edit')}>
                      Customize for {projectName}
                      <span className="sr"> {f.name}</span>
                    </Button>
                  )}
                </td>
              </tr>,
              outdated && (
                <tr key={`${f.key}-flag`} className="afflagrow" data-default-changed={f.key}>
                  <td colSpan={3}>
                    <span className="afflagtext">
                      <Icon name="attention" small />
                      The default {f.name} changed since {possessive(projectName)} copy was made.
                    </span>{' '}
                    <Button size="sm" variant="ghost" onClick={() => onOpen(f.key, 'changed')}>
                      Compare<span className="sr"> {f.name}</span>
                    </Button>
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

/** All projects: FILE · DEFAULT · CUSTOMIZED IN. */
function DefaultsTable({
  files,
  projects,
  customizedIn,
  selected,
  onOpen,
  proposals,
  drifted,
}: {
  files: readonly AgentFileRow[];
  projects: readonly { key: string; short_name: string }[];
  customizedIn: Readonly<Record<string, string[]>>;
  selected: string | null;
  onOpen: (key: string, mode?: FileViewMode) => void;
  /** Pending proposals to the default, per file. */
  proposals: ReadonlyMap<string, number>;
  /** Open drift of user-wide installs, per file. */
  drifted: ReadonlyMap<string, Drift>;
}) {
  const reset = useResetDefault();
  const projectsByKey = new Map(projects.map((p) => [p.key, p]));
  const customizedProjects = (key: string) =>
    (customizedIn[key] ?? []).flatMap((project) => {
      const found = projectsByKey.get(project);
      return found ? [found] : [];
    });
  return (
    <div className="tablewrap">
      <table aria-label="Default agent files" className="aftable">
        <thead>
          <tr>
            <th scope="col">File</th>
            <th scope="col">Default</th>
            <th scope="col">Customized in</th>
          </tr>
        </thead>
        <tbody>
          {files.map((f) => {
            const edit = f.layers.service;
            const outdated = rowDefaultOutdated(f);
            const ins = customizedProjects(f.key);
            return [
              <tr
                key={f.key}
                data-agent-file={f.key}
                data-default={edit ? 'edited' : 'task-lite'}
                aria-current={f.key === selected || undefined}
                className={outdated ? 'hasflag' : undefined}
              >
                <td>
                  <FileName f={f} proposals={proposals.get(f.key)} drift={drifted.get(f.key)} />
                </td>
                <td>
                  {edit ? (
                    <span className="row" style={{ gap: 6 }}>
                      <Chip kind="info">Edited</Chip>
                      <span className="src" title={isoTitle(edit.created_at)}>
                        {formatAgo(edit.created_at)}
                      </span>
                      <Button size="sm" variant="ghost" onClick={() => void reset(f)}>
                        Reset<span className="sr"> {f.name} to Docket’s version</span>
                      </Button>
                    </span>
                  ) : (
                    <span>Docket’s version</span>
                  )}
                </td>
                <td data-customized-in="">
                  {ins.length === 0 ? (
                    <span className="src" aria-label="Not customized">
                      —
                    </span>
                  ) : (
                    ins.map((p, i) => (
                      <span key={p.key}>
                        {i > 0 && ', '}
                        <Link to={paths.agentFiles({ project: p.key, file: f.key })}>
                          {p.short_name}
                        </Link>
                      </span>
                    ))
                  )}
                </td>
              </tr>,
              outdated && (
                <tr key={`${f.key}-flag`} className="afflagrow" data-default-changed={f.key}>
                  <td colSpan={3}>
                    <span className="afflagtext">
                      <Icon name="attention" small />
                      Docket’s version of {f.name} changed since you edited the default.
                    </span>{' '}
                    <Button size="sm" variant="ghost" onClick={() => onOpen(f.key, 'changed')}>
                      Compare<span className="sr"> {f.name}</span>
                    </Button>
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * All projects: "Templates for new projects" (DKT-60 FR-201; UI_SPEC §6.7b):
 * the kit's templates, each with its version label and whether the default
 * is Docket's version or edited (*Reset*). Edited only as the default: no
 * project copy, install, drift or proposals.
 */
function TemplatesTable({
  files,
  selected,
}: {
  files: readonly AgentFileRow[];
  selected: string | null;
}) {
  const reset = useResetDefault();
  // The label is read from each template's text ("Docket default 1.0"), so an edit that keeps it keeps it.
  const details = useQueries({
    queries: files.map((f) => ({
      queryKey: queryKeys.agentFile(f.key),
      queryFn: () => apiClient['agentFiles.get']({ params: { key: f.key }, query: {} }),
    })),
  });
  if (files.length === 0) return null;
  const labelOf = (i: number, f: AgentFileRow): string | null => {
    const d = details[i]?.data;
    if (!d || !isTemplateKey(f.key)) return null;
    const layer = d.layers[d.effective_layer];
    const text = layer?.versions.find((v) => v.version_no === layer.current_version_no)?.content;
    return text === undefined ? null : templateVersionLabel(f.key, text);
  };
  return (
    <div className="aftemplates" data-templates="">
      <h2 id="aftemplates-title">Templates for new projects</h2>
      <p className="src">
        Onboarding uses these for every new project. Projects edit their own copies after approval.
      </p>
      <div className="tablewrap">
        <table aria-labelledby="aftemplates-title" className="aftable">
          <thead>
            <tr>
              <th scope="col">Template</th>
              <th scope="col">Version</th>
              <th scope="col">Default</th>
            </tr>
          </thead>
          <tbody>
            {files.map((f, i) => {
              const edit = f.layers.service;
              const label = labelOf(i, f);
              const detail = details[i];
              return (
                <tr
                  key={f.key}
                  data-agent-file={f.key}
                  data-default={edit ? 'edited' : 'task-lite'}
                  aria-current={f.key === selected || undefined}
                >
                  <td>
                    <Link to={{ search: `?file=${encodeURIComponent(f.key)}` }}>{f.name}</Link>
                  </td>
                  <td data-template-version="">
                    {detail?.isPending ? (
                      <Skeleton lines={1} label={`Loading ${f.name} version`} />
                    ) : detail?.isError ? (
                      <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
                    ) : (
                      (label ?? <span className="src">—</span>)
                    )}
                  </td>
                  <td>
                    {edit ? (
                      <span className="row" style={{ gap: 6 }}>
                        <Chip kind="info">Edited</Chip>
                        <span className="src" title={isoTitle(edit.created_at)}>
                          {formatAgo(edit.created_at)}
                        </span>
                        <Button size="sm" variant="ghost" onClick={() => void reset(f)}>
                          Reset<span className="sr"> {f.name} to Docket’s version</span>
                        </Button>
                      </span>
                    ) : (
                      <span>Docket’s version</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
