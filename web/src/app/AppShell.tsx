import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { Button, ToastRegion } from '../components/kit';
import { needsBuildReload, queryKeys, type StreamChange } from '../lib/api';
import { CONNECTION_TEXT, useConnection, useFocusKeeper } from '../lib/live';
import { Notifier, tabTitle } from '../lib/notifications';
import { paths } from '../lib/paths';
import { toasts, useToasts } from '../lib/undo';
import { ProjectDialogsHost } from '../routes/dialogs/ProjectDialogsHost';
import { QuestionWindowHost } from '../routes/questions/QuestionWindowHost';
import { QuickCaptureHost } from '../routes/dialogs/QuickCapture';
import { Header } from './Header';
import { AdvisorPanel } from '../routes/chats/AdvisorPanel';
import { PaletteHost } from './PaletteHost';
import { apiClient, isLocked, setOnLocked } from './queryClient';
import { useShell } from './ShellState';
import { isPaletteShortcut } from './shortcuts';
import { Sidebar } from './Sidebar';
import { TabStrip } from './TabStrip';
import { UpdateDialogsHost } from './UpdateDialogsHost';
import { useBootstrap, useNeedsYouCount } from './useBootstrap';
import { useLiveStream } from './useLiveStream';
import './shell.css';

/** `/items/RCP-14` → `RCP-14`. */
export function itemIdFromPath(pathname: string): string | null {
  const m = /^\/items\/([^/]+)\/?$/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

/**
 * The app shell (UI_SPEC §2): sidebar (rail at ≤ 1180px), header, open-item
 * tab strip, and the view. It also owns the session gate (any 401 goes to
 * /unlock), the live stream, the palette shortcut, the toast region and the
 * Update dialogs (DKT-100); the indicator lives below sidebar Health.
 */
export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { openTab, setLastPage, setPaletteOpen, scope, setScope, advisorOpen, setAdvisorOpen } =
    useShell();
  const advisorLink = /^\/projects\/([A-Z]{2,5})\/decisions\/?$/.exec(location.pathname);
  const advisorParams = new URLSearchParams(location.search);
  const linkedProject =
    advisorLink && advisorParams.get('advisor') === 'open' ? advisorLink[1]! : null;
  const focusMessageId = linkedProject ? advisorParams.get('message') : null;
  useEffect(() => {
    if (!linkedProject) return;
    setScope(linkedProject);
    setAdvisorOpen(true);
  }, [linkedProject, setScope, setAdvisorOpen]);
  const boot = useBootstrap();
  const needsReload = needsBuildReload(boot.data ?? null);
  const toastList = useToasts();
  const viewRef = useRef<HTMLElement>(null);
  const first = useRef(true);
  const activeId = itemIdFromPath(location.pathname);
  const here = `${location.pathname}${location.search}`;
  useEffect(() => {
    if (location.pathname !== '/work') {
      window.__docketEarlyWork?.discard();
      delete window.__docketEarlyWorkNeedsSync;
    }
  }, [location.pathname]);

  // One shell-owned poll catches deploys even when no item event arrives. A focus
  // refresh covers a tab that slept through the interval.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible')
        void queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap() });
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [queryClient]);

  // Session gate: a 401 anywhere means locked; come back here after unlocking.
  const hereRef = useRef(here);
  useEffect(() => {
    hereRef.current = here;
  }, [here]);
  useEffect(() => {
    setOnLocked(() => navigate(paths.unlock(hereRef.current), { replace: true }));
    return () => setOnLocked(() => {});
  }, [navigate]);

  // The stream needs an unlocked session: open it once bootstrap answered anything but 401.
  const unlocked = boot.isSuccess || (boot.isError && !isLocked(boot.error));

  // Desktop notifications: one claiming tab per browser (UI_SPEC §6.7a).
  const navRef = useRef(navigate);
  const notifierRef = useRef<Notifier | null>(null);
  useEffect(() => {
    navRef.current = navigate;
  }, [navigate]);
  useEffect(() => {
    if (!unlocked) return;
    const notifier = new Notifier({
      fetchNeedsYou: () => apiClient['needsYou.get']({ query: { scope: 'all' } }),
      navigate: (path) => navRef.current(path),
    });
    notifierRef.current = notifier;
    notifier.start();
    return () => {
      notifier.stop();
      notifierRef.current = null;
    };
  }, [unlocked]);
  const onChange = useCallback((change: StreamChange) => {
    void notifierRef.current?.handle(change);
  }, []);
  const stream = useLiveStream(queryClient, unlocked, { onChange });
  const connection = useConnection(unlocked && stream !== 'open');
  useFocusKeeper(queryClient);

  // The tab title shows the same count as the badge, notifications on or off (decision 41).
  const forYou = useNeedsYouCount();
  useEffect(() => {
    document.title = tabTitle(forYou);
  }, [forYou]);

  // Open-item tabs follow the location; other pages become "the page you came from".
  useEffect(() => {
    if (activeId) openTab(activeId);
    else setLastPage(here);
  }, [activeId, here, openTab, setLastPage]);

  // Move focus to the view on navigation (not on first load), like the prototype.
  // Never take it from an open dialog: a navigation that commits late (React
  // Router renders it in a transition) must not pull focus out of the palette
  // the owner has just opened.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (document.activeElement?.closest('[role="dialog"]')) return;
    viewRef.current?.focus({ preventScroll: true });
  }, [location.pathname]);

  // Ctrl K and / open the palette (unless typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isPaletteShortcut(e)) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setPaletteOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPaletteOpen]);

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className={`shell${advisorOpen && scope !== 'all' ? ' advisor-open' : ''}`}>
        <Sidebar updatesEnabled={unlocked} />
        <div className="mainwrap">
          <Header />
          {/* B56: not on Overview. The tabs stay in ShellState, so they're back on the next page. */}
          {location.pathname !== paths.overview() && <TabStrip activeId={activeId} />}
          <main className="view" id="main" ref={viewRef} tabIndex={-1}>
            {needsReload && (
              <div className="livebanner live-unreachable buildbanner" role="alert">
                <span>
                  Docket was updated. Reload this page before answering or making changes.
                </span>
                <Button size="sm" onClick={() => window.location.reload()}>
                  Reload page
                </Button>
              </div>
            )}
            {connection !== 'ok' && (
              <div
                className={`livebanner live-${connection}`}
                role="alert"
                data-connection={connection}
              >
                {CONNECTION_TEXT[connection]}
              </div>
            )}
            {/* Unreachable: every write action in the view is disabled (UI_SPEC §7). */}
            <fieldset className="livefs" disabled={connection === 'unreachable' || needsReload}>
              <Outlet />
            </fieldset>
          </main>
        </div>
        {advisorOpen && scope !== 'all' && (
          <AdvisorPanel
            key={scope}
            projectKey={scope}
            focusMessageId={focusMessageId}
            onClose={() => setAdvisorOpen(false)}
          />
        )}
      </div>
      <PaletteHost />
      <QuickCaptureHost />
      <ProjectDialogsHost />
      <UpdateDialogsHost enabled={unlocked} />
      <QuestionWindowHost />
      <ToastRegion toasts={toastList} onDismiss={toasts.dismiss} />
    </>
  );
}
