import type { MenuItemConstructorOptions } from 'electron';

import type { MenuCommand, MenuState, NavTab, NavigatePayload } from '../shared/types';

export interface AppMenuActions {
  navigate: (to: NavigatePayload) => void;
  /** For the page. */
  command: (command: MenuCommand) => void;
  speakClipboard: () => void;
  togglePlayback: () => void;
  stopSpeaking: () => void;
  openUrl: (url: string) => void;
}

/** Until the page has reported. */
export const INITIAL_MENU_STATE: MenuState = {
  tab: 'generate',
  running: false,
  canSave: false,
  clip: false,
  playing: false,
  textShown: false,
  jobs: [],
};

const PROJECT_URL = 'https://github.com/keyboardsamurai/freekoko';

const VIEWS: { label: string; tab: NavTab }[] = [
  { label: 'Generate', tab: 'generate' },
  { label: 'Studio', tab: 'studio' },
  { label: 'Audiobook', tab: 'audiobook' },
  { label: 'History', tab: 'history' },
  { label: 'Logs', tab: 'logs' },
  { label: 'Settings', tab: 'settings' },
];

/** What ⌘↩ and ⌘. do in the views that have something to run. */
const RUN: Partial<Record<NavTab, [start: string, stop: string]>> = {
  generate: ['Generate', 'Stop Generating'],
  studio: ['Generate All', 'Stop Generating'],
  audiobook: ['Convert', 'Stop Converting'],
};

/**
 * The menu bar. Where a command has a shortcut in the page, the page gets the
 * key first; the menu shows it and does the same when clicked.
 */
export function buildAppMenu(
  appName: string,
  state: MenuState,
  { navigate, command, speakClipboard, togglePlayback, stopSpeaking, openUrl }: AppMenuActions
): MenuItemConstructorOptions[] {
  const run = RUN[state.tab];
  const [start, stop] = run ?? RUN.generate!;
  const hasReadingText = state.tab === 'generate' || state.tab === 'studio';
  return [
    {
      label: appName,
      submenu: [
        {
          label: `About ${appName}`,
          click: () => navigate({ tab: 'settings', section: 'about' }),
        },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'Command+,',
          click: () => navigate({ tab: 'settings' }),
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'Add Files…', accelerator: 'Command+O', click: () => command('add-files') },
        {
          label: 'Import Book…',
          accelerator: 'Shift+Command+O',
          click: () => command('import-book'),
        },
        { type: 'separator' },
        {
          label: start,
          accelerator: 'Command+Return',
          enabled: !!run && !state.running,
          click: () => command('start'),
        },
        {
          label: stop,
          accelerator: 'Command+.',
          enabled: !!run && state.running,
          click: () => command('stop'),
        },
        { type: 'separator' },
        {
          label: state.tab === 'studio' ? 'Export Script…' : 'Save Audio…',
          accelerator: 'Command+S',
          enabled: state.canSave,
          click: () => command('save'),
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Clear Logs',
          accelerator: 'Command+K',
          enabled: state.tab === 'logs',
          click: () => command('clear-logs'),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        ...VIEWS.map(({ label, tab }, i) => ({
          label,
          accelerator: `Command+${i + 1}`,
          click: () => navigate({ tab }),
        })),
        { type: 'separator' },
        {
          label: 'Bigger Text',
          accelerator: 'Command+Plus',
          enabled: hasReadingText,
          click: () => command('text-bigger'),
        },
        {
          // Where + is on Shift, people press ⌘=.
          label: 'Bigger Text (⌘=)',
          accelerator: 'Command+=',
          visible: false,
          acceleratorWorksWhenHidden: true,
          enabled: hasReadingText,
          click: () => command('text-bigger'),
        },
        {
          label: 'Smaller Text',
          accelerator: 'Command+-',
          enabled: hasReadingText,
          click: () => command('text-smaller'),
        },
        {
          label: 'Actual Size',
          accelerator: 'Command+0',
          enabled: hasReadingText,
          click: () => command('text-reset'),
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Playback',
      submenu: [
        {
          // No accelerator: a menu would take the Space of buttons and lists.
          label: state.playing ? 'Pause' : 'Play',
          toolTip: 'Space does the same when no text field or button is selected.',
          enabled: state.clip,
          click: togglePlayback,
        },
        { label: 'Stop Speaking', enabled: state.clip, click: stopSpeaking },
        { type: 'separator' },
        {
          label: 'Show Text',
          type: 'checkbox',
          checked: state.textShown,
          enabled: state.clip,
          click: () => command('show-text'),
        },
        { type: 'separator' },
        { label: 'Speak Clipboard', click: speakClipboard },
      ],
    },
    {
      role: 'window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
    {
      role: 'help',
      submenu: [
        // In the browser: the README in the app's folder would open as raw Markdown.
        { label: `${appName} Help`, click: () => openUrl(`${PROJECT_URL}#using-freekoko`) },
        {
          label: 'Shortcuts for Other Apps',
          click: () => navigate({ tab: 'settings', section: 'shortcuts' }),
        },
        { type: 'separator' },
        { label: 'Report a Problem', click: () => openUrl(`${PROJECT_URL}/issues`) },
      ],
    },
  ];
}
