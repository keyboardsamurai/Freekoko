import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { importDocument } from './importDocument';

let dir: string;
let importsDir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'import-'));
  importsDir = path.join(dir, 'imports');
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const file = async (name: string, content: string | Buffer = '') => {
  const p = path.join(dir, name);
  await fs.writeFile(p, content);
  return p;
};

/** An `execFile` that ends with the given result. */
const fakeExec = (stdout: string, err: object | null = null, stderr = '') =>
  vi.fn((_cmd, _args, _opts, cb) => {
    cb(err && Object.assign(new Error('failed'), err), stdout, stderr);
  });
const run = (p: string, exec: unknown = fakeExec(''), keep?: string[]) =>
  importDocument(p, { importsDir, binary: '/bin/sidecar', keep, exec: exec as typeof execFile });
const read = (book: Awaited<ReturnType<typeof run>>) =>
  Promise.all(book.chapters.map((c) => fs.readFile(c.path, 'utf8')));

describe('text and Markdown', () => {
  it('stages numbered chapter files', async () => {
    const book = await run(await file('My Book.md', '\ufeff# Über: uns/../\nHi.\n\n## Zwei\nHo.\n'));
    expect(book).toMatchObject({ title: 'My Book', chapters: [{ title: 'Über: uns/../', chars: 19 }, { title: 'Zwei' }] });
    const [a, b] = book.chapters.map((c) => path.relative(importsDir, c.path));
    expect(a).toMatch(/^[\da-f-]{36}\/001_Über-uns\.txt$/);
    expect(path.basename(b)).toBe('002_Zwei.txt');
    expect((await read(book))[1]).toBe('Zwei.\n\nHo.');
  });

  it('reads UTF-8, Windows-1252 and UTF-16', async () => {
    const texts = [
      Buffer.from('\ufeffKäse'),
      Buffer.from([0x93, 0x4b, 0xe4, 0x73, 0x65, 0x94]),
      Buffer.from('\ufeffKäse', 'utf16le'),
    ].map(async (bytes, i) => (await read(await run(await file(`${i}.txt`, bytes))))[0]);
    expect(await Promise.all(texts)).toEqual(['Käse', '“Käse”', 'Käse']);
  });

  it('splits every chapter that is too long, whatever the format', async () => {
    const prose = 'A short sentence here. '.repeat(2000);
    const long = '🎧'.repeat(100);
    const md = await run(await file('b.md', `# Alpha\n${prose}\n\n# Beta\nShort.\n\n# ${long}\n${prose}`));
    expect(md.chapters.map((c) => c.title)).toEqual([
      'Alpha, part 1', 'Alpha, part 2', 'Alpha, part 3', 'Beta',
      ...[1, 2, 3].map((n) => `${'🎧'.repeat(92)}, part ${n}`),
    ]);
    const words = (await read(md)).slice(0, 3).join(' ').replace(/\s+/g, ' ');
    expect(words).toBe(`Alpha. ${prose.trim()}`);

    const epub = JSON.stringify({ chapters: [{ title: 'A', text: prose }, { title: '', text: prose }] });
    const others = [
      await run(await file('c.txt', `Chapter 1\n\n${prose}\n\nChapter 2\n\n${prose}`)),
      await run(await file('d.epub'), fakeExec(epub)),
      await run(await file('e.docx'), fakeExec(`Kapitel 1\n${prose}`)),
    ];
    expect(others.map((b) => b.chapters.map((c) => c.title))).toEqual([
      ['Chapter 1, part 1', 'Chapter 1, part 2', 'Chapter 1, part 3', 'Chapter 2, part 1', 'Chapter 2, part 2', 'Chapter 2, part 3'],
      ['A, part 1', 'A, part 2', 'A, part 3', 'Chapter 2, part 1', 'Chapter 2, part 2', 'Chapter 2, part 3'],
      ['Kapitel 1, part 1', 'Kapitel 1, part 2', 'Kapitel 1, part 3'],
    ]);
    for (const c of [md, ...others].flatMap((b) => b.chapters)) expect(c.chars).toBeLessThanOrEqual(30_000);
  });

  it('names a single chapter after the book', async () => {
    expect((await run(await file('Note.txt', 'Hello.'))).chapters[0].title).toBe('Note');
  });

  it('removes imports older than 7 days, except the saved list', async () => {
    const make = async (name: string, days: number) => {
      await fs.mkdir(path.join(importsDir, name), { recursive: true });
      const at = Date.now() / 1000 - days * 86_400;
      await fs.utimes(path.join(importsDir, name), at, at);
    };
    await make('old', 8);
    await make('new', 6);
    await make('saved', 30);
    const left = () => fs.readdir(importsDir);
    // Without a word on what is in use, nothing goes.
    await run(await file('a.txt', 'x'));
    expect(await left()).toEqual(expect.arrayContaining(['new', 'old', 'saved']));
    await run(await file('a.txt', 'x'), undefined, [path.join(importsDir, 'saved', '001_a.txt')]);
    expect(await left()).toEqual(expect.arrayContaining(['new', 'saved']));
    expect(await left()).not.toContain('old');
  });
});

