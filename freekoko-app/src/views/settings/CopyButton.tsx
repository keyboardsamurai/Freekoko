import { useEffect, useState } from 'react';

const FEEDBACK_MS = 1500;

/** Copies `text`; `what` names it for screen readers. */
export function CopyButton({ text, what }: { text: string; what: string }) {
  const [result, setResult] = useState<{ text: string } | null>(null);

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult({ text: 'Copied' });
    } catch {
      setResult({ text: 'Failed' });
    }
  }

  return (
    <>
      <button type="button" className="btn copy-button" aria-label={`Copy ${what}`} onClick={copy}>
        {result?.text ?? 'Copy'}
      </button>
      <span className="sr-only" aria-live="polite">
        {result?.text}
      </span>
    </>
  );
}
