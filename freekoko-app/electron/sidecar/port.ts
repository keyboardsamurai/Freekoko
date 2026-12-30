import net from 'node:net';

import { PORT_MAX, PORT_MIN, portError } from '../../shared/ports';

const PROBE_TIMEOUT_MS = 1_000;

/**
 * Whether something accepts connections on a local port. Only `refused` proves
 * that nothing listens: a busy server is slow (`unknown`), never refusing.
 */
export function probePort(port: number): Promise<'open' | 'refused' | 'unknown'> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const finish = (answer: 'open' | 'refused' | 'unknown') => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => finish('unknown'));
    socket.once('connect', () => finish('open'));
    // EINVAL: macOS gave the socket the probed port as its own, so nobody has it.
    socket.on('error', ({ code }: NodeJS.ErrnoException) =>
      finish(code === 'ECONNREFUSED' || code === 'EINVAL' ? 'refused' : 'unknown')
    );
  });
}

const MAX_TRIES = 100;

/** The next port after `taken` that the server can use, or null. */
export async function findFreePort(taken: number): Promise<number | null> {
  let port = taken;
  for (let i = 0; i < MAX_TRIES; i++) {
    port = port >= PORT_MAX ? PORT_MIN : port + 1;
    if (portError(port) === null && (await probePort(port)) === 'refused') return port;
  }
  return null;
}
