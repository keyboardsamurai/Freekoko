import { useEffect, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Icon, type IconName } from './components/Icon';
import { PlayerBar } from './components/PlayerBar';
import { ServerBlock } from './components/ServerBlock';
import { ShellNotices } from './components/ShellNotices';
import { ShellStatus } from './components/ShellStatus';
import { SidebarMark } from './components/SidebarMark';
import { useAppMenu } from './hooks/useAppMenu';
import { useAudiobookSync } from './hooks/useAudiobookSync';
import { useJobOutcomes } from './hooks/useJobs';
import { useSidecarEvents } from './hooks/useSidecar';
import { useSpeakRequests } from './hooks/useSpeakRequests';
import { useVoiceSync } from './hooks/useVoices';
import { GenerateView } from './views/GenerateView';
import { StudioView } from './views/StudioView';
import { AudiobookView } from './views/AudiobookView';
import { HistoryView } from './views/HistoryView';
import { LogsView } from './views/LogsView';
import { SettingsView } from './views/SettingsView';
import { focusLost, focusView, rememberFocus } from './lib/focus';
import { onNavigate, onTtsDone } from './lib/ipc';
import { useAppStore, type Tab } from './store/useAppStore';
import { useHistoryStore } from './store/useHistoryStore';
import { useStudioStore } from './store/useStudioStore';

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
  const addHistoryItem = useHistoryStore((s) => s.add);

  useSidecarEvents();
  useVoiceSync();
  useAudiobookSync();
  useSpeakRequests();
  useAppMenu();
  useJobOutcomes();

  // Views mount on first visit and then stay mounted, hidden, so drafts,
  // streams and playback survive a switch.
  const [visited, setVisited] = useState<Tab[]>([currentTab]);
  if (!visited.includes(currentTab)) setVisited([...visited, currentTab]);

  // The server runs again: what its absence caused no longer holds.
  const serverRunning = useAppStore((s) => s.status.state === 'running');
  useEffect(() => {
    if (!serverRunning) return;
    if (useAppStore.getState().speakErrorByServer) useAppStore.setState({ speakError: null });
    useStudioStore.setState({ runError: null });
  }, [serverRunning]);

  // A switch hides the focused element, unless that is in the shell; at launch
  // there is none.
  useLayoutEffect(() => {
    if (focusLost()) focusView();
  }, [currentTab]);

  // Tray and app-menu items broadcast `on:navigate`; ⌘1 to ⌘6 are such items.
  useEffect(() => {
    const off = onNavigate((payload) => {
      if (!payload?.tab) return;
      flushSync(() => setTab(payload.tab, payload.section));
      // The view takes the focus to a section itself. An open sheet keeps it.
      if (!payload.section && !document.querySelector('dialog[open]')) focusView();
    });
    return () => off();
  }, [setTab]);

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
        <nav className="sidebar-nav" aria-label="Main">
          {VIEWS.map(({ id, label, icon }) => (
            <button
              key={id}
              type="button"
              className="sidebar-item"
              aria-current={currentTab === id ? 'page' : undefined}
              aria-describedby={`mark-${id}`}
              onClick={() => setTab(id)}
            >
              <Icon name={icon} />
              {label}
              <SidebarMark tab={id} id={`mark-${id}`} />
            </button>
          ))}
        </nav>
        <ServerBlock />
      </div>
      <div className="content-pane">
        <ShellNotices />
        <main className="app-main">
          {VIEWS.filter(({ id }) => visited.includes(id)).map(({ id, View }) => (
            <div
              key={id}
              id={`view-${id}`}
              className="view-slot"
              hidden={id !== currentTab}
              onFocus={(e) => rememberFocus(id, e.target)}
            >
              <View />
            </div>
          ))}
        </main>
        <ShellStatus />
      </div>
      <PlayerBar />
    </div>
  );
}
