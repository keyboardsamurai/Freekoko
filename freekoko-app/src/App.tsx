import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './components/Icon';
import { PlayerBar } from './components/PlayerBar';
import { ServerBlock } from './components/ServerBlock';
import { ShellStatus } from './components/ShellStatus';
import { useAppMenu } from './hooks/useAppMenu';
import { useAudiobookSync } from './hooks/useAudiobookSync';
import { useSidecarEvents } from './hooks/useSidecar';
import { useSpeakRequests } from './hooks/useSpeakRequests';
import { useVoiceSync } from './hooks/useVoices';
import { GenerateView } from './views/GenerateView';
import { StudioView } from './views/StudioView';
import { AudiobookView } from './views/AudiobookView';
import { HistoryView } from './views/HistoryView';
import { LogsView } from './views/LogsView';
import { SettingsView } from './views/SettingsView';
import { onNavigate, onTtsDone } from './lib/ipc';
import { useAppStore, type Tab } from './store/useAppStore';
import { useHistoryStore } from './store/useHistoryStore';

const VIEWS: { id: Tab; label: string; icon: IconName; View: () => React.ReactNode }[] = [
  { id: 'generate', label: 'Generate', icon: 'waveform', View: GenerateView },
  { id: 'studio', label: 'Studio', icon: 'studio', View: StudioView },
  { id: 'audiobook', label: 'Audiobook', icon: 'book', View: AudiobookView },
  { id: 'history', label: 'History', icon: 'clock', View: HistoryView },
  { id: 'logs', label: 'Logs', icon: 'list', View: LogsView },
  { id: 'settings', label: 'Settings', icon: 'sliders', View: SettingsView },
];

export function App() {
  const currentTab = useAppStore((s) => s.currentTab);
  const setTab = useAppStore((s) => s.setTab);
  const generateFailed = useAppStore((s) => s.generateFailed);
  const speakError = useAppStore((s) => s.speakError);
  const addHistoryItem = useHistoryStore((s) => s.add);
  const navRef = useRef<HTMLElement>(null);

  useSidecarEvents();
  useVoiceSync();
  useAudiobookSync();
  useSpeakRequests();
  useAppMenu();

  // Views mount on first visit and then stay mounted, hidden, so drafts,
  // streams and playback survive a switch.
  const [visited, setVisited] = useState<Tab[]>([currentTab]);
  if (!visited.includes(currentTab)) setVisited([...visited, currentTab]);

  // Tray and app-menu items broadcast `on:navigate`.
  useEffect(() => {
    const off = onNavigate((payload) => {
      if (payload?.tab) setTab(payload.tab, payload.section);
    });
    return () => off();
  }, [setTab]);

  // A switch from inside a view (or by shortcut) hides the focused element;
  // hand focus to the sidebar instead of dropping it on <body>.
  useLayoutEffect(() => {
    if (document.activeElement?.closest('[hidden]')) {
      navRef.current?.querySelector<HTMLElement>('[aria-current]')?.focus();
    }
  }, [currentTab]);

  // App-level tts:done listener. Lives above the views so a streaming
  // generation that completes while the user is elsewhere still populates
  // the history store. PlayerBar has its own `onTtsDone` subscription for
  // UI state, but the authoritative store write happens here and must not
  // depend on which view is mounted. `add()` dedupes by id.
  useEffect(() => {
    const off = onTtsDone((evt) => {
      addHistoryItem(evt.item);
    });
    return () => off();
  }, [addHistoryItem]);

  return (
    <div className="app-shell">
      <div className="sidebar">
        <nav ref={navRef} className="sidebar-nav" aria-label="Main">
          {VIEWS.map(({ id, label, icon }) => (
            <button
              key={id}
              type="button"
              className="sidebar-item"
              aria-current={currentTab === id ? 'page' : undefined}
              aria-describedby={id === 'generate' && generateFailed ? 'generate-failed' : undefined}
              onClick={() => setTab(id)}
            >
              <Icon name={icon} />
              {label}
              {id === 'generate' && generateFailed && (
                <span className="sidebar-alert" title="Generation failed">
                  <Icon name="warning" />
                </span>
              )}
            </button>
          ))}
        </nav>
        <span id="generate-failed" hidden>
          Generation failed
        </span>
        <ServerBlock />
      </div>
      <div className="content-pane">
        <main className="app-main">
          {VIEWS.filter(({ id }) => visited.includes(id)).map(({ id, View }) => (
            <div key={id} className="view-slot" hidden={id !== currentTab}>
              <View />
            </div>
          ))}
        </main>
        {speakError && (
          <div className="notice notice-danger" role="alert">
            <Icon name="warning" />
            <span className="notice-text">{speakError}</span>
            <button
              type="button"
              className="btn"
              onClick={() => useAppStore.setState({ speakError: null })}
            >
              Dismiss
            </button>
          </div>
        )}
        <ShellStatus />
      </div>
      <PlayerBar />
    </div>
  );
}
