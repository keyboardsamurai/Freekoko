import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { ImportedChapter } from '../types';
import type { Chapter } from './chapters';

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SLUG_CHARS = 50;

/** File-name-safe letters and digits of any script, joined by dashes. */
function slug(title: string): string {
  const safe = title.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-');
  return [...safe.replace(/^-/, '')].slice(0, MAX_SLUG_CHARS).join('').replace(/-$/, '') || 'chapter';
}

/**
 * The slug of a file written by `stageChapters`, without its number: the
 * audiobook job numbers its outputs itself. `undefined` for any other file.
 */
export const stagedSlug = (file: string): string | undefined =>
  /\/imports\/[\da-f]{8}-[\da-f-]{27}\/\d{3,}_([^/]+)\.txt$/.exec(file)?.[1];

/** Writes `<importsDir>/<id>/NNN_<slug>.txt`, one file per chapter. */
export async function stageChapters(
  importsDir: string,
  chapters: Chapter[]
): Promise<ImportedChapter[]> {
  const dir = path.join(importsDir, randomUUID());
  await mkdir(dir, { recursive: true });
  try {
    const staged: ImportedChapter[] = [];
    for (const [i, { title, text }] of chapters.entries()) {
      const file = path.join(dir, `${String(i + 1).padStart(3, '0')}_${slug(title)}.txt`);
      await writeFile(file, text, 'utf8');
      staged.push({ title, path: file, chars: text.length });
    }
    return staged;
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Removes imports older than 7 days, except those a file in `keep` belongs to:
 * the saved audiobook list. Never fails: leftovers only cost space.
 */
export async function pruneImports(
  importsDir: string,
  keep: string[],
  now = Date.now()
): Promise<void> {
  const names = await readdir(importsDir).catch(() => []);
  await Promise.all(
    names.map(async (name) => {
      const dir = path.join(importsDir, name);
      if (keep.some((file) => file.startsWith(dir + path.sep))) return;
      try {
        if (now - (await stat(dir)).mtimeMs > MAX_AGE_MS) {
          await rm(dir, { recursive: true, force: true });
        }
      } catch {
        /* next import tries again */
      }
    })
  );
}
