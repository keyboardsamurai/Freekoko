import type { Tab } from '../store/useAppStore';
import type { ServerStatus } from './types';

/** The views with a `ServerNotice`. */
export const SERVER_VIEWS: readonly Tab[] = ['generate', 'studio', 'audiobook'];

const SERVER_CODES = [
  'server_not_running',
  'server_stopped',
  'server_timeout',
  'port_in_use',
  'sidecar_unreachable',
  'tts_failed',
];
/** An `IpcError` code that says that the server is down, not that a request is wrong. */
export const isServerError = (code: string): boolean => SERVER_CODES.includes(code);

/** It starts, or restarts by itself: there is nothing for the user to do. */
export const isServerComing = ({ state, gaveUp }: ServerStatus): boolean =>
  state === 'starting' || (state === 'crashed' && !gaveUp);

/** Why something that needs the server can't be done now; undefined if it can. */
export function serverHint(status: ServerStatus, action: string): string | undefined {
  if (status.state === 'running') return undefined;
  if (isServerComing(status)) return 'Waiting for the server…';
  return `Start the server to ${action}.`;
}

/** Needs the user; a server that quit is restarted without them at first. */
export const isServerFailure = ({ state, gaveUp }: ServerStatus): boolean =>
  state === 'port_in_use' || state === 'error' || (state === 'crashed' && !!gaveUp);

/** The supervisor's code in words. Its raw text is in Logs. */
function startError(code = ''): string {
  switch (code) {
    case 'binary_not_found':
      return 'Part of freekoko is missing. Install freekoko again.';
    case 'health_probe_timeout':
      return 'The speech server took too long to start. Try again, or see Logs.';
    default:
      return "The speech server couldn't start. Try again, or see Logs.";
  }
}

/** The state in a sentence, for the notice strip and the live region. */
export function serverMessage(status: ServerStatus): string {
  switch (status.state) {
    case 'idle':
      return 'The speech server is stopped.';
    case 'starting':
      return 'Starting the speech server…';
    case 'running':
      return 'The speech server is running.';
    case 'stopping':
      return 'Stopping the speech server…';
    case 'crashed':
      return status.gaveUp
        ? 'The speech server keeps quitting. Restart it, or see Logs.'
        : 'The speech server quit unexpectedly. Restarting it…';
    case 'port_in_use':
      return `Another app is using port ${status.port}, which the speech server needs.`;
    case 'error':
      return startError(status.errorMessage);
  }
}
