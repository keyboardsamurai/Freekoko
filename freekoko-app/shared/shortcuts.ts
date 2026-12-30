import type { ShortcutAction } from './types';

/** For new installations and Restore Defaults; stored shortcuts are left alone.
 * Not ⌃⌥ with a key: those are VoiceOver's own commands. */
export const DEFAULT_SHORTCUTS: Readonly<Record<ShortcutAction, string>> = {
  speakClipboard: 'Control+Shift+Command+S',
  speakSelection: '',
  togglePlayback: 'Control+Shift+Command+P',
  stop: 'Control+Shift+Command+.',
};
