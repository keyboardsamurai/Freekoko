import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const CLI = path.resolve(__dirname, '../../resources/cli/freekoko');
const WAV = Buffer.from('RIFF\0\xff\x80fake wav', 'latin1');

let root: string;
let port: number;
let requests: { method?: string; url?: string; body: string }[] = [];
let answers: Record<string, { status?: number; body: unknown }> = {};

const server = http.createServer((req, res) => {
  const parts: Buffer[] = [];
  req.on('data', (part) => parts.push(part));
  req.on('end', () => {
    requests.push({ method: req.method, url: req.url, body: Buffer.concat(parts).toString('utf8') });
    const { status = 200, body } = answers[req.url ?? ''] ?? { status: 404, body: 'nope' };
    res.writeHead(status);
    res.end(Buffer.isBuffer(body) ? body : typeof body === 'string' ? body : JSON.stringify(body));
  });
});

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'freekoko-cli-test-'));
  fs.mkdirSync(path.join(root, 'tmp'));
  // Stands in for afplay: records the file it was given.
  fs.writeFileSync(
    path.join(root, 'afplay'),
    `#!/bin/sh\nprintf '%s' "$1" >"${root}/played-path"\ncat "$1" >"${root}/played"\n`,
    { mode: 0o755 }
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  requests = [];
  answers = { '/tts': { body: WAV } };
  fs.rmSync(path.join(root, 'played'), { force: true });
});

