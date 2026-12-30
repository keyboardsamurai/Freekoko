import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { PORT_MAX, PORT_MIN, portError } from '@shared/ports';
import type { AppSettings, CliInstallResult, IpcError } from '@shared/types';

import { About } from '../components/About';
import { Checkbox } from '../components/Checkbox';
import { Icon } from '../components/Icon';
import { Segmented } from '../components/Segmented';
import { SpeedSlider } from '../components/SpeedSlider';
import { Toolbar } from '../components/Toolbar';
import { VoicePicker } from '../components/VoicePicker';
import { useSharedSpeed } from '../hooks/useDefaultsChanged';
import { useSidecar } from '../hooks/useSidecar';
import { useDefaultVoice } from '../hooks/useVoices';
import { friendlyError } from '../lib/errors';
import { serverMessage } from '../lib/serverStatus';
import type { VoiceRef } from '../lib/types';
import { useAppStore } from '../store/useAppStore';
import {
  chooseDirectory,
  getAllSettings,
  isIpcError,
  onSettingsChanged,
  openPath,
  setSettings,
} from '../lib/ipc';
import { IntegrationsSection } from './settings/IntegrationsSection';
import { PronunciationSection } from './settings/PronunciationSection';
import { Row, RowError, Section, type SectionProps, type SettingKey } from './settings/shared';
import { ShortcutsSection } from './settings/ShortcutsSection';

const PANES = [
  { id: 'general', label: 'General' },
  { id: 'pronunciation', label: 'Pronunciation' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'advanced', label: 'Advanced' },
  { id: 'about', label: 'About' },
] as const;
type Pane = (typeof PANES)[number]['id'];

/** The sections that deep links (`setTab('settings', section)`) can name. */
const PANE_OF_SECTION: Record<string, Pane> = {
  voice: 'general',
  saving: 'general',
  startup: 'general',
  pronunciation: 'pronunciation',
  shortcuts: 'shortcuts',
  server: 'advanced',
  integrations: 'advanced',
  about: 'about',
};

const saveError = (code: string) => `Couldn't save. ${friendlyError(code)}`;

