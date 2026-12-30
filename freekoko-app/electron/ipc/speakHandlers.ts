import os from 'node:os';
import { ipcMain, systemPreferences } from 'electron';

import {
  IPC,
  type CliInstallResult,
  type IntegrationsInfo,
  type IpcError,
  type OkResult,
  type ShortcutStatus,
  type SpeakRequest,
} from '../types';
import { cliStatus, installCli } from '../speak/cliInstall';
import type { HandlerDeps } from './common';

export function registerSpeakHandlers({
  speak,
  cliSource,
  supervisor,
  settings,
}: HandlerDeps): void {
  const cli = { source: cliSource, home: os.homedir() };

  ipcMain.handle(IPC.SPEAK_TAKE, (): SpeakRequest | null => speak.service.take());

  ipcMain.handle(IPC.SHORTCUTS_STATUS, (): ShortcutStatus => speak.shortcuts.status());

  ipcMain.handle(IPC.SHORTCUTS_SET_RECORDING, (_evt, recording: unknown): OkResult => {
    speak.shortcuts.setRecording(recording === true);
    return { ok: true };
  });

  ipcMain.handle(IPC.INTEGRATIONS_INFO, (): IntegrationsInfo => {
    const { state, port } = supervisor.status();
    // A changed port applies from the next start.
    const current = state === 'running' ? port : settings.get('port');
    return {
      apiBaseUrl: `http://127.0.0.1:${current}`,
      cli: cliStatus(cli),
      accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    };
  });

  ipcMain.handle(IPC.CLI_INSTALL, (): CliInstallResult | IpcError => installCli(cli));

  ipcMain.handle(
    IPC.PERMISSIONS_ACCESSIBILITY,
    (_evt, arg?: { prompt?: boolean }): { trusted: boolean } => ({
      trusted: systemPreferences.isTrustedAccessibilityClient(arg?.prompt === true),
    })
  );
}
