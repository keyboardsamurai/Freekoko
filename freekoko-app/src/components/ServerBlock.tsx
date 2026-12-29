import { useEffect, useState } from 'react';
import { useSidecar } from '../hooks/useSidecar';
import { serverErrorText } from '../lib/serverStatus';
import type { ServerState } from '../lib/types';
import { useAppStore } from '../store/useAppStore';

const LABEL: Record<ServerState, string> = {
  idle: 'Stopped',
  starting: 'Starting…',
  running: 'Running',
  stopping: 'Stopping…',
  crashed: 'Crashed',
  port_in_use: 'Port in use',
  error: "Couldn't start",
};

const DOT: Record<ServerState, string> = {
  idle: '',
  starting: ' server-dot-busy',
  running: ' server-dot-ok',
  stopping: ' server-dot-busy',
  crashed: ' server-dot-bad',
  port_in_use: ' server-dot-bad',
  error: ' server-dot-bad',
};

export function ServerBlock() {
  const { status, startServer, stopServer, restartServer } = useSidecar();
  const setTab = useAppStore((s) => s.setTab);
  const { state, port } = status;

  // While busy, the button already shows what it will do next, but is inert.
  const BUTTON: Record<ServerState, [label: string, onClick?: () => void]> = {
    idle: ['Start', () => void startServer()],
    starting: ['Stop'],
    running: ['Stop', () => void stopServer()],
    stopping: ['Start'],
    crashed: ['Restart', () => void restartServer()],
    port_in_use: ['Change Port…', () => setTab('settings')],
    error: ['Try Again', () => void startServer()],
  };
  const [buttonLabel, onClick] = BUTTON[state];
  const errorText = serverErrorText(status);
  const failed = DOT[state] === DOT.error;

  return (
    <div
      className={`server-block${failed ? ' server-block-failed' : ''}`}
      role="group"
      aria-label="Speech server"
    >
      <span className={`server-dot${DOT[state]}`} aria-hidden="true" />
      <div className="server-text">
        <div>{LABEL[state]}</div>
        {state === 'running' && <ServerAddress port={port} />}
        {state === 'crashed' && <div className="server-sub">Quit unexpectedly</div>}
        {state === 'port_in_use' && <div className="server-sub">:{port} is taken</div>}
        {state === 'error' && errorText && (
          <div className="server-sub" title={errorText}>
            {errorText.slice(0, 40)}
          </div>
        )}
      </div>
      {/* aria-disabled, not disabled: the button keeps keyboard focus from
          Start through Starting… to Stop. */}
      <button
        type="button"
        className="btn"
        aria-disabled={!onClick}
        onClick={onClick}
      >
        {buttonLabel}
      </button>
    </div>
  );
}

function ServerAddress({ port }: { port: number }) {
  const [copied, setCopied] = useState(false);
  const url = `http://127.0.0.1:${port}`;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className="server-sub server-address"
      title={`Copy ${url}`}
      aria-label={copied ? 'Copied' : `Copy ${url}`}
      onClick={() => {
        navigator.clipboard.writeText(url).then(
          () => setCopied(true),
          () => undefined
        );
      }}
    >
      {copied ? 'Copied' : `:${port}`}
    </button>
  );
}
