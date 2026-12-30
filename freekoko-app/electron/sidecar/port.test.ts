import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { findFreePort, probePort } from './port';

const servers: net.Server[] = [];

function listen(port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    servers.push(server);
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
}

const closeAll = () =>
  Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));

afterEach(closeAll);

describe('probePort', () => {
  it('tells a listening port from a closed one', async () => {
    const port = await listen();
    expect(await probePort(port)).toBe('open');
    await closeAll();
    expect(await probePort(port)).toBe('refused');
  });
});

describe('findFreePort', () => {
  it('passes over ports that are taken or reserved', async () => {
    const taken = await listen();
    const next = await findFreePort(taken);
    expect(next).toBeGreaterThan(taken);
    await listen(next!);
    expect(await findFreePort(taken)).toBeGreaterThan(next!);
    // `fetch` refuses 6665 to 6669.
    expect(await findFreePort(6664)).toBeGreaterThan(6669);
  });

  it('starts over after the last port', async () => {
    expect(await findFreePort(65535)).toBeLessThan(2048);
  });
});
