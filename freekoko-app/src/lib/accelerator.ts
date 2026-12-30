import type { ShortcutAction } from '@shared/types';

export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  speakClipboard: 'Speak Clipboard',
  speakSelection: 'Speak Selection',
  togglePlayback: 'Pause/Resume',
  stop: 'Stop Speaking',
};

/** In the order macOS writes them. */
const MODIFIERS = [
  { name: 'Control', glyph: '⌃', aliases: ['control', 'ctrl'] },
  { name: 'Alt', glyph: '⌥', aliases: ['alt', 'option'] },
  { name: 'Shift', glyph: '⇧', aliases: ['shift'] },
  {
    name: 'Command',
    glyph: '⌘',
    aliases: ['command', 'cmd', 'commandorcontrol', 'cmdorctrl', 'super', 'meta'],
  },
];
/** What macOS calls the modifiers whose Electron name differs. */
const SPOKEN: Record<string, string> = { Alt: 'Option' };

/** `KeyboardEvent.code` → Electron key, for codes that need a table. */
const KEYS: Record<string, string> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Enter: 'Return',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
  NumpadDecimal: 'numdec',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
};
/** Codes that are already the Electron name. */
const SAME_NAME =
  /^(Space|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Escape|F([1-9]|1\d|2[0-4]))$/;
const F_KEY = /^F\d+$/i;

const GLYPHS: Record<string, string> = {
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  return: '↩',
  enter: '↩',
  tab: '⇥',
  backspace: '⌫',
  delete: '⌦',
  escape: '⎋',
  esc: '⎋',
  home: '↖',
  end: '↘',
  pageup: '⇞',
  pagedown: '⇟',
  plus: '+',
  numdec: 'Num .',
  numadd: 'Num +',
  numsub: 'Num -',
  nummult: 'Num *',
  numdiv: 'Num /',
};

type Modifiers = Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

function keyOfCode(code: string): string | undefined {
  return (
    /^(?:Key|Digit)(.)$/.exec(code)?.[1] ??
    code.replace(/^Numpad(\d)$/, 'num$1').match(/^num\d$/)?.[0] ??
    (SAME_NAME.test(code) ? code : KEYS[code])
  );
}

/**
 * The Electron accelerator for a key press; null for a modifier on its own or a
 * key Electron has no name for.
 *
 * ponytail: goes by the key's position, as Electron's global shortcuts do, so a
 * non-US layout shows the US letter; `navigator.keyboard.getLayoutMap()` could
 * translate it for display.
 */
export function acceleratorFromEvent(e: Modifiers & Pick<KeyboardEvent, 'code'>): string | null {
  const key = keyOfCode(e.code);
  if (!key) return null;
  const held = [e.ctrlKey, e.altKey, e.shiftKey, e.metaKey];
  return [...MODIFIERS.filter((_, i) => held[i]).map((m) => m.name), key].join('+');
}

function parse(accelerator: string) {
  const parts = accelerator.split('+');
  const key = parts.pop() ?? '';
  const names = parts.map((p) => p.toLowerCase());
  return { key, modifiers: MODIFIERS.filter((m) => m.aliases.some((a) => names.includes(a))) };
}

/** As macOS menus show it: `Control+Alt+S` → `⌃⌥S`. */
export function formatAccelerator(accelerator: string): string {
  const { key, modifiers } = parse(accelerator);
  const lower = key.toLowerCase();
  const shown =
    GLYPHS[lower] ??
    (/^num\d$/.test(lower) ? `Num ${lower[3]}` : key.length === 1 ? key.toUpperCase() : key);
  return modifiers.map((m) => m.glyph).join('') + shown;
}

/** For screen readers, which skip or misread the glyphs. */
export function speakAccelerator(accelerator: string): string {
  const { key, modifiers } = parse(accelerator);
  return [...modifiers.map((m) => SPOKEN[m.name] ?? m.name), key].join(' ');
}

/** One spelling per combination, however the settings file writes it. */
function canonical(accelerator: string): string {
  const { key, modifiers } = parse(accelerator.toLowerCase());
  const name = { enter: 'return', esc: 'escape' }[key] ?? key;
  return [...modifiers.map((m) => m.name), name].join('+').toLowerCase();
}

/** Combinations macOS or every app needs: taken globally, they'd stop working. */
const RESERVED = new Set(
  [
    ...['Q', 'W', 'H', 'M', 'C', 'V', 'X', 'A', 'Z', 'S', 'Tab', 'Space', '`', ','].map(
      (key) => `Command+${key}`
    ),
    'Shift+Command+Tab',
    'Shift+Command+Q',
    'Shift+Command+Z',
    'Shift+Command+3',
    'Shift+Command+4',
    'Shift+Command+5',
    'Alt+Command+Escape',
    'Control+Command+Q',
  ].map(canonical)
);

/** What to know about a shortcut that can be used, or null. VoiceOver's commands
 * are ⌃⌥ with a key, some with ⇧ or ⌘ as well. */
export function shortcutNote(accelerator: string): string | null {
  const held = parse(accelerator).modifiers.map((m) => m.name);
  return held.includes('Control') && held.includes('Alt')
    ? 'VoiceOver uses ⌃⌥ for its own commands. If you use VoiceOver, choose another shortcut.'
    : null;
}

/** Why an accelerator can't be used for an action, or null when it can. The
 * main process applies the same rules, except for the reserved list. */
export function shortcutError(
  accelerator: string,
  action: ShortcutAction,
  shortcuts: Record<ShortcutAction, string>
): string | null {
  const { key, modifiers } = parse(accelerator);
  const usable = modifiers.length ? modifiers.some((m) => m.name !== 'Shift') : F_KEY.test(key);
  if (!usable) return 'Add ⌘, ⌃ or ⌥.';
  const wanted = canonical(accelerator);
  if (RESERVED.has(wanted)) return 'macOS uses this shortcut. Choose another.';
  const other = (Object.keys(SHORTCUT_LABELS) as ShortcutAction[]).find(
    (a) => a !== action && shortcuts[a] && canonical(shortcuts[a]) === wanted
  );
  return other ? `Already used for ${SHORTCUT_LABELS[other]}. Choose another.` : null;
}
