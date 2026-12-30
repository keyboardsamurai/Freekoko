import type { Pronunciation } from '@shared/types';

export const MAX_ENTRIES = 500;
const MAX_FROM = 100;
const MAX_TO = 200;
// Copied from `electron/store/SettingsStore.ts`, which refuses the whole list
// for one such entry; keep in sync.
const VISIBLE = /[^\s\p{M}\p{Cc}\p{Cf}]/u;
const LONE_SURROGATE = /\p{Cs}/u;

export interface EntryError {
  field: 'from' | 'to';
  text: string;
  /** Only something left to fill in: no reason to complain while typing. */
  missing?: boolean;
}

const trimmed = ({ from, to }: Pronunciation): Pronunciation => ({
  from: from.trim(),
  to: to.trim(),
});
const isBlank = ({ from, to }: Pronunciation) => !from && !to;

/** What to save: trimmed, without the rows left empty. */
export const cleanEntries = (rows: Pronunciation[]): Pronunciation[] =>
  rows.map(trimmed).filter((row) => !isBlank(row));

/**
 * What is wrong with each row, by the limits of the main process and the
 * sidecar (`length` counts UTF-16 units, as they do). Words are case-sensitive.
 */
export function entryErrors(rows: Pronunciation[]): (EntryError | null)[] {
  const seen = new Set<string>();
  return rows.map(trimmed).map((row) => {
    const { from, to } = row;
    if (isBlank(row)) return null;
    if (!from) return { field: 'from', text: 'Enter a word.', missing: true };
    if (!VISIBLE.test(from)) return { field: 'from', text: 'This word has no visible characters.' };
    if (LONE_SURROGATE.test(from)) return { field: 'from', text: 'One character is damaged. Type it again.' };
    if (from.length > MAX_FROM) return { field: 'from', text: `Use at most ${MAX_FROM} characters.` };
    if (seen.has(from)) return { field: 'from', text: 'This word is already in the list.' };
    seen.add(from);
    if (!to) return { field: 'to', text: 'Enter a respelling.', missing: true };
    if (LONE_SURROGATE.test(to)) return { field: 'to', text: 'One character is damaged. Type it again.' };
    if (to.length > MAX_TO) return { field: 'to', text: `Use at most ${MAX_TO} characters.` };
    return null;
  });
}