function run(args: string[], { stdin = '', env = {} as Record<string, string> } = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(CLI, args, {
      cwd: root,
      env: {
        HOME: root,
        TMPDIR: path.join(root, 'tmp'),
        PATH: `${root}:/usr/bin:/bin`,
        FREEKOKO_PORT: String(port),
        // Must not be used for localhost.
        http_proxy: 'http://127.0.0.1:1',
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

describe.skipIf(process.platform !== 'darwin')('freekoko command', () => {
  it.each([
    ['quotes and backslashes', `"double" 'single' \\ \\n \\u0041 $HOME \`id\` $(id) %s`],
    ['lines, tabs, controls', 'one\ntwo\r\n\tthree\u0001\u001b[31m\u007f'],
    ['UTF-8', 'Grüße 😀 日本語 \u2028 e\u0301'],
    ['a leading dash', '-v not an option'],
    ['a large text', 'Zeile „ä“ "x"\n'.repeat(15_000)],
  ])('sends the text unchanged: %s', async (_name, text) => {
    const { code, stderr } =
      text.length > 100_000 ? await run(['say'], { stdin: text }) : await run(['say', '--', text]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'POST', url: '/tts' });
    expect(JSON.parse(requests[0].body)).toEqual({ text });
  });

  it('plays the answer from a temporary file and removes it', async () => {
    expect((await run(['say', 'hello', 'world'])).code).toBe(0);
    expect(JSON.parse(requests[0].body)).toEqual({ text: 'hello world' });
    expect(fs.readFileSync(path.join(root, 'played'))).toEqual(WAV);
    expect(fs.readFileSync(path.join(root, 'played-path'), 'utf8')).toMatch(/\.wav$/);
    expect(fs.readdirSync(path.join(root, 'tmp'))).toEqual([]);
  });

  it('-o writes the file instead of playing; options reach the server', async () => {
    const args = ['say', '-v', 'af_heart*0.6+bf_emma', '-m', 'kokoro', '-s', '1.5', '-o', 'a b.wav', '-'];
    expect((await run(args, { stdin: 'piped' })).code).toBe(0);
    expect(JSON.parse(requests[0].body)).toEqual({
      text: 'piped',
      voice: 'af_heart*0.6+bf_emma',
      model: 'kokoro',
      speed: 1.5,
    });
    expect(fs.readFileSync(path.join(root, 'a b.wav'))).toEqual(WAV);
    expect(fs.existsSync(path.join(root, 'played'))).toBe(false);
  });

  it('takes "model:voice" as the app writes it', async () => {
    await run(['say', '-v', 'kartoffel-nano:m10', 'Hallo']);
    expect(JSON.parse(requests[0].body)).toEqual({
      text: 'Hallo',
      voice: 'm10',
      model: 'kartoffel-nano',
    });
  });

  it("shows the server's error and leaves the output file alone", async () => {
    answers['/tts'] = { status: 400, body: { error: 'text_empty', message: 'Text is empty.' } };
    fs.writeFileSync(path.join(root, 'old.wav'), 'old');
    const { code, stderr } = await run(['say', '-o', 'old.wav', ' ']);
    expect({ code, stderr }).toEqual({ code: 1, stderr: 'freekoko: Text is empty.\n' });
    expect(fs.readFileSync(path.join(root, 'old.wav'), 'utf8')).toBe('old');
    expect(fs.readdirSync(path.join(root, 'tmp'))).toEqual([]);
  });

  it('says so when nothing, or something else, listens on the port', async () => {
    const down = await run(['say', 'x'], { env: { FREEKOKO_PORT: '1' } });
    expect(down.code).toBe(1);
    expect(down.stderr).toContain('no server on port 1. Open freekoko and start the server.');
    expect(down.stderr).toMatch(/restart the server from the app.*FREEKOKO_PORT/);
    answers['/tts'] = { status: 404, body: '<html>' };
    expect((await run(['say', 'x'])).stderr).toContain('unexpected answer from port');
  });

  it.each([
    [['say', '-s', 'fast', 'x'], '', 'invalid speed: fast'],
    [['say', '-s', 'Infinity', 'x'], '', 'invalid speed: Infinity'],
    [['say', '-s', '1e999', 'x'], '', 'invalid speed: 1e999'],
    [['say', '-x'], '', 'Usage:'],
    [['dance'], '', 'Usage:'],
    [[], '', 'Usage:'],
  ])('%j is a usage error', async (args, stdin, message) => {
    const { code, stderr } = await run(args, { stdin });
    expect(code).toBe(2);
    expect(stderr).toContain(message);
    expect(requests).toEqual([]);
  });

  it('lists the voices of every loaded model', async () => {
    answers['/models'] = {
      body: [
        { id: 'kokoro', name: 'Kokoro', loaded: true },
        { id: 'other', name: 'Other', loaded: false },
        { id: 'kartoffel-nano', name: 'Kartoffel', loaded: true },
      ],
    };
    answers['/voices?model=kokoro'] = {
      body: [{ id: 'af_heart', model: 'kokoro', name: 'Heart', language: 'en-US' }],
    };
    answers['/voices?model=kartoffel-nano'] = {
      body: [{ id: 'm10', model: 'kartoffel-nano', name: 'Jörg', language: 'de' }],
    };
    expect((await run(['voices'])).stdout).toBe(
      'kokoro:af_heart\tHeart\ten-US\nkartoffel-nano:m10\tJörg\tde\n'
    );
    expect((await run(['models'])).stdout).toBe(
      'kokoro\tKokoro\tready\nother\tOther\tnot loaded\nkartoffel-nano\tKartoffel\tready\n'
    );
  });

  it('status: the exit code tells whether it can speak', async () => {
    answers['/health'] = { body: { status: 'ok' } };
    expect(await run(['status'])).toEqual({
      code: 0,
      stdout: `running on port ${port}\n`,
      stderr: '',
    });
    answers['/health'] = { status: 503, body: { status: 'loading' } };
    expect((await run(['status'])).code).toBe(1);
  });

  it("reads the port from the app's settings", async () => {
    answers['/health'] = { body: { status: 'ok' } };
    const dir = path.join(root, 'Library', 'Application Support', 'freekoko');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ a: null, port }));
    expect((await run(['status'], { env: { FREEKOKO_PORT: '' } })).code).toBe(0);
  });
});
