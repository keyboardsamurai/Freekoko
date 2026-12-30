// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { insertText, readDroppedText } from './textFile';

const read = (name: string, ...parts: (string | number[])[]) =>
  readDroppedText([
    new File(parts.map((p) => (typeof p === 'string' ? p : new Uint8Array(p))), name),
  ]);

describe('readDroppedText', () => {
  it.each<[string, (string | number[])[]]>([
    ['UTF-8', ['Grüße\r\nzwei']],
    ['UTF-8 with a BOM', [[0xef, 0xbb, 0xbf], 'Grüße\nzwei']],
    ['Windows-1252', ['Gr', [0xfc, 0xdf], 'e\nzwei']],
    ['UTF-16', [[0xff, 0xfe], [...'Grüße\nzwei'].flatMap((c) => [c.charCodeAt(0), 0])]],
  ])('reads %s', async (_name, parts) => {
    expect(await read('a.TXT', ...parts)).toEqual({ text: 'Grüße\nzwei' });
  });

  it('refuses other files, several, empty and huge ones', async () => {
    expect(await read('book.epub', 'x')).toHaveProperty('error', expect.stringMatching(/Audiobook/));
    expect(await read('a.md', ' \n')).toHaveProperty('error', 'There is no text in this file.');
    expect(await read('a.txt', new Array(5 * 1024 * 1024 + 1).fill(97))).toHaveProperty(
      'error',
      expect.stringMatching(/5 MB/)
    );
    const file = new File(['x'], 'a.txt');
    expect(await readDroppedText([file, file])).toHaveProperty('error', expect.stringMatching(/one/));
  });
});

describe('insertText', () => {
  afterEach(() => {
    delete (document as Partial<Document>).execCommand;
  });

  it('types a long text as HTML, without the last line break', () => {
    const editor = document.body.appendChild(document.createElement('textarea'));
    const exec = vi.fn(() => true);
    const onText = vi.fn();
    document.execCommand = exec;
    insertText(editor, 'a <b>\n', [0, 0], onText);
    expect(exec).toHaveBeenLastCalledWith('insertText', false, 'a <b>\n');
    insertText(editor, 'a <b> &amp;\n'.repeat(200), [0, 0], onText);
    const line = 'a &lt;b&gt; &amp;amp;\n';
    expect(exec).toHaveBeenLastCalledWith('insertHTML', false, line.repeat(200).slice(0, -1));
    expect(onText).not.toHaveBeenCalled();
    editor.remove();
  });

  it('never types into another field when the editor cannot take the focus', () => {
    const other = document.body.appendChild(document.createElement('input'));
    other.focus();
    const editor = document.createElement('textarea'); // detached, as good as hidden
    editor.value = 'ab';
    const exec = vi.fn(() => true);
    const onText = vi.fn();
    document.execCommand = exec;
    insertText(editor, 'X', [1, 1], onText);
    expect(exec).not.toHaveBeenCalled();
    expect(onText).toHaveBeenCalledWith('aXb');
    other.remove();
  });
});
