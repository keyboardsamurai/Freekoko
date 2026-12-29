import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { PORT_MAX, PORT_MIN, portError } from '@shared/ports';
import type { AppSettings, IpcError } from '@shared/types';

import { About } from '../components/About';
import { Checkbox } from '../components/Checkbox';
import { Icon } from '../components/Icon';
import { Toolbar } from '../components/Toolbar';
import { useSidecar } from '../hooks/useSidecar';
import { friendlyError } from '../lib/errors';
import { formatSpeed } from '../lib/format';
import { groupVoices, refOf } from '../lib/voiceCatalog';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useVoiceStore } from '../store/useVoiceStore';
import {
  chooseDirectory,
  getAllSettings,
  isIpcError,
  onSettingsChanged,
  openPath,
  setSettings,
} from '../lib/ipc';

const SPEED_MIN = 0.5;
const SPEED_MAX = 2.0;
const SPEED_STEP = 0.1;

/** The number typed into a field, if it is one the setting can have. */
function numberIn(draft: string, min: number, max: number): number | null {
  const n = Number(draft);
  return draft.trim() && n >= min && n <= max ? n : null;
}

const readPort = (draft: string) => (portError(Number(draft)) ? null : Number(draft));
const readSpeed = (draft: string) => numberIn(draft, SPEED_MIN, SPEED_MAX);

interface RowProps {
  label: string;
  /** Id of the control; a row without one shows a value. */
  htmlFor?: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}

function Row({ label, htmlFor, hint, error, children }: RowProps) {
  const Label = htmlFor ? 'label' : 'span';
  return (
    <div className="settings-row">
      <Label className="settings-label" htmlFor={htmlFor}>
        {label}
      </Label>
      <div className="settings-control">{children}</div>
      {hint && <p className="settings-hint">{hint}</p>}
      <RowError id={htmlFor && `${htmlFor}-error`} text={error} />
    </div>
  );
}

function RowError({ id, text }: { id?: string; text?: string }) {
  if (!text) return null;
  return (
    <p id={id} className="settings-error" role="alert">
      {text}
    </p>
  );
}

type SettingKey = keyof AppSettings;

