import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { DEFAULT_MODEL, parseVoiceRef } from '@shared/voiceRef';
import type { CliInstallResult } from '@shared/types';

import { friendlyError } from '../../lib/errors';
import { getIntegrationsInfo, installCli, isIpcError } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import { CopyButton } from './CopyButton';
import { Row, Section, useMainValue, type SectionProps } from './shared';

const curlFor = (baseUrl: string) => `curl ${baseUrl}/v1/audio/speech \\
  -H 'Content-Type: application/json' \\
  -d '{"model": "kokoro", "input": "Hello from freekoko.", "voice": "af_heart", "response_format": "wav"}' \\
  --output speech.wav`;

function speakUrl(voiceRef?: string): string {
  const url = 'freekoko://speak?text=Hello%20world';
  if (!voiceRef) return url;
  const { model, voice } = parseVoiceRef(voiceRef);
  // A bare "+" would arrive as a space.
  const id = encodeURIComponent(voice);
  return `${url}&voice=${model === DEFAULT_MODEL ? id : `${model}:${id}`}`;
}

interface Props extends SectionProps {
  /** The installation done since launch: only that knows whether the terminal
   * finds the command. Held outside, since the pane unmounts. */
  cliResult: CliInstallResult | null;
  onCliInstalled: (result: CliInstallResult) => void;
}

export function IntegrationsSection({ settings, cliResult, onCliInstalled }: Props) {
  const serverState = useAppStore((s) => s.status.state);
  const [info, refresh] = useMainValue(getIntegrationsInfo, `${serverState} ${settings.port}`);
  const baseUrl = info?.apiBaseUrl ?? `http://127.0.0.1:${settings.port}`;
  const curl = curlFor(baseUrl);

  const urls: [label: string, url: string][] = [
    ['Speak text', speakUrl()],
    ['With a voice', speakUrl(settings.defaultVoice)],
    ['Pause or resume', 'freekoko://toggle'],
    ['Stop speaking', 'freekoko://stop'],
  ];

  return (
    <Section id="integrations" title="Other apps and scripts">
      <div className="settings-card">
        <Row label="API address">
          <code className="settings-url">{baseUrl}</code>
          <CopyButton text={baseUrl} what="API address" />
        </Row>
        <Row label="Example request" below={<pre className="settings-code">{curl}</pre>}>
          <CopyButton text={curl} what="example request" />
        </Row>
      </div>
      <p className="settings-hint settings-note">
        Apps that work with OpenAI’s speech API can use <code>{baseUrl}/v1</code> as the base URL
        while the speech server is running.
      </p>

      <div className="settings-card">
        {urls.map(([label, url]) => (
          <Row key={label} label={label}>
            <code className="settings-url">{url}</code>
            <CopyButton text={url} what={`link: ${label}`} />
          </Row>
        ))}
      </div>
      <p className="settings-hint settings-note">
        Links work from Shortcuts, scripts and other apps. In a voice blend, write <code>+</code> as{' '}
        <code>%2B</code>.
      </p>

      <div className="settings-card">
        <CliRow
          cli={info?.cli}
          result={cliResult}
          onInstalled={async (result) => {
            onCliInstalled(result);
            await refresh();
          }}
        />
      </div>
      <p className="settings-hint settings-note">
        Pronunciations set in the app don’t apply to the API or the command line tool.
      </p>
    </Section>
  );
}

interface CliRowProps {
  cli?: { installed: boolean; path?: string };
  result: CliInstallResult | null;
  onInstalled: (result: CliInstallResult) => Promise<void>;
}

function CliRow({ cli, result, onInstalled }: CliRowProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const installedRef = useRef<HTMLSpanElement>(null);

  async function install() {
    if (busy) return;
    setBusy(true);
    const res = await installCli();
    if (isIpcError(res)) {
      setError(friendlyError(res.error));
    } else {
      setError(undefined);
      const focused = document.activeElement === buttonRef.current;
      // The button makes way for a text.
      const refreshed = flushSync(() => onInstalled(res));
      if (focused) installedRef.current?.focus();
      await refreshed;
    }
    setBusy(false);
  }

  const path = result?.path ?? cli?.path;
  const installed = !!result || !!cli?.installed;
  const profileLine =
    result && !result.onPath
      ? `export PATH="${result.path.slice(0, result.path.lastIndexOf('/'))}:$PATH"`
      : null;

  return (
    <Row
      label="Command line tool"
      hint={installed ? undefined : 'Adds the freekoko command to your terminal.'}
      error={error}
      below={
        profileLine && (
          <div className="settings-below" role="status">
            <p className="settings-hint">
              Add this line to your shell profile (~/.zshrc), then open a new terminal window:
            </p>
            <div className="settings-code-line">
              <code className="settings-code">{profileLine}</code>
              <CopyButton text={profileLine} what="shell profile line" />
            </div>
          </div>
        )
      }
    >
      {installed ? (
        <>
          <span ref={installedRef} tabIndex={-1} className="settings-readonly">
            Installed
          </span>
          {path && <code className="settings-url">{path}</code>}
        </>
      ) : (
        <button
          ref={buttonRef}
          type="button"
          className="btn"
          onClick={install}
          aria-disabled={busy || undefined}
        >
          {busy ? 'Installing…' : 'Install'}
        </button>
      )}
    </Row>
  );
}
