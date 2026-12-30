import { isSpeakable, type Chapter } from './chapters';

const MAX_SETEXT_HEADING_CHARS = 100;
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', copy: '©',
};

/** Hides ASCII punctuation from the syntax patterns, in the private use area. */
const protect = (s: string): string =>
  s.replace(/[!-/:-@[-`{-~]/g, (c) => String.fromCharCode(0xe000 + c.charCodeAt(0)));
const unprotect = (s: string): string =>
  s.replace(/[\ue021-\ue07e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));

function decodeEntity(match: string, name: string): string {
  if (name[0] !== '#') return ENTITIES[name] ?? match;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
}

// Built once: a hostile file has millions of table cells or paragraphs.
const TARGET = String.raw`\((?:[^()]|\([^()]*\))*\)`;
const IMAGE = new RegExp(String.raw`!\[[^[\]]*\](?:${TARGET}|\[[^[\]]*\])?`, 'g');
const LINK = new RegExp(String.raw`\[([^[\]]*)\](?:${TARGET}|\[[^[\]]*\])`, 'g');

/** One paragraph, heading, list item or table cell as plain prose. */
function inline(source: string): string {
  if (!source) return '';
  let s = source
    .replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => protect(c))
    // Whole runs only: trying every part of a long run is quadratic.
    .replace(/(?<!`)(`+)(?!`)([^`]+)\1(?!`)/g, (_, _ticks, code: string) => protect(code))
    .replace(IMAGE, '')
    .replace(/\[\^[^[\]]+\]/g, '')
    .replace(LINK, '$1')
    .replace(/<((?:https?:\/\/|mailto:)[^<>\s]+)>/gi, (_, url: string) => protect(url))
    .replace(/<br\b[^<>]*>/gi, ' ')
    .replace(/<\/?[a-z][^<>]*>/gi, '');
  // Repeated for nesting: `**bold with *italic* inside**`.
  for (let i = 0; i < 3; i++) {
    s = s
      .replace(/(\*{1,3})(?=\S)([^*]+)(?<=\S)\1/g, '$2')
      // Inside a word an underscore is a character: snake_case.
      .replace(/(?<![\p{L}\p{N}_])(_{1,3})(?=\S)([^_]+)(?<=\S)\1(?![\p{L}\p{N}_])/gu, '$2')
      .replace(/~~(?=\S)([^~]+)(?<=\S)~~/g, '$1');
  }
  return unprotect(s.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]+);/gi, decodeEntity))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ends with punctuation, so that headings and list items don't run together. */
const sentence = (s: string): string => (!s || /[.!?:;,…]["'”’»)]*$/.test(s) ? s : `${s}.`);

const isTableRule = (line = ''): boolean =>
  line.includes('|') && line.includes('-') && /^[\s|:-]+$/.test(line);

const tableRow = (line: string): string =>
  sentence(line.split(/(?<!\\)\|/).map(inline).filter(Boolean).join(', '));

/** Starts with a key: a plain `---` is a rule. */
const FRONT_MATTER = /^---\n(?=[\w-]+\s*:)[^]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/;

/** Drops what is never spoken and spans lines: front matter, code, comments. */
function dropBlocks(markdown: string): string[] {
  const kept: string[] = [];
  let fence = '';
  for (const line of markdown.replace(FRONT_MATTER, '').split('\n')) {
    const marker = /^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])\s+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
    } else if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1];
      kept.push('');
    } else {
      kept.push(line);
    }
  }
  return kept
    .join('\n')
    .replace(/<!--[^]*?(?:-->|$)/g, '')
    .replace(/<(script|style)\b[^]*?(?:<\/\1\s*>|$)/gi, '')
    .split('\n');
}

/**
 * Speakable prose from Markdown, one chapter per `#` or `##` heading. Text
 * before the first heading comes first, with an empty title.
 */
export function markdownChapters(markdown: string): Chapter[] {
  const chapters: { title: string; blocks: string[] }[] = [{ title: '', blocks: [] }];
  let paragraph: string[] = [];
  let inItem = false;
  let inTable = false;

  const add = (block: string): void => {
    if (block) chapters[chapters.length - 1].blocks.push(block);
  };
  const flush = (): void => {
    const text = inline(paragraph.join('\n'));
    add(inItem ? sentence(text) : text);
    paragraph = [];
    inItem = false;
  };
  const heading = (level: number, source: string): void => {
    const title = inline(source);
    if (level <= 2) chapters.push({ title, blocks: [] });
    else add(sentence(title));
  };

  const lines = dropBlocks(markdown);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/^ {0,3}(?:> ?)+/, '');

    const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
    const isRow: boolean =
      /^\s*\|/.test(line) || (line.includes('|') && (inTable || isTableRule(lines[i + 1])));
    inTable = isRow;
    if (!line.trim()) {
      flush();
    } else if (atx) {
      flush();
      heading(atx[1].length, (atx[2] ?? '').replace(/(^|\s)#+\s*$/, ''));
    } else if (/^ {0,3}(?:=+|-+)\s*$/.test(line) && paragraph.length && !inItem) {
      const text = paragraph.join('\n');
      if (text.length <= MAX_SETEXT_HEADING_CHARS) {
        paragraph = [];
        heading(1, text);
      } else {
        flush();
      }
    } else if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flush();
    } else if (isRow) {
      flush();
      if (!isTableRule(line)) add(tableRow(line));
    } else if (/^ {0,3}\[[^\]^][^\]]*\]:\s*\S/.test(line)) {
      flush(); // link definition
    } else {
      const item = /^\s*([-*+]|(\d{1,9})[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
      // In running text, "1986. That was…" is a wrapped line, not item 1986.
      const startsItem = item && (!item[2] || item[2] === '1' || inItem || !paragraph.length);
      if (startsItem) {
        flush();
        inItem = true;
      }
      paragraph.push(
        startsItem ? item[3] : line.replace(/^ {0,3}\[\^[^\]]+\]:\s*/, '')
      );
    }
  }
  flush();

  return chapters
    .filter(({ blocks }) => blocks.some(isSpeakable))
    .map(({ title, blocks }) => ({
      title,
      text: (title ? [sentence(title), ...blocks] : blocks).join('\n\n'),
    }));
}
