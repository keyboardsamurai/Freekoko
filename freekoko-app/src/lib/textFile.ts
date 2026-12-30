/** The same limit as for importing a text file (`electron/import/importDocument.ts`). */
const MAX_BYTES = 5 * 1024 * 1024;

/** Whether a drag brings files, not selected text. */
export const carriesFiles = (e: { dataTransfer: DataTransfer }): boolean =>
  e.dataTransfer.types.includes('Files');

function decode(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes);
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The text of dropped files, or a sentence that says why there is none. */
export async function readDroppedText(
  files: readonly File[]
): Promise<{ text: string } | { error: string }> {
  if (files.length !== 1) return { error: 'Drop one text file at a time.' };
  const [file] = files;
  if (!/\.(txt|md)$/i.test(file.name)) {
    return {
      error: 'Only text files (.txt or .md) can be dropped here. Use Audiobook for books and other documents.',
    };
  }
  if (file.size > MAX_BYTES) return { error: 'This file is larger than 5 MB. Use a shorter text.' };
  try {
    const text = decode(await file.arrayBuffer())
      .replace(/\r\n?/g, '\n')
      .replaceAll('\0', '');
    return text.trim() ? { text } : { error: 'There is no text in this file.' };
  } catch {
    return { error: "The file couldn't be read. Check that it still exists and try again." };
  }
}

const MANY_LINES = 100;

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Types `text` over a range of an editor, so that ⌘Z can undo it. The editor
 * must not be read-only, and no React effect may be running:
 * React would put the old text back for a moment, which breaks undo. `onText` gets the result if the edit
 * could only be made without undo, as in a hidden editor; that fires no `input`. */
export function insertText(
  editor: HTMLTextAreaElement,
  text: string,
  [start, end]: [number, number],
  onText: (text: string) => void
) {
  editor.focus();
  editor.setSelectionRange(start, end);
  // The command types into whatever has the focus, and a hidden editor can't.
  const focused = document.activeElement === editor;
  // Deprecated, but the only edit that ⌘Z can undo; it fires `input`.
  // For many lines that takes minutes, while HTML takes no time; but there undo
  // goes wrong if the text ends with a line break.
  const long = text.split('\n', MANY_LINES).length === MANY_LINES;
  const [command, value] = long
    ? ['insertHTML', escapeHtml(text.replace(/\n+$/, ''))]
    : ['insertText', text];
  if (focused && document.execCommand?.(command, false, value)) return;
  editor.setRangeText(text, start, end, 'end');
  onText(editor.value);
}
