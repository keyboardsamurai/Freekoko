import type { ServerStatus } from './types';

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
