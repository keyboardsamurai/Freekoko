import { Fragment, forwardRef, useEffect, useState } from 'react';
import appIcon from '../assets/app-icon.svg';
import { friendlyError } from '../lib/errors';
import { getAppVersion, isIpcError, openNotices, openUrl } from '../lib/ipc';

const REPO_URL = 'https://github.com/keyboardsamurai/freekoko';
const ISSUES_URL = `${REPO_URL}/issues`;
const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

/** The parts people would look for; NOTICE.md has all of them. */
const CREDITS: { what: string; by: [name: string, url: string][]; license: string }[] = [
  {
    what: 'Kokoro',
    by: [['hexgrad / Kokoro-82M', 'https://huggingface.co/hexgrad/Kokoro-82M']],
    license: 'Apache 2.0',
  },
  {
    what: 'Kokoro Swift core',
    by: [['keyboardsamurai / kokoro-voice', 'https://github.com/keyboardsamurai/kokoro-voice']],
    license: 'MIT',
  },
  {
    what: 'Kartoffel-TinyVoca-Nano',
    by: [['Sebastian Bodza', 'https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano']],
    license: 'CC BY 4.0',
  },
  {
    what: 'German pronunciation',
    by: [
      ['dizione', 'https://github.com/n4ze3m/dizione'],
      ['tiny-voca', 'https://github.com/n4ze3m/tiny-voca'],
    ],
    license: 'Apache 2.0',
  },
  {
    what: 'ONNX Runtime',
    by: [['Microsoft', 'https://github.com/microsoft/onnxruntime']],
    license: 'MIT',
  },
  { what: 'App', by: [['freekoko contributors', REPO_URL]], license: 'MIT' },
];

interface AboutProps {
  id?: string;
}

/**
 * The About pane of SettingsView, which focuses the heading when "About freekoko"
 * in the menus leads here (`on:navigate`, section 'about').
 */
export const About = forwardRef<HTMLHeadingElement, AboutProps>(function About(
  { id = 'about' }: AboutProps,
  ref
) {
  const [version, setVersion] = useState<string>('');
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    getAppVersion()
      .then((v) => {
        if (alive) setVersion(v);
      })
      .catch(() => {
        /* best-effort */
      });
    return () => {
      alive = false;
    };
  }, []);

  const link = (text: string, url: string) => (
    <a
      href={url}
      onClick={(evt) => {
        evt.preventDefault();
        openUrl(url).then(
          (res) => setError(isIpcError(res) ? friendlyError(res.error) : undefined),
          () => setError(friendlyError('open_url_failed'))
        );
      }}
    >
      {text}
    </a>
  );

  return (
    <section id={id} className="settings-section">
      <h3 ref={ref} tabIndex={-1} className="settings-heading">
        About
      </h3>
      <div className="settings-card about-card">
        <div className="about-title">
          <img src={appIcon} alt="" width={48} height={48} />
          freekoko{version ? ` · v${version}` : ''}
        </div>
        <p>
          Local text-to-speech for macOS, with Kokoro for English and Kartoffel-TinyVoca-Nano for
          German.
        </p>
        <p className="about-privacy">
          Fully offline. No telemetry, no analytics, no network calls after install.
        </p>
        <dl className="about-credits">
          {CREDITS.map(({ what, by, license }) => (
            <Fragment key={what}>
              <dt>{what}</dt>
              <dd>
                {by.map(([name, url], i) => (
                  <Fragment key={url}>
                    {i > 0 && ', '}
                    {link(name, url)}
                  </Fragment>
                ))}{' '}
                · {license}
              </dd>
            </Fragment>
          ))}
        </dl>
        <div className="about-links">
          {link('GitHub', REPO_URL)}
          {link('Report a Problem', ISSUES_URL)}
          {link('freekoko’s License', LICENSE_URL)}
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const res = await openNotices();
              setError(
                isIpcError(res)
                  ? 'Couldn’t open the licenses. Install freekoko again if this keeps happening.'
                  : undefined
              );
            }}
          >
            Licenses of Included Software
          </button>
        </div>
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
});