export function SettingsView() {
  const { status, restartServer } = useSidecar();
  const pendingSection = useAppStore((s) => s.pendingSection);
  const clearPendingSection = useAppStore((s) => s.clearPendingSection);
  const { models, voices } = useCatalogStore((s) => s.catalog);
  const [settings, setSettingsState] = useState<AppSettings | null>(null);
  // What is typed, which may not be valid (yet).
  const [portDraft, setPortDraft] = useState('');
  const [speedDraft, setSpeedDraft] = useState('');
  const [errors, setErrors] = useState<Partial<Record<SettingKey, string>>>({});
  const [busy, setBusy] = useState({ outputDir: false, restart: false });

  const stored = useRef<AppSettings | null>(null);
  const speedRef = useRef<HTMLInputElement>(null);
  const aboutRef = useRef<HTMLHeadingElement>(null);

  const receive = useCallback((next: AppSettings) => {
    const prev = stored.current;
    stored.current = next;
    setSettingsState(next);
    const clearError = (key: SettingKey) => setErrors((e) => ({ ...e, [key]: undefined }));
    if (prev?.port !== next.port) {
      setPortDraft(String(next.port));
      clearError('port');
    }
    // Saved on every keystroke: don't rewrite the field under the user.
    if (prev?.defaultSpeed !== next.defaultSpeed && document.activeElement !== speedRef.current) {
      setSpeedDraft(formatSpeed(next.defaultSpeed));
      clearError('defaultSpeed');
    }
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

  // Deep link to About. Waits for `settings`, before which About isn't rendered.
  useEffect(() => {
    if (pendingSection !== 'about' || !aboutRef.current) return;
    clearPendingSection();
    aboutRef.current.focus({ preventScroll: true });
    aboutRef.current.scrollIntoView({ block: 'start' });
  }, [pendingSection, clearPendingSection, settings]);

  const showError = (key: SettingKey, text?: string) =>
    setErrors((prev) => ({ ...prev, [key]: text }));

  /** Saves one setting. The controls show the stored value, so a failure
   * reverts them; only the typed drafts have to be put back. */
  async function save<K extends SettingKey>(key: K, value: AppSettings[K]): Promise<boolean> {
    const next: AppSettings | IpcError = await setSettings({ [key]: value }).catch(() => ({
      error: 'ipc_failed',
    }));
    if (!isIpcError(next)) {
      receive(next);
      showError(key);
      return true;
    }
    showError(key, `Couldn't save. ${friendlyError(next.error)}`);
    if (key === 'port') setPortDraft(String(stored.current?.port));
    if (key === 'defaultSpeed') setSpeedDraft(formatSpeed(stored.current?.defaultSpeed ?? 1));
    return false;
  }

  function onPortBlur() {
    const port = readPort(portDraft);
    if (port === null) {
      showError('port', portError(Number(portDraft)) ?? undefined);
    } else if (port !== settings?.port) {
      void save('port', port);
    } else {
      showError('port');
    }
  }

  function onSpeedChange(draft: string) {
    setSpeedDraft(draft);
    const speed = readSpeed(draft);
    if (speed !== null) void save('defaultSpeed', speed);
  }

  function onSpeedBlur() {
    const speed = readSpeed(speedDraft);
    if (speed === null) showError('defaultSpeed', 'Enter a speed between 0.5 and 2.0.');
    else setSpeedDraft(formatSpeed(speed));
  }

  async function onVoiceChange(ref: string) {
    if (await save('defaultVoice', ref)) useVoiceStore.setState({ voiceDecided: true });
  }

  async function handleChooseDirectory() {
    setBusy((b) => ({ ...b, outputDir: true }));
    const res = await chooseDirectory(settings?.outputDir);
    if (isIpcError(res)) {
      showError('outputDir', `Couldn't choose a folder. ${friendlyError(res.error)}`);
    } else if (res.ok) {
      await save('outputDir', res.path);
    }
    setBusy((b) => ({ ...b, outputDir: false }));
  }

  async function handleOpenFolder() {
    if (!settings) return;
    const failed = isIpcError(await openPath(settings.outputDir));
    showError('outputDir', failed ? "Couldn't open the folder." : undefined);
  }

  async function handleRestartServer() {
    setBusy((b) => ({ ...b, restart: true }));
    try {
      await restartServer();
    } finally {
      setBusy((b) => ({ ...b, restart: false }));
    }
  }

  if (!settings) {
    return (
      <section className="view settings-view">
        <Toolbar title="Settings" />
        <div className="view-body">
          <p className="muted">Loading settings…</p>
        </div>
      </section>
    );
  }

  const port = readPort(portDraft);
  const portChangedVsRunning = port !== null && port !== status.port;

  const knownVoice = voices.some((v) => refOf(v) === settings.defaultVoice);
  const voiceGroups = models.flatMap((model) =>
    groupVoices(voices.filter((v) => v.model === model.id)).map((group) => ({
      ...group,
      label: `${group.languageName} · ${model.name}`,
    }))
  );

  return (
    <section className="view settings-view">
      <Toolbar title="Settings" />

      <div className="view-body">
        <section className="settings-section" aria-labelledby="sec-server">
          <h3 id="sec-server" className="settings-heading">
            Server
          </h3>
          <div className="settings-card">
            <Row label="HTTP port" htmlFor="port-input" hint="Default 5002" error={errors.port}>
              <input
                id="port-input"
                type="number"
                min={PORT_MIN}
                max={PORT_MAX}
                step={1}
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value)}
                onBlur={onPortBlur}
                aria-invalid={!!errors.port}
                aria-describedby={errors.port ? 'port-input-error' : undefined}
                className={errors.port ? 'invalid' : ''}
              />
            </Row>
            {portChangedVsRunning && (
              <div className="settings-warning">
                <Icon name="warning" />
                <span>Port change takes effect on next server restart.</span>
                <button
                  type="button"
                  className="btn"
                  onClick={handleRestartServer}
                  disabled={busy.restart}
                >
                  {busy.restart ? 'Restarting…' : 'Restart Server Now'}
                </button>
              </div>
            )}
            <Row label="Host" hint="freekoko only listens on this Mac.">
              <code className="settings-readonly">127.0.0.1</code>
            </Row>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="sec-generation">
          <h3 id="sec-generation" className="settings-heading">
            Generation defaults
          </h3>
          <div className="settings-card">
            <Row label="Default voice" htmlFor="voice-select" error={errors.defaultVoice}>
              <select
                id="voice-select"
                value={settings.defaultVoice}
                disabled={!voices.length}
                onChange={(e) => void onVoiceChange(e.target.value)}
              >
                {!knownVoice && (
                  // Also what the closed control shows without a catalogue.
                  <option value={settings.defaultVoice} disabled={!voices.length}>
                    {voices.length
                      ? `${settings.defaultVoice} (unknown)`
                      : 'Start the server to load voices'}
                  </option>
                )}
                {voiceGroups.map(({ label, voices: list }) => (
                  <optgroup key={label} label={label}>
                    {list.map((v) => {
                      const meta = [v.gender, v.quality].filter(Boolean).join(', ');
                      return (
                        <option key={v.id} value={refOf(v)}>
                          {meta ? `${v.name} (${meta})` : v.name}
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </select>
            </Row>
            <Row label="Default speed" htmlFor="speed-input" error={errors.defaultSpeed}>
              <input
                ref={speedRef}
                id="speed-input"
                type="number"
                min={SPEED_MIN}
                max={SPEED_MAX}
                step={SPEED_STEP}
                value={speedDraft}
                onChange={(e) => onSpeedChange(e.target.value)}
                onBlur={onSpeedBlur}
                aria-invalid={!!errors.defaultSpeed}
                aria-describedby={errors.defaultSpeed ? 'speed-input-error' : undefined}
                className={errors.defaultSpeed ? 'invalid' : ''}
              />
              <span aria-hidden="true">×</span>
            </Row>
          </div>
          <p className="settings-hint settings-note">
            These follow the last voice and speed you used.
          </p>
        </section>

        <section className="settings-section" aria-labelledby="sec-storage">
          <h3 id="sec-storage" className="settings-heading">
            Storage
          </h3>
          <div className="settings-card">
            <Row label="Output directory" htmlFor="outputdir-input" error={errors.outputDir}>
              <input
                id="outputdir-input"
                type="text"
                value={settings.outputDir}
                title={settings.outputDir}
                readOnly
                onFocus={(e) => e.target.select()}
              />
              <button
                type="button"
                className="btn"
                onClick={handleChooseDirectory}
                disabled={busy.outputDir}
              >
                {busy.outputDir ? 'Choosing…' : 'Change…'}
              </button>
              <button type="button" className="btn" onClick={handleOpenFolder}>
                Open Folder
              </button>
            </Row>
          </div>
          <p className="settings-hint settings-note">
            “Save Audio…” and “Save As…” start in this folder. Open Folder shows it in Finder.
          </p>
        </section>

        <section className="settings-section" aria-labelledby="sec-system">
          <h3 id="sec-system" className="settings-heading">
            System
          </h3>
          <div className="settings-card">
            <div className="settings-row">
              <Checkbox
                label="Launch freekoko at login"
                checked={settings.launchOnLogin}
                onChange={(e) => void save('launchOnLogin', e.target.checked)}
              />
              <RowError text={errors.launchOnLogin} />
            </div>
            <div className="settings-row">
              <Checkbox
                label="Automatically start the server when freekoko launches"
                checked={settings.autoStartServer}
                onChange={(e) => void save('autoStartServer', e.target.checked)}
              />
              <RowError text={errors.autoStartServer} />
            </div>
          </div>
        </section>

        {/* About — rendered inline so anchor-scroll works */}
        <About ref={aboutRef} />
      </div>
    </section>
  );
}