export function SettingsView() {
  const pendingSection = useAppStore((s) => s.pendingSection);
  // Every view is mounted, so the section may be meant for another one.
  const active = useAppStore((s) => s.currentTab === 'settings');
  const clearPendingSection = useAppStore((s) => s.clearPendingSection);
  const [pane, setPane] = useState<Pane>('general');
  const [settings, setSettingsState] = useState<AppSettings | null>(null);
  const [speed, setSpeed] = useState(1);
  const [errors, setErrors] = useState<Partial<Record<SettingKey, string>>>({});
  const [cliResult, setCliResult] = useState<CliInstallResult | null>(null);
  const stored = useRef<AppSettings | null>(null);

  const receive = useCallback((next: AppSettings) => {
    if (!stored.current) setSpeed(next.defaultSpeed);
    stored.current = next;
    setSettingsState(next);
  }, []);

  // Initial hydrate + subscribe to external changes.
  useEffect(() => {
    let alive = true;
    getAllSettings()
      .then((s) => {
        if (alive) receive(s);
      })
      .catch(() => {
        /* best-effort */
      });
    const off = onSettingsChanged(receive);
    return () => {
      alive = false;
      off();
    };
  }, [receive]);

  // Deep link. Waits for `settings`, before which there are no sections, and
  // for the section's pane.
  useEffect(() => {
    if (!active || !pendingSection || !settings) return;
    const target = PANE_OF_SECTION[pendingSection];
    if (target && target !== pane) {
      setPane(target);
      return;
    }
    clearPendingSection();
    // About's id is on its section, the others' on the heading.
    const section = document.getElementById(`sec-${pendingSection}`)?.closest('section');
    const heading = section?.querySelector<HTMLElement>('h3');
    heading?.scrollIntoView({ block: 'start' });
    const port = section?.querySelector<HTMLInputElement>('#port-input');
    port?.select();
    (port ?? heading)?.focus({ preventScroll: true });
  }, [active, pendingSection, clearPendingSection, settings, pane]);

  const showError = useCallback(
    (key: SettingKey, text?: string) => setErrors((prev) => ({ ...prev, [key]: text })),
    []
  );

  /** Saves one setting. The controls show the stored value, so a failure
   * reverts them. */
  async function save<K extends SettingKey>(key: K, value: AppSettings[K]): Promise<boolean> {
    const next: AppSettings | IpcError = await setSettings({ [key]: value }).catch(() => ({
      error: 'ipc_failed',
    }));
    if (isIpcError(next)) {
      showError(key, saveError(next.error));
      return false;
    }
    receive(next);
    showError(key);
    return true;
  }

  // Here, not in the pane: leaving the pane must not drop a waiting change.
  const changeSpeed = useSharedSpeed(
    setSpeed,
    useCallback(
      (saved) => {
        if (!isIpcError(saved)) return showError('defaultSpeed');
        setSpeed(stored.current?.defaultSpeed ?? 1);
        showError('defaultSpeed', saveError(saved.error));
      },
      [showError]
    )
  );

  const toolbar = (
    <Toolbar title="Settings">
      <Segmented
        label="Settings"
        testIdPrefix="settings-pane-"
        options={PANES}
        value={pane}
        onChange={setPane}
      />
    </Toolbar>
  );

  if (!settings) {
    return (
      <section className="view settings-view">
        {toolbar}
        <div className="view-body">
          <p className="muted">Loading settings…</p>
        </div>
      </section>
    );
  }

  const sectionProps: SectionProps = { settings, errors, save };

  return (
    <section className="view settings-view">
      {toolbar}
      {/* A new element for each pane, so that it starts at its top. */}
      <div key={pane} className="view-body">
        {pane === 'general' && (
          <>
            <VoiceSection
              speed={speed}
              onSpeedChange={changeSpeed}
              errors={errors}
              showError={showError}
            />
            <SavingSection {...sectionProps} showError={showError} />
            <Section id="startup" title="Startup">
              <div className="settings-card">
                <div className="settings-row">
                  <Checkbox
                    label="Launch freekoko at login"
                    checked={settings.launchOnLogin}
                    onChange={(e) => void save('launchOnLogin', e.target.checked)}
                  />
                  <RowError text={errors.launchOnLogin} />
                </div>
              </div>
            </Section>
          </>
        )}
        {pane === 'pronunciation' && <PronunciationSection {...sectionProps} />}
        {pane === 'shortcuts' && <ShortcutsSection {...sectionProps} />}
        {pane === 'advanced' && (
          <>
            <ServerSection {...sectionProps} showError={showError} />
            <IntegrationsSection
              {...sectionProps}
              cliResult={cliResult}
              onCliInstalled={setCliResult}
            />
          </>
        )}
        {pane === 'about' && <About id="sec-about" />}
      </div>
    </section>
  );
}

type ShowError = (key: SettingKey, text?: string) => void;

interface VoiceSectionProps extends Pick<SectionProps, 'errors'> {
  speed: number;
  onSpeedChange: (speed: number) => void;
  showError: ShowError;
}

function VoiceSection({ speed, onSpeedChange, errors, showError }: VoiceSectionProps) {
  const { ref, missing, select } = useDefaultVoice();

  async function pick(voice: VoiceRef) {
    const saved = await select(voice);
    showError('defaultVoice', isIpcError(saved) ? saveError(saved.error) : undefined);
  }

  return (
    <Section id="voice" title="Voice and speed">
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-fields">
            <VoicePicker value={ref} missing={missing} onChange={(voice) => void pick(voice)} />
            <SpeedSlider value={speed} onChange={onSpeedChange} />
          </div>
          <RowError text={errors.defaultVoice} />
          <RowError text={errors.defaultSpeed} />
        </div>
      </div>
      <p className="settings-hint settings-note">
        Also used by the shortcuts. Changes when you pick another in Generate.
      </p>
    </Section>
  );
}

