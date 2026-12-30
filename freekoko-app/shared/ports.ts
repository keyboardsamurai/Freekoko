export const PORT_MIN = 1024;
export const PORT_MAX = 65535;

/** The fetch standard's "bad ports" from 1024 up: `fetch` refuses to connect to
 * them. https://fetch.spec.whatwg.org/#port-blocking */
const RESERVED_PORTS: ReadonlySet<number> = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);

/** Why the server can't use a port, or null when it can. */
export function portError(port: unknown): string | null {
  if (!Number.isInteger(port) || Number(port) < PORT_MIN || Number(port) > PORT_MAX) {
    return `Enter a port between ${PORT_MIN} and ${PORT_MAX}.`;
  }
  return RESERVED_PORTS.has(Number(port)) ? 'That port is reserved. Choose another.' : null;
}
