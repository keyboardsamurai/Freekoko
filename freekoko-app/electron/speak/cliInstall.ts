import fs from 'node:fs';
import path from 'node:path';

import type { CliInstallResult, IntegrationsInfo, IpcError } from '../types';

export interface CliLocations {
  /** The `freekoko` script inside the app. */
  source: string;
  home: string;
  /** Directories on the default PATH, best first. */
  systemDirs?: string[];
}

const NAME = 'freekoko';
const SYSTEM_DIRS = ['/usr/local/bin', '/opt/homebrew/bin'];

const userDir = (home: string): string => path.join(home, '.local', 'bin');

function isWritableDir(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function cliStatus({
  source,
  home,
  systemDirs = SYSTEM_DIRS,
}: CliLocations): IntegrationsInfo['cli'] {
  for (const dir of [...systemDirs, userDir(home)]) {
    const link = path.join(dir, NAME);
    try {
      if (fs.realpathSync(link) === fs.realpathSync(source)) return { installed: true, path: link };
    } catch {
      /* not there, or left behind by an app that has moved */
    }
  }
  return { installed: false };
}

/** Links the script into the first writable directory. */
export function installCli({
  source,
  home,
  systemDirs = SYSTEM_DIRS,
}: CliLocations): CliInstallResult | IpcError {
  // A link into a mounted disk image dangles once that is ejected.
  if (source.includes('/AppTranslocation/') || source.startsWith('/Volumes/')) {
    return {
      error: 'app_translocated',
      message: 'Move freekoko to the Applications folder and open it from there first.',
    };
  }
  if (!fs.existsSync(source)) {
    return { error: 'cli_missing', message: 'This copy of freekoko has no command line tool.' };
  }
  try {
    fs.accessSync(source, fs.constants.X_OK);
  } catch {
    try {
      fs.chmodSync(source, 0o755);
    } catch (err) {
      return {
        error: 'cli_install_failed',
        message: `The command line tool can't be made executable: ${(err as Error).message}`,
      };
    }
  }
  const systemDir = systemDirs.find(isWritableDir);
  const dir = systemDir ?? userDir(home);
  const link = path.join(dir, NAME);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const existing = fs.lstatSync(link, { throwIfNoEntry: false });
    if (existing) {
      // Only a link to some copy of our own script may be replaced.
      if (
        !existing.isSymbolicLink() ||
        !fs.readlinkSync(link).endsWith(path.join('/', 'cli', NAME))
      ) {
        return { error: 'cli_exists', message: `${link} already exists and isn't freekoko's.` };
      }
      fs.unlinkSync(link);
    }
    fs.symlinkSync(source, link);
  } catch (err) {
    return { error: 'cli_install_failed', message: (err as Error).message };
  }
  return { ok: true, path: link, onPath: systemDir !== undefined };
}
