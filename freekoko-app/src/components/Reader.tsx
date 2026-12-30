import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type { Segment } from '@shared/types';
import { selectCanSeek, usePlayerStore, type ClipInfo } from '../store/usePlayerStore';

/** How long the text stays where the user scrolled it. */
const FOLLOW_PAUSE_MS = 5000;

const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];

/** One span per sentence. Memoised: a new current sentence must not redraw it. */
const Sentences = memo(function Sentences({
  text,
  segments,
}: {
  text: string;
  segments: Segment[];
}) {
  const parts: ReactNode[] = [];
  let end = 0;
  segments.forEach((segment, i) => {
    parts.push(
      text.slice(end, segment.start),
      <span key={i} data-i={i}>
        {text.slice(segment.start, segment.end)}
      </span>
    );
    end = segment.end;
  });
  parts.push(text.slice(end));
  return parts;
});

function seekTo(index: number) {
  const { segments, controls } = usePlayerStore.getState();
  const segment = segments[index];
  // Media time has whole microseconds, cut off: without rounding up, the
  // sentence before would be marked again for a moment.
  if (segment) controls?.seek(Math.ceil(segment.t0 * 1e6) / 1e6);
}

/** The player's text, with the sentence being spoken marked. */
export function Reader({
  clip,
  active,
}: {
  clip: ClipInfo;
  /** The view is showing; hidden views stay mounted. */
  active: boolean;
}) {
  const segments = usePlayerStore((s) => s.segments);
  const canSeek = usePlayerStore(selectCanSeek);
  const untimed = usePlayerStore((s) => !s.generating && s.segments.length === 0);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const spansRef = useRef<ArrayLike<Element>>([]);
  const currentRef = useRef<Element | null>(null);
  const pausedUntilRef = useRef(0);

  const follow = useCallback((behavior: ScrollBehavior) => {
    if (Date.now() < pausedUntilRef.current) return;
    currentRef.current?.scrollIntoView({ block: 'nearest', behavior });
  }, []);

  /** Moves the mark to the store's current sentence. */
  const mark = useCallback(
    (behavior: ScrollBehavior) => {
      const next = spansRef.current[usePlayerStore.getState().segmentIndex] ?? null;
      if (next === currentRef.current) return;
      currentRef.current?.removeAttribute('data-active');
      next?.setAttribute('data-active', '');
      currentRef.current = next;
      follow(behavior);
    },
    [follow]
  );

  // Another clip starts at its top.
  useLayoutEffect(() => {
    pausedUntilRef.current = 0;
    scrollerRef.current!.scrollTop = 0;
  }, [clip]);

  useLayoutEffect(() => {
    spansRef.current = scrollerRef.current!.querySelectorAll('[data-i]');
    mark('instant');
  }, [clip.text, segments, mark]);

  useEffect(
    () =>
      usePlayerStore.subscribe((s, prev) => {
        if (s.segmentIndex === prev.segmentIndex) return;
        const smooth = window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
        mark(smooth ? 'smooth' : 'instant');
      }),
    [mark]
  );

  // Nothing scrolls in a hidden view; catch up when it shows again.
  useLayoutEffect(() => {
    if (!active) return;
    pausedUntilRef.current = 0;
    follow('instant');
  }, [active, follow]);

  const pauseFollowing = () => {
    pausedUntilRef.current = Date.now() + FOLLOW_PAUSE_MS;
  };

  function handleClick(e: MouseEvent) {
    const span = (e.target as Element).closest<HTMLElement>('[data-i]');
    // The end of a drag over the text is a click too.
    if (!span || !canSeek || window.getSelection()?.isCollapsed === false) return;
    pausedUntilRef.current = 0;
    seekTo(Number(span.dataset.i));
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (!SCROLL_KEYS.includes(e.key) || e.shiftKey || e.altKey || e.ctrlKey) return;
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step || e.metaKey || !canSeek || segments.length === 0) {
      pauseFollowing();
      return;
    }
    e.preventDefault();
    pausedUntilRef.current = 0;
    seekTo(usePlayerStore.getState().segmentIndex + step);
  }

  return (
    <>
      <div
        ref={scrollerRef}
        className="reader"
        role="region"
        aria-label="Spoken text"
        tabIndex={0}
        data-seekable={canSeek || undefined}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onWheel={pauseFollowing}
        onTouchMove={pauseFollowing}
      >
        <Sentences text={clip.text} segments={segments} />
      </div>
      {untimed && (
        <p className="reader-note text-meta">Read-along isn’t available for this recording.</p>
      )}
    </>
  );
}