describe('refusals', () => {
  it.each([
    ['a.txt', 5],
    ['a.docx', 20],
    ['a.pdf', 50],
  ])('refuses an oversized %s without reading it', async (name, mb) => {
    const p = await file(name);
    await fs.truncate(p, mb * 1024 * 1024 + 1);
    const exec = fakeExec('');
    await expect(run(p, exec)).rejects.toMatchObject({ code: 'import_file_too_large' });
    expect(exec).not.toHaveBeenCalled();
  });

  it('refuses more than 2,000 chapters', async () => {
    expect((await run(await file('ok.md', '# a\nb\n'.repeat(2000)))).chapters).toHaveLength(2000);
    await expect(run(await file('no.md', '# a\nb\n'.repeat(2001)))).rejects.toMatchObject({
      code: 'import_too_complex',
    });
  });

  it('refuses unknown types, missing files, directories and empty text', async () => {
    await expect(run(await file('a.mp3'))).rejects.toMatchObject({ code: 'import_unsupported' });
    await expect(run(await file('a.constructor'))).rejects.toMatchObject({ code: 'import_unsupported' });
    await expect(run(path.join(dir, 'none.txt'))).rejects.toMatchObject({ code: 'import_not_found' });
    await fs.mkdir(path.join(dir, 'd.txt'));
    await expect(run(path.join(dir, 'd.txt'))).rejects.toMatchObject({ code: 'import_not_found' });
    await expect(run(await file('e.txt', ' \n--\n'))).rejects.toMatchObject({ code: 'import_no_text' });
  });
});

