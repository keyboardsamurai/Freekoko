import { useState } from 'react';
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

export function IntegrationsSection({ settings }: SectionProps) {
  const serverState = useAppStore((s) => s.status.state);
  const [info, refresh] = useMainValue(getIntegrationsInfo, `${serverState} ${settings.port}`);
  const baseUrl = info?.apiBaseUrl ?? `http://127.0.0.1:${settings.port}`;
  const curl = curlFor(baseUrl);

  const urls: [label: string, url: string][] = [
    ['Speak text', speakUrl()],
    ['With a voice', speakUrl(settings.defaultVoice)],
    ['Pause or resume', 'freekoko://toggle'],
    ['Stop', 'freekoko://stop'],
  ];

  return (
    <Section id="integrations" title="Integrations">
      <div className="settings-card">
        <Row label="API base URL">
          <code className="settings-url">{baseUrl}</code>
          <CopyButton text={baseUrl} what="API base URL" />
        </Row>
        <Row label="Example request" below={<pre className="settings-code">{curl}</pre>}>
          <CopyButton text={curl} what="example request" />
        </Row>
      </div>
      <p className="settings-hint settings-note">
        Any OpenAI-compatible client works with the base URL <code>{baseUrl}/v1</code> while the
        server is running.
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
        <CliRow cli={info?.cli} onInstalled={refresh} />
      </div>
      <p className="settings-hint settings-note">
        Pronunciations set in the app don’t apply to the API or the command line tool.
      </p>
    </Section>
  );
}

interface CliRowProps {
  cli?: { installed: boolean; path?: string };
  onInstalled: () => Promise<void>;
}

function CliRow({ cli, onInstalled }: CliRowProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<CliInstallResult | null>(null);

  async function install() {
    setBusy(true);
    const res = await installCli();
    if (isIpcError(res)) {
      setError(friendlyError(res.error));
    } else {
      setError(undefined);
      setResult(res);
      await onInstalled();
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
          <span className="settings-readonly">Installed</span>
          {path && <code className="settings-url">{path}</code>}
        </>
      ) : (
        <button type="button" className="btn" onClick={install} disabled={busy}>
          {busy ? 'Installing…' : 'Install'}
        </button>
      )}
    </Row>
  );
}
