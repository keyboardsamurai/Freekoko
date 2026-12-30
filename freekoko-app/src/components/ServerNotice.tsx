import type { ReactNode } from 'react';
import { useSidecar } from '../hooks/useSidecar';
import { isServerFailure, serverMessage } from '../lib/serverStatus';
import type { ServerState } from '../lib/types';
import { useAppStore } from '../store/useAppStore';

/** Starting removes the pressed button; focus goes to its lasting twin. */
const focusServerBlock = () =>
  document.querySelector<HTMLElement>('.server-block > .btn')?.focus();

/** Strip under the toolbar of views that need the server; empty while it runs. */
export function ServerNotice() {
  const { status, startServer, restartServer, switchPort } = useSidecar();
  const setTab = useAppStore((s) => s.setTab);
  if (status.state === 'running') return null;

  const action = (label: string, onClick: () => void) => (
    <button type="button" className="btn" onClick={onClick}>
      {label}
    </button>
  );
  const then = (run: () => Promise<void>) => () => {
    void run();
    focusServerBlock();
  };
  const tryAgain = action('Try Again', then(startServer));
  const viewLogs = action('View Logs', () => setTab('logs', 'problems'));
  const actions: Partial<Record<ServerState, ReactNode>> = {
    idle: action('Start Server', then(startServer)),
    crashed: (
      <>
        {status.gaveUp && action('Restart Server', then(restartServer))}
        {viewLogs}
      </>
    ),
    port_in_use: (
      <>
        {action('Use Another Port', then(switchPort))}
        {action('Change Port…', () => setTab('settings', 'server'))}
        {tryAgain}
      </>
    ),
    error: (
      <>
        {tryAgain}
        {viewLogs}
      </>
    ),
  };
  const failed = isServerFailure(status);

  return (
    <div
      className={`notice${failed ? ' notice-danger' : ''}`}
      role={failed ? 'alert' : undefined}
    >
      <span className="notice-text">{serverMessage(status)}</span>
      {actions[status.state]}
    </div>
  );
}