describe('extract', () => {
  const json = (chapters: unknown, extra = {}) => JSON.stringify({ format: 'epub', title: null, author: null, chapters, ...extra });

  it('runs the sidecar and keeps metadata and chapters', async () => {
    const p = await file('x.epub');
    const exec = fakeExec(json([{ title: 'A', text: 'One.' }, { title: 'E', text: ' ' }, { title: '', text: 'Two.' }], { title: 'T', author: 'W' }));
    const book = await run(p, exec);
    expect(exec.mock.calls[0].slice(0, 2)).toEqual(['/bin/sidecar', ['extract', p]]);
    expect(exec.mock.calls[0][2]).toMatchObject({ timeout: 60_000 });
    expect(book).toMatchObject({ title: 'T', author: 'W', chapters: [{ title: 'A' }, { title: 'Chapter 2' }] });
  });

  it('passes on what a book lacks, and only then', async () => {
    const p = await file('x.epub');
    const chapters = [{ title: 'A', text: 'One.' }];
    const missingSections = ['OEBPS/ch3.xhtml', 7, 'a\n'.repeat(300)];
    const book = await run(p, fakeExec(json(chapters, { missingSections })));
    expect(book.missingSections).toEqual(['OEBPS/ch3.xhtml', '', 'a '.repeat(100).trim()]);
    for (const none of [undefined, null, [], 'x']) {
      expect(await run(p, fakeExec(json(chapters, { missingSections: none })))).not.toHaveProperty('missingSections');
    }
  });

  it('splits a one-page PDF at the headings the sidecar kept apart', async () => {
    const text = 'Chapter 1\n\nIt was late.\n\nChapter 2\n\nIt was early.';
    const book = await run(await file('x.pdf'), fakeExec(json([{ title: 'Chapter 1', text }])));
    expect(book.chapters.map((c) => c.title)).toEqual(['Chapter 1', 'Chapter 2']);
  });

  it('splits a single long chapter', async () => {
    const text = Array(30).fill('word '.repeat(200)).join('\n\n');
    const book = await run(await file('x.pdf'), fakeExec(json([{ title: 'x', text }])));
    expect(book.chapters.map((c) => c.title)).toEqual(['Part 1', 'Part 2']);
  });

  it('kills a running converter when the app exits', async () => {
    const before = process.listeners('exit');
    const kill = vi.fn();
    let end: (err: null, stdout: string, stderr: string) => void = () => {};
    const exec = vi.fn((_cmd, _args, _opts, cb) => {
      end = cb;
      return { kill };
    });
    const done = run(await file('x.pdf'), exec);
    await vi.waitFor(() => expect(exec).toHaveBeenCalled());
    const added = process.listeners('exit').filter((l) => !before.includes(l));
    expect(added).toHaveLength(1);
    added[0](0);
    expect(kill).toHaveBeenCalledWith('SIGKILL');

    end(null, json([{ title: 'A', text: 'One.' }]), '');
    await done;
    expect(process.listeners('exit')).toEqual(before);
  });

  it.each([
    ['encrypted', 'import_protected', 'password'],
    ['no_text', 'import_empty', 'no text'],
    ['unsupported_format', 'import_damaged', 'not a PDF'],
    ['parse_failed', 'import_damaged', 'the detail'],
    ['too_large', 'import_too_complex', 'the detail'],
    ['file_not_found', 'import_not_found', 'not found'],
  ])('maps %s to %s', async (error, code, message) => {
    const exec = fakeExec(JSON.stringify({ error, message: 'the detail' }), { code: 1 });
    await expect(run(await file('x.pdf'), exec)).rejects.toMatchObject({
      code,
      message: expect.stringContaining(message),
    });
  });

  it.each(['', '{"chap', 'null', '[]', '{}', '{"chapters":[{"title":"x"}]}', '{"chapters":[null]}'])(
    'fails on malformed output %j',
    async (stdout) =>
      expect(run(await file('x.pdf'), fakeExec(stdout))).rejects.toMatchObject({ code: 'import_failed' })
  );

  it.each([
    [{ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, 'import_too_long'],
    [{ code: null, killed: true, signal: 'SIGKILL' }, 'import_too_complex'],
    [{ code: 'ENOENT' }, 'import_failed'],
    [{ code: null, killed: false, signal: 'SIGSEGV' }, 'import_damaged'],
  ])('maps a child that ended with %j to %s', async (err, code) => {
    await expect(run(await file('x.pdf'), fakeExec('', err))).rejects.toMatchObject({ code });
  });

  it('refuses more than 5 million characters', async () => {
    const exec = fakeExec(json([{ title: 'x', text: 'a'.repeat(5_000_001) }]));
    await expect(run(await file('x.pdf'), exec)).rejects.toMatchObject({ code: 'import_too_long' });
  });
});

describe('textutil', () => {
  it('fails when it prints only an error, whatever its exit code', async () => {
    const exec = fakeExec('', null, 'Error reading x.docx.');
    await expect(run(await file('x.docx'), exec)).rejects.toMatchObject({ code: 'import_damaged' });
  });

  it.runIf(process.platform === 'darwin').each(['docx', 'doc', 'rtf', 'odt', 'html'])(
    'converts a real %s file',
    async (ext) => {
      const src = await file('src.text', 'Kapitel 1\n\nHällo “Welt”.\n\nKapitel 2\n\nZwei.\n');
      const p = path.join(dir, `b.${ext}`);
      execFileSync('/usr/bin/textutil', ['-convert', ext, '-format', 'txt', '-inputencoding', 'UTF-8', src, '-output', p]);
      const book = await run(p, execFile);
      expect(book.chapters.map((c) => c.title)).toEqual(['Kapitel 1', 'Kapitel 2']);
      expect((await read(book))[0]).toBe('Kapitel 1\n\nHällo “Welt”.');
    }
  );

  it.runIf(process.platform === 'darwin')('reads HTML in UTF-8 without a declared charset', async () => {
    const p = await file('a.htm', '<title>T</title><h1>Käse</h1><p>a<br>b</p><script>no()</script>');
    expect(await read(await run(p, execFile))).toEqual(['Käse\n\na\n\nb']);
  });
});
