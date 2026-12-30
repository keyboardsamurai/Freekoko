import { useSidecar } from '../hooks/useSidecar';
import type { ServerState } from '../lib/types';

type Dot = '' | 'busy' | 'ok' | 'bad';

export function ServerBlock() {
  const { status, startServer, stopServer, restartServer, switchPort } = useSidecar();
  const { state, port, gaveUp } = status;

  const start = () => void startServer();
  const stop = () => void stopServer();
  // Without an action the button already shows what it will do next, but is inert.
  const VIEW: Record<ServerState, [label: string, dot: Dot, button: string, onClick?: () => void]> = {
    idle: ['Stopped', '', 'Start Server', start],
    starting: ['Starting…', 'busy', 'Stop Server'],
    running: ['Running', 'ok', 'Stop Server', stop],
    stopping: ['Stopping…', 'busy', 'Start Server'],
    crashed: gaveUp
      ? ['Keeps quitting', 'bad', 'Restart Server', () => void restartServer()]
      : ['Restarting…', 'busy', 'Stop Server', stop],
    port_in_use: [`Port ${port} is taken`, 'bad', 'Use Another Port', () => void switchPort()],
    error: ["Couldn't start", 'bad', 'Try Again', start],
  };
  const [label, dot, buttonLabel, onClick] = VIEW[state];

  return (
    <div className="server-block" role="group" aria-label="Speech server">
      <span className={`server-dot${dot && ` server-dot-${dot}`}`} aria-hidden="true" />
      <div className="server-text">
        <div>Speech server</div>
        <div className="server-sub">{label}</div>
      </div>
      {/* aria-disabled, not disabled: the button keeps keyboard focus from
          Start Server through Starting… to Stop Server. */}
      <button type="button" className="btn" aria-disabled={!onClick} onClick={onClick}>
        {buttonLabel}
      </button>
    </div>
  );
}
