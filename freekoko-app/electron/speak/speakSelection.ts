import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Clipboard, NativeImage } from 'electron';

import type { SpeakFailure } from '../types';

// Speaks the text selected in the frontmost app by pressing ⌘C there. Needs the
// Accessibility permission. Self-contained, so that it can be removed.

const SETTLE_MS = 150;
const POLL_MS = 30;
const POLL_LIMIT_MS = 600;

type ClipboardLike = Pick<
  Clipboard,
  'availableFormats' | 'readText' | 'readHTML' | 'readRTF' | 'readImage' | 'write' | 'clear'
>;

export interface SelectionDeps {
  clipboard: ClipboardLike;
  isTrusted: (prompt: boolean) => boolean;
  /** Presses ⌘C in the frontmost app. */
  pressCopy?: () => Promise<unknown>;
  /** How many types macOS says the clipboard holds, private ones included. */
  countTypes?: () => Promise<number>;
  sleep?: (ms: number) => Promise<void>;
}

/** Key 8 is the C key's position; the explicit flags override held modifiers. */
const PRESS_COPY = `
ObjC.import('CoreGraphics');
for (const down of [true, false]) {
  const event = $.CGEventCreateKeyboardEvent(null, 8, down);
  $.CGEventSetFlags(event, 0x100000);
  $.CGEventPost(0, event);
}`;

const COUNT_TYPES = "ObjC.import('AppKit'); $.NSPasteboard.generalPasteboard.types.count";

const osascript = (script: string) =>
  promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], {
    timeout: 5000,
  });

const pressCopyKeys = (): Promise<unknown> => osascript(PRESS_COPY);
const countPasteboardTypes = async (): Promise<number> =>
  Number((await osascript(COUNT_TYPES)).stdout);

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** How Electron lists copied files. */
const FILES = 'text/uri-list';

/**
 * Returns what puts the clipboard back, or null when nothing on it can be saved.
 * Private formats beside text or an image are lost: many apps add some to
 * ordinary text. Files are not, though Finder puts their names there as text.
 */
async function saveClipboard(
  clipboard: ClipboardLike,
  countTypes: () => Promise<number>
): Promise<(() => void) | null> {
  const formats = clipboard.availableFormats();
  if (formats.includes(FILES)) return null;
  const data: { text?: string; html?: string; rtf?: string; image?: NativeImage } = {};
  const text = clipboard.readText();
  const html = clipboard.readHTML();
  const rtf = clipboard.readRTF();
  const image = clipboard.readImage();
  if (text) data.text = text;
  if (html) data.html = html;
  if (rtf) data.rtf = rtf;
  if (!image.isEmpty()) data.image = image;
  if (Object.keys(data).length > 0) return () => clipboard.write(data);
  // Electron doesn't list the private formats of other apps, so ask macOS
  // whether the clipboard is really empty.
  if (formats.length > 0 || (await countTypes()) !== 0) return null;
  return () => clipboard.clear();
}

let busy = false;

/**
 * The selected text, or null when a previous call is still running: a second
 * one would save the emptied clipboard and lose what the user had there.
 */
export async function readSelection({
  clipboard,
  isTrusted,
  pressCopy = pressCopyKeys,
  countTypes = countPasteboardTypes,
  sleep = wait,
}: SelectionDeps): Promise<{ text: string } | { failure: SpeakFailure } | null> {
  if (busy) return null;
  if (!isTrusted(false)) {
    isTrusted(true);
    return {
      failure: {
        code: 'accessibility_required',
        message: 'Allow freekoko under Privacy & Security > Accessibility.',
      },
    };
  }
  busy = true;
  try {
    const restore = await saveClipboard(clipboard, countTypes);
    if (!restore) {
      return {
        failure: {
          code: 'clipboard_busy',
          message:
            "Can't read the selection while the clipboard holds a file or another kind of content.",
        },
      };
    }
    let text = '';
    try {
      clipboard.clear();
      // The shortcut's own keys are still held down.
      await sleep(SETTLE_MS);
      await pressCopy();
      for (let waited = 0; !(text = clipboard.readText()) && waited < POLL_LIMIT_MS; ) {
        await sleep(POLL_MS);
        waited += POLL_MS;
      }
    } finally {
      restore();
    }
    return text
      ? { text }
      : { failure: { code: 'selection_empty', message: 'No text is selected.' } };
  } catch {
    return {
      failure: { code: 'selection_failed', message: "The selected text couldn't be copied." },
    };
  } finally {
    busy = false;
  }
}
