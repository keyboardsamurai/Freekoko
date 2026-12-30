import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type { ImportedBook } from '../types';
import { capChapter, isSpeakable, normalizeText, splitPlainText, type Chapter } from './chapters';
import { markdownChapters } from './markdown';
import { pruneImports, stageChapters } from './staging';

const MB = 1024 * 1024;
const MAX_CHARS = 5_000_000;
const MAX_CHAPTERS = 2000;
const MAX_TITLE_CHARS = 200;
const TIMEOUT_MS = 60_000;
/** More than `MAX_CHARS` can take up, JSON escapes included. */
const MAX_OUTPUT_BYTES = 32 * MB;

type Kind = 'txt' | 'md' | 'textutil' | 'extract';
const KINDS: Record<string, Kind> = {
  txt: 'txt', md: 'md',
  docx: 'textutil', doc: 'textutil', rtf: 'textutil', odt: 'textutil',
  html: 'textutil', htm: 'textutil',
  pdf: 'extract', epub: 'extract',
};
const MAX_FILE_MB: Record<Kind, number> = { txt: 5, md: 5, textutil: 20, extract: 50 };

export const IMPORT_EXTENSIONS = Object.keys(KINDS);

export type ImportErrorCode =
  | 'import_unsupported'
  | 'import_empty'
  | 'import_no_text'
  | 'import_file_too_large'
  | 'import_too_long'
  | 'import_too_complex'
  | 'import_protected'
  | 'import_damaged'
  | 'import_not_found'
  | 'import_failed';

export class ImportError extends Error {
  constructor(
    readonly code: ImportErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'ImportError';
  }
}

export interface ImportOptions {
  /** `userData/imports`. */
  importsDir: string;
  /** The sidecar binary: `supervisor.resolveBinary()`. */
  binary: string;
  /** Chapter files still in use. Without it, no old import is removed. */
  keep?: string[];
  /** Injected execFile (tests). */
  exec?: typeof execFile;
}

interface Extracted {
  title?: string;
  author?: string;
  chapters: Chapter[];
  missingSections?: string[];
}

const tooLong = (): ImportError =>
  new ImportError('import_too_long', 'The document has more than 5 million characters.');

/** Runs a converter to its end. A non-zero exit is reported, not thrown. */
function run(
  exec: typeof execFile,
  command: string,
  args: string[]
): Promise<{ failed: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // The timeout ends with the app, so the child has to end with it too.
    const killOnExit = (): void => void child.kill('SIGKILL');
    process.once('exit', killOnExit);
    const child = exec(
      command,
      args,
      { encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: TIMEOUT_MS, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => {
        process.off('exit', killOnExit);
        // A number is the exit code; everything else means there is no result.
        if (err && typeof err.code !== 'number') {
          if ((err.code as unknown) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reject(tooLong());
          else if (err.killed) {
            reject(new ImportError('import_too_complex', 'Reading the document took more than 60 seconds.'));
          } else {
            // A signal: the converter crashed on this document.
            reject(new ImportError(err.signal ? 'import_damaged' : 'import_failed', err.message));
          }
          return;
        }
        resolve({ failed: err !== null, stdout, stderr });
      }
    );
  });
}

/** 0x80 to 0x9f in Windows-1252, where Latin-1 only has control characters. */
const CP1252 = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';

function decode(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le').slice(1);
  if (isUtf8(bytes)) return bytes.toString('utf8').replace(/^\ufeff/, '');
  return bytes.toString('latin1').replace(/[\x80-\x9f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]);
}

async function convertWithTextutil(exec: typeof execFile, file: string, ext: string): Promise<string> {
  const args = ['-convert', 'txt', '-stdout', '-encoding', 'UTF-8', '-noload'];
  // Without a declared charset textutil reads HTML as Latin-1.
  if (ext.startsWith('htm') && isUtf8(await readFile(file))) args.push('-inputencoding', 'UTF-8');
  const { failed, stdout, stderr } = await run(exec, '/usr/bin/textutil', [...args, file]);
  // textutil exits with 0 even when it could not read the file.
  if (failed || (!stdout && stderr.trim())) {
    throw new ImportError('import_damaged', stderr.trim() || 'The document could not be converted.');
  }
  // Every line it prints is a paragraph.
  return normalizeText(stdout).replace(/\n+/g, '\n\n');
}

