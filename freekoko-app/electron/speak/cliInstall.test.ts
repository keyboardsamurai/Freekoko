import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { cliStatus, installCli, type CliLocations } from './cliInstall';

let root: string;
let first: string;
let second: string;
let locations: CliLocations;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'freekoko-cli-'));
  first = path.join(root, 'first');
  second = path.join(root, 'second');
  const source = path.join(root, 'app', 'cli', 'freekoko');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, '#!/bin/sh\n', { mode: 0o755 });
  locations = { source, home: path.join(root, 'home'), systemDirs: [first, second] };
});
afterEach(() => {
  if (fs.existsSync(first)) fs.chmodSync(first, 0o755);
  fs.rmSync(root, { recursive: true, force: true });
});

it('links into the first writable directory and reports it', () => {
  fs.mkdirSync(first, { mode: 0o555 });
  fs.mkdirSync(second);
  expect(cliStatus(locations)).toEqual({ installed: false });
  const link = path.join(second, 'freekoko');
  expect(installCli(locations)).toEqual({ ok: true, path: link, onPath: true });
  expect(fs.readlinkSync(link)).toBe(locations.source);
  expect(cliStatus(locations)).toEqual({ installed: true, path: link });
});

it('falls back to ~/.local/bin, which it creates', () => {
  const link = path.join(locations.home, '.local', 'bin', 'freekoko');
  expect(installCli(locations)).toEqual({ ok: true, path: link, onPath: false });
  expect(cliStatus(locations)).toEqual({ installed: true, path: link });
});

it('replaces the link of a copy that has moved', () => {
  fs.mkdirSync(first);
  const link = path.join(first, 'freekoko');
  fs.symlinkSync('/gone/freekoko.app/Contents/Resources/cli/freekoko', link);
  expect(cliStatus(locations)).toEqual({ installed: false });
  expect(installCli(locations)).toMatchObject({ ok: true });
  expect(fs.readlinkSync(link)).toBe(locations.source);
});

it("never replaces a file or a link that isn't ours", () => {
  fs.mkdirSync(first);
  const link = path.join(first, 'freekoko');
  fs.writeFileSync(link, 'mine');
  expect(installCli(locations)).toMatchObject({ error: 'cli_exists' });
  expect(fs.readFileSync(link, 'utf8')).toBe('mine');
  fs.rmSync(link);
  fs.symlinkSync('/somewhere/else', link);
  expect(installCli(locations)).toMatchObject({ error: 'cli_exists' });
  expect(fs.readlinkSync(link)).toBe('/somewhere/else');
});

it('repairs a lost executable bit, or says that it could not', () => {
  fs.chmodSync(locations.source, 0o644);
  const chmod = vi.spyOn(fs, 'chmodSync').mockImplementationOnce(() => {
    throw new Error('EROFS');
  });
  expect(installCli(locations)).toEqual({
    error: 'cli_install_failed',
    message: expect.stringContaining('EROFS'),
  });
  expect(cliStatus(locations)).toEqual({ installed: false });
  chmod.mockRestore();
  expect(installCli(locations)).toMatchObject({ ok: true });
  expect(fs.statSync(locations.source).mode & 0o777).toBe(0o755);
});

it('refuses a translocated app, a disk image and a missing script', () => {
  expect(
    installCli({ ...locations, source: '/Volumes/freekoko/freekoko.app/Contents/Resources/cli/freekoko' })
  ).toMatchObject({ error: 'app_translocated', message: expect.stringContaining('Applications') });
  expect(
    installCli({ ...locations, source: '/private/var/AppTranslocation/X/d/cli/freekoko' })
  ).toMatchObject({ error: 'app_translocated' });
  expect(installCli({ ...locations, source: path.join(root, 'none') })).toMatchObject({
    error: 'cli_missing',
  });
});
