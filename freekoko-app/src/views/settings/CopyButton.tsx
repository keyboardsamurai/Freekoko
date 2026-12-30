import { useEffect, useState } from 'react';

const FEEDBACK_MS = 1500;

interface Props {
  /** A function is called on the click, for a text that costs something to make. */
  text: string | (() => string);
  /** Names it for screen readers, after "Copy". */
  what: string;
  label?: string;
}

export function CopyButton({ text, what, label = 'Copy' }: Props) {
  const [result, setResult] = useState<{ text: string } | null>(null);

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(typeof text === 'string' ? text : text());
      setResult({ text: 'Copied' });
    } catch {
      setResult({ text: 'Couldn’t Copy' });
    }
  }

  return (
    <>
      <button type="button" className="btn copy-button" aria-label={`Copy ${what}`} onClick={copy}>
        {result?.text ?? label}
      </button>
      <span className="sr-only" aria-live="polite">
        {result?.text}
      </span>
    </>
  );
}
