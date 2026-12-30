export interface Chapter {
  /** Empty when the document gave none. */
  title: string;
  /** Paragraphs separated by blank lines. */
  text: string;
}

const PART_CHARS = 20_000;
/**
 * The audiobook job holds a whole chapter's audio in memory and writes it at
 * the end: this much text is about half an hour, or 200 MB of samples.
 */
const MAX_CHAPTER_CHARS = 30_000;
const MAX_HEADING_CHARS = 100;

export const isSpeakable = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

/** LF line ends; form feeds and Unicode paragraph separators become blank lines. */
export const normalizeText = (text: string): string =>
  text
    .replace(/\r\n?|\u2028|\u0085/g, '\n')
    .replace(/[\f\u2029]/g, '\n\n')
    .replaceAll('\0', '');

/**
 * Whether a line reads "Chapter 1", "Kapitel zwei: …", "Part One" or similar.
 * A sentence that merely starts with one of the words must not: "Part of the
 * problem was …", "Chapter 3 was the best."
 */
function isHeading(line: string): boolean {
  if (line.length > MAX_HEADING_CHARS) return false;
  const keyword = /^(chapter|kapitel|part|teil)\b/i.exec(line)?.[1];
  if (!keyword) return false;
  const rest = line.slice(keyword.length);
  if (/^\s+(\d+|[IVXLCDM]+|[ivxlcdm]+)(\s*$|\s*[.:)–—-]|\s+\p{Lu})/u.test(rest)) return true;
  if (/[.,;]$/.test(rest)) return false;
  return /^(\s*:|\s+[–—-])\s*\S|^\s+\p{Lu}/u.test(rest) || (/^[ck]/i.test(keyword) && /^\s+\S/.test(rest));
}

/** Splits at heading lines, or returns `null` when there are none. */
function splitAtHeadings(text: string): Chapter[] | null {
  const chapters: { title: string; lines: string[] }[] = [{ title: '', lines: [] }];
  // A heading follows a blank line or another heading (a table of contents);
  // otherwise it is a wrapped line of prose.
  let mayStart = true;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const heading: boolean = mayStart && isHeading(line);
    if (heading) chapters.push({ title: line, lines: [] });
    else chapters[chapters.length - 1].lines.push(raw);
    mayStart = heading || line === '';
  }
  if (chapters.length === 1) return null;
  return chapters
    .map(({ title, lines }) => ({ title, body: lines.join('\n').trim() }))
    .filter(({ body }) => isSpeakable(body))
    .map(({ title, body }) =>
      title ? { title, text: `${title}\n\n${body}` } : { title: 'Introduction', text: body }
    );
}

/** Parts of about 20,000 characters, cut at paragraph breaks where possible. */
function splitIntoParts(text: string): Chapter[] {
  const parts: string[] = [];
  let part = '';
  for (const paragraph of text.split(/\n\s*\n/)) {
    // A longer paragraph is cut after a sentence, else at a space, else anywhere.
    const pieces =
      paragraph.length <= PART_CHARS
        ? [paragraph]
        : (paragraph.match(
            /[^]{1,19990}(?:[.!?…]["'”’»)]?\s|\n|$)|[^]{1,19990}(?:\s|$)|[^]{1,9990}/gu
          ) ?? []);
    for (const piece of pieces) {
      if (part && part.length + piece.length > PART_CHARS) {
        parts.push(part);
        part = '';
      }
      part += part ? `\n\n${piece.trim()}` : piece.trim();
    }
  }
  parts.push(part);
  const spoken = parts.filter(isSpeakable);
  return spoken.map((t, i) => ({
    title: spoken.length > 1 ? `Part ${i + 1}` : '',
    text: t,
  }));
}

/** Cuts an overlong chapter into "Alpha, part 1", "Alpha, part 2", … */
export function capChapter(chapter: Chapter): Chapter[] {
  if (chapter.text.length <= MAX_CHAPTER_CHARS) return [chapter];
  // Titles may have 200 characters, the number included; never half an emoji.
  const title = chapter.title.slice(0, 185).replace(/[\ud800-\udbff]$/, '').trim();
  const parts = splitIntoParts(chapter.text);
  if (parts.length === 1) return [{ ...chapter, text: parts[0].text }];
  return parts.map(({ text }, i) => ({ title: `${title}, part ${i + 1}`, text }));
}

/** Chapters of a text that carries no structure of its own. */
export function splitPlainText(text: string): Chapter[] {
  const headed = splitAtHeadings(text);
  return headed?.length ? headed : splitIntoParts(text);
}
