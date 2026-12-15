import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useBreadcrumb, useShell } from '../../app/ShellState';
import { ViewTabs } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { ConnectionsSection } from './ConnectionsSection';
import { OverlapHandlingCard } from './OverlapHandlingCard';
import { ProjectsSection } from './ProjectsSection';
import { PushFolderCard } from './PushFolderCard';
import { ThisBrowserCard } from './ThisBrowserCard';
import { ChatSettings } from './ChatSettings';
import { WorkerSettings } from './WorkerSettings';
import '../screens.css';
import '../agent-files/agent-files.css';

/**
 * Settings (`/settings`, UI_SPEC §6.7): Projects, Connections, the push
 * folder and This browser; Chats and Workers (DKT-454) have their own tabs. Service-wide: the project scope doesn't apply.
 * Agent files moved to its own page (`/agent-files`, B25); the push folder
 * card stays here because it's service setup (`/settings#push-folder`).
 */
export function Settings() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const { scope } = useShell();
  const tab = hash === '#chats' ? 'chats' : hash === '#workers' ? 'workers' : 'general';
  useBreadcrumb({ crumbs: [{ kind: 'current', text: 'Settings' }], serviceWide: true });
  const query = useQuery({
    queryKey: queryKeys.settings(),
    queryFn: () => apiClient['settings.get']({}),
  });
  useEffect(() => {
    if (hash === '#push-folder') document.getElementById('push-folder')?.scrollIntoView?.();
  }, [hash]);
  return (
    <div className="settings">
      <h1>Settings</h1>
      <ViewTabs
        label="Settings sections"
        tabs={[
          { key: 'general', label: 'General' },
          { key: 'chats', label: 'Chats' },
          { key: 'workers', label: 'Workers' },
        ]}
        active={tab}
        onChange={(next) => void navigate(`#${next}`)}
      >
        {tab === 'chats' ? (
          <ChatSettings key={scope} projects={query.data?.projects ?? []} scope={scope} />
        ) : tab === 'workers' ? (
          <WorkerSettings projects={query.data?.projects ?? []} scope={scope} />
        ) : (
          <>
            <ProjectsSection query={query} />
            <OverlapHandlingCard />
            <ConnectionsSection query={query} />
            <section id="push-folder" aria-labelledby="set-push" className="settings-sec">
              <h2 id="set-push">One-click install</h2>
              <p className="src aflede">
                Lets <Link to={paths.agentFiles()}>Agent files</Link> write the skills and the
                AGENTS.md block straight into your repos. Without it, Install gives you a command to
                paste.
              </p>
              <PushFolderCard />
            </section>
            <ThisBrowserCard />
          </>
        )}
      </ViewTabs>
    </div>
  );
}