/** What `extract` reports, and its own message where that says too little. */
const EXTRACT_ERRORS: Record<string, [ImportErrorCode, string?]> = {
  encrypted: ['import_protected', 'The document is protected with a password or DRM.'],
  unsupported_format: ['import_damaged', 'The document is not a PDF or EPUB file.'],
  file_not_found: ['import_not_found', 'The file was not found.'],
  parse_failed: ['import_damaged'],
  no_text: ['import_empty', 'There is no text in this document.'],
  too_large: ['import_too_complex'],
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

async function extract(exec: typeof execFile, binary: string, file: string): Promise<Extracted> {
  const { failed, stdout, stderr } = await run(exec, binary, ['extract', file]);
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new ImportError('import_failed', stderr.trim().slice(-500) || 'The document could not be read.');
  }
  if (isObject(json) && typeof json.error === 'string') {
    const [code, message] = (Object.hasOwn(EXTRACT_ERRORS, json.error) &&
      EXTRACT_ERRORS[json.error]) || ['import_failed' as const];
    throw new ImportError(code, message ?? (text(json.message) || 'The document could not be read.'));
  }
  if (
    failed ||
    !isObject(json) ||
    !Array.isArray(json.chapters) ||
    !json.chapters.every((c) => isObject(c) && typeof c.text === 'string')
  ) {
    throw new ImportError('import_failed', 'The document could not be read.');
  }
  return {
    title: text(json.title),
    author: text(json.author),
    chapters: json.chapters.map((c) => ({ title: text(c.title), text: normalizeText(c.text) })),
    ...(Array.isArray(json.missingSections) && {
      missingSections: json.missingSections.map((name) => cleanTitle(text(name))),
    }),
  };
}

const totalChars = (chapters: Chapter[]): number => chapters.reduce((n, c) => n + c.text.length, 0);

const cleanTitle = (title = ''): string =>
  title
    .replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, MAX_TITLE_CHARS)
    .replace(/[\ud800-\udbff]$/, '') // half a character
    .trim();

/** Reads a document, splits it into chapters and stages them as text files. */
export async function importDocument(
  file: string,
  { importsDir, binary, keep, exec = execFile }: ImportOptions
): Promise<ImportedBook> {
  if (keep) await pruneImports(importsDir, keep);

  const ext = path.extname(file).slice(1).toLowerCase();
  const kind = Object.hasOwn(KINDS, ext) ? KINDS[ext] : undefined;
  if (!kind) throw new ImportError('import_unsupported', `.${ext} files are not supported.`);
  if (!path.isAbsolute(file)) throw new ImportError('import_failed', 'The file path is not absolute.');
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new ImportError('import_not_found', 'The file was not found.');
  if (info.size > MAX_FILE_MB[kind] * MB) {
    throw new ImportError('import_file_too_large', `The file is larger than ${MAX_FILE_MB[kind]} MB.`);
  }

  let doc: Extracted;
  if (kind === 'extract') {
    doc = await extract(exec, binary, file);
  } else if (kind === 'textutil') {
    doc = { chapters: [{ title: '', text: await convertWithTextutil(exec, file, ext) }] };
  } else {
    const source = normalizeText(decode(await readFile(file)));
    doc = { chapters: kind === 'md' ? markdownChapters(source) : [{ title: '', text: source }] };
  }
  if (totalChars(doc.chapters) > MAX_CHARS) throw tooLong();

  let chapters = doc.chapters.filter((c) => isSpeakable(c.text));
  // One chapter without a heading of its own: the format gave no structure.
  if (chapters.length === 1 && (kind === 'extract' || !chapters[0].title)) {
    const parts = splitPlainText(chapters[0].text);
    if (parts.length > 1 || !chapters[0].title) chapters = parts;
  }
  if (!chapters.length) {
    // Only a PDF or EPUB can consist of pictures of its pages.
    throw new ImportError(
      kind === 'extract' ? 'import_empty' : 'import_no_text',
      'There is no text in this document.'
    );
  }

  const title = cleanTitle(doc.title) || cleanTitle(path.basename(file, path.extname(file))) || 'Untitled';
  const author = cleanTitle(doc.author);
  chapters = chapters.flatMap((c, i) =>
    capChapter({
      title: cleanTitle(c.title) || (chapters.length === 1 ? title : i === 0 ? 'Introduction' : `Chapter ${i + 1}`),
      text: c.text.trim(),
    })
  );
  // Splitting adds a few hundred at most, so only a broken or hostile document gets here.
  if (chapters.length > MAX_CHAPTERS) {
    throw new ImportError('import_too_complex', `The document has more than ${MAX_CHAPTERS} chapters.`);
  }
  return {
    title,
    ...(author && { author }),
    chapters: await stageChapters(importsDir, chapters),
    ...(doc.missingSections?.length && { missingSections: doc.missingSections }),
  };
}
