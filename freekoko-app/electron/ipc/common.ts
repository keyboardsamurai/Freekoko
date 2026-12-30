import { BrowserWindow, type WebContents } from 'electron';

import type { IpcError, MenuState, TtsRequest } from '../types';
import { DEFAULT_MODEL, parseVoiceRef } from '../../shared/voiceRef';
import type { HistoryStore } from '../history/HistoryStore';
import type { LogCapture } from '../sidecar/LogCapture';
import { SidecarHttpError } from '../sidecar/SidecarClient';
import { isShown, type ShowWindow } from '../question';
import type { SidecarSupervisor } from '../sidecar/SidecarSupervisor';
import type { SpeakFeature } from '../speak/SpeakFeature';
import type { SettingsStore } from '../store/SettingsStore';

/** What `main.ts` hands to every `register…Handlers` function. */
export interface HandlerDeps {
  supervisor: SidecarSupervisor;
  settings: SettingsStore;
  logCapture: LogCapture;
  history: HistoryStore;
  showMainWindow: ShowWindow;
  setMenuState: (state: MenuState) => void;
  /** Creates the window, hidden, when there is none. */
  getMainWindow: () => BrowserWindow;
  speak: SpeakFeature;
  /** The `freekoko` script inside the app. */
  cliSource: string;
}

/** For a question the page asks: its own window, brought up if it is hidden. */
export const windowOf =
  (sender: WebContents, showMainWindow: ShowWindow): ShowWindow =>
  async () => {
    const win = BrowserWindow.fromWebContents(sender);
    return win && !isShown(win) ? showMainWindow() : win;
  };

/** Broadcast a channel payload to every live renderer window. */
export function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    const wc = w.webContents;
    if (wc && !wc.isDestroyed()) {
      try {
        wc.send(channel, payload);
      } catch {
        /* ignore — renderer going away */
      }
    }
  }
}

/**
 * Everything but the text of a synthesis request. Without an explicit voice,
 * model and voice both come from the `defaultVoice` setting. Pronunciations
 * always come from the settings, and are left out when there are none. With a
 * `text`, only those that can occur in it are sent: `/tts` takes at most 1 MB.
 */
export function synthesisOptions(
  arg: Partial<TtsRequest> | undefined,
  settings: SettingsStore
): Pick<TtsRequest, 'model' | 'voice' | 'speed' | 'params' | 'pronunciations'> {
  const text = arg?.text;
  // The server matches case, but joins sentences with a space where the text may
  // have a line break, so an entry with a space is always sent.
  const pronunciations = settings
    .get('pronunciations')
    ?.filter(({ from }) => typeof text !== 'string' || from.includes(' ') || text.includes(from));
  return {
    ...(arg?.voice == null
      ? parseVoiceRef(settings.get('defaultVoice'))
      : { model: String(arg.model ?? DEFAULT_MODEL), voice: String(arg.voice) }),
    speed: Number(arg?.speed ?? settings.get('defaultSpeed')),
    params: arg?.params,
    ...(pronunciations?.length ? { pronunciations } : {}),
  };
}

export function wrapError(err: unknown, fallback: string): IpcError {
  if (err instanceof SidecarHttpError) {
    if (err.code === 'invalid_param') {
      // Any other `param` is one of the model's.
      const { param } = (err.details ?? {}) as { param?: unknown };
      if (param === 'pronunciations') return { error: 'pronunciations_too_long', message: err.message };
      if (param === 'text') return { error: 'pauses_too_long', message: err.message };
    }
    return { error: err.code, message: err.message };
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return { error: 'timeout', message: err.message };
    }
    // Node fetch raises a TypeError with cause.code === 'ECONNREFUSED'
    // when the sidecar isn't listening yet.
    const cause = (err as { cause?: { code?: string } }).cause;
    if (cause?.code === 'ECONNREFUSED') {
      return { error: 'sidecar_unreachable', message: err.message };
    }
    return { error: fallback, message: err.message };
  }
  return { error: fallback, message: String(err) };
}
