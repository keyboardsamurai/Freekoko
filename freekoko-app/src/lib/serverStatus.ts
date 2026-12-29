import type { ServerStatus } from './types';

/** The supervisor's error text without its internal codes. */
export function serverErrorText({ errorMessage = '' }: ServerStatus): string {
  if (errorMessage === 'health_probe_timeout') return "It didn't respond in time.";
  return errorMessage.replace(/^spawn_\w+: /, '');
}

export const isServerFailure = ({ state }: ServerStatus): boolean =>
  state === 'crashed' || state === 'port_in_use' || state === 'error';

/** One sentence per state, for the notice strip and the live region. */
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
      return 'The speech server quit unexpectedly.';
    case 'port_in_use':
      return `Port ${status.port} is being used by another app.`;
    case 'error':
      return `The speech server couldn't start. ${serverErrorText(status)}`.trim();
  }
}