function SavingSection({
  settings,
  errors,
  save,
  showError,
}: SectionProps & { showError: ShowError }) {
  const [choosing, setChoosing] = useState(false);
  const { outputDir } = settings;

  async function choose() {
    if (choosing) return;
    setChoosing(true);
    const res = await chooseDirectory(outputDir);
    if (isIpcError(res)) {
      showError('outputDir', `Couldn't choose a folder. ${friendlyError(res.error)}`);
    } else if (res.ok) {
      await save('outputDir', res.path);
    }
    setChoosing(false);
  }

  async function reveal() {
    const failed = isIpcError(await openPath(outputDir));
    showError(
      'outputDir',
      failed ? "Couldn't open this folder. It may have been moved. Choose another." : undefined
    );
  }

  return (
    <Section id="saving" title="Saving">
      <div className="settings-card">
        <Row label="Save audio in" error={errors.outputDir}>
          <span className="settings-readonly settings-folder" title={outputDir}>
            {outputDir.split('/').filter(Boolean).pop() ?? outputDir}
          </span>
          {/* aria-disabled, not disabled: the focus stays on it. */}
          <button type="button" className="btn" onClick={choose} aria-disabled={choosing}>
            Change…
          </button>
          <button type="button" className="btn" onClick={reveal}>
            Show in Finder
          </button>
        </Row>
      </div>
      <p className="settings-hint settings-note">
        “Save Audio…” starts in this folder. Audiobooks ask for their own folder.
      </p>
    </Section>
  );
}

function ServerSection({
  settings,
  errors,
  save,
  showError,
}: SectionProps & { showError: ShowError }) {
  const { status, startServer, restartServer } = useSidecar();
  const { state } = status;
  const busy = state === 'starting' || state === 'stopping';
  const restarts = state === 'running' || state === 'crashed' || busy;

  return (
    <Section id="server" title="Speech server">
      <div className="settings-card">
        <Row label={serverMessage(status)}>
          <button
            type="button"
            className="btn"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) void (restarts ? restartServer() : startServer());
            }}
          >
            {restarts ? 'Restart Server' : 'Start Server'}
          </button>
        </Row>
        <PortRow
          port={settings.port}
          error={errors.port}
          onSave={(port) => save('port', port)}
          onError={(text) => showError('port', text)}
        />
        {/* Another state takes the new port with the next start anyway. */}
        {state === 'running' && settings.port !== status.port && (
          <div className="settings-warning" role="status">
            <Icon name="warning" />
            <span>The server still uses port {status.port}. Restart it to use the new one.</span>
          </div>
        )}
        <div className="settings-row">
          <Checkbox
            label="Start the server when freekoko opens"
            checked={settings.autoStartServer}
            onChange={(e) => void save('autoStartServer', e.target.checked)}
          />
          <RowError text={errors.autoStartServer} />
        </div>
      </div>
      <p className="settings-hint settings-note">
        The speech server makes the audio. It only answers apps on this Mac.
      </p>
    </Section>
  );
}

interface PortRowProps {
  port: number;
  error?: string;
  onSave: (port: number) => Promise<boolean>;
  onError: (text?: string) => void;
}

/** Saves on Return and on leaving; leaving also puts back what can't be used. */
function PortRow({ port, error, onSave, onError }: PortRowProps) {
  const [draft, setDraft] = useState(String(port));
  // A port set elsewhere replaces what is typed.
  useEffect(() => setDraft(String(port)), [port]);

  async function commit(leaving: boolean) {
    if (draft === String(port)) return;
    const typed = Number(draft);
    const problem = portError(typed);
    if (!problem) {
      setDraft(String((await onSave(typed)) ? typed : port));
    } else if (leaving) {
      setDraft(String(port));
      onError(`Kept ${port}. ${problem}`);
    } else {
      onError(problem);
    }
  }

  return (
    <Row
      label="Port"
      htmlFor="port-input"
      hint="Normally 5002. Change it only if another app needs that port."
      error={error}
    >
      <input
        id="port-input"
        type="number"
        min={PORT_MIN}
        max={PORT_MAX}
        step={1}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          onError();
        }}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key === 'Enter') void commit(false);
        }}
        onBlur={() => void commit(true)}
        aria-invalid={!!error && draft !== String(port)}
        aria-describedby={error ? 'port-input-error' : undefined}
        className={error && draft !== String(port) ? 'invalid' : ''}
      />
    </Row>
  );
}
