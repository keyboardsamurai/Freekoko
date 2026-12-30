import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type { Segment } from '@shared/types';
import { DEFAULT_MODEL, makeVoiceRef } from '@shared/voiceRef';
import { langOf } from '../lib/voiceCatalog';
import { useCatalogStore } from '../store/useCatalogStore';
import { selectCanSeek, usePlayerStore, type ClipInfo } from '../store/usePlayerStore';
import { useTextSizeStore } from '../store/useTextSizeStore';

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

  const catalog = useCatalogStore((s) => s.catalog);
  const textSize = useTextSizeStore((s) => s.size);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const spansRef = useRef<ArrayLike<Element>>([]);
  const currentRef = useRef<Element | null>(null);
  /** The user scrolled the current sentence out of sight: leave the text there. */
  const [away, setAway] = useState(false);
  const awayRef = useRef(false);
  /** Whether the next scroll events are the user's. */
  const byHandRef = useRef(false);
  const noteId = useId();

  const leave = useCallback((next: boolean) => {
    awayRef.current = next;
    setAway(next);
  }, []);

  const follow = useCallback((behavior: ScrollBehavior) => {
    if (awayRef.current) return;
    byHandRef.current = false;
    currentRef.current?.scrollIntoView({ block: 'nearest', behavior });
  }, []);

  /** Moves the mark to the store's current sentence. */
  const mark = useCallback(
    (behavior: ScrollBehavior) => {
      const next = spansRef.current[usePlayerStore.getState().segmentIndex] ?? null;
      if (next === currentRef.current) return;
      for (const [name, value] of [['data-active', ''], ['aria-current', 'true']]) {
        currentRef.current?.removeAttribute(name);
        next?.setAttribute(name, value);
      }
      currentRef.current = next;
      follow(behavior);
    },
    [follow]
  );

  // Another clip starts at its top.
  useLayoutEffect(() => {
    leave(false);
    byHandRef.current = false;
    scrollerRef.current!.scrollTop = 0;
  }, [clip, leave]);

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

  // Nothing scrolls in a hidden view; catch up when it shows again. Another
  // text size moves the sentence as well.
  useLayoutEffect(() => {
    if (active) follow('instant');
  }, [active, follow, textSize]);

  const scrollsByHand = () => {
    byHandRef.current = true;
  };

  function handleScroll() {
    if (!byHandRef.current) return;
    const scroller = scrollerRef.current!;
    const sentence = currentRef.current?.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    leave(
      sentence
        ? sentence.bottom <= view.top || sentence.top >= view.bottom
        : scroller.scrollTop > 0 // before the first sentence
    );
  }

  function backToSentence() {
    leave(false);
    if (currentRef.current) follow('instant');
    else scrollerRef.current!.scrollTop = 0;
    // The button goes away.
    scrollerRef.current!.focus();
  }

  let note = 'Click a sentence to jump to it, or press ↑ or ↓.';
  if (untimed) note = 'Read-along isn’t available for this recording.';
  else if (!canSeek) note = 'You can jump to a sentence when all audio is ready.';

  function handleClick(e: MouseEvent) {
    const span = (e.target as Element).closest<HTMLElement>('[data-i]');
    // The end of a drag over the text is a click too.
    if (!span || !canSeek || window.getSelection()?.isCollapsed === false) return;
    leave(false);
    seekTo(Number(span.dataset.i));
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (!SCROLL_KEYS.includes(e.key) || e.shiftKey || e.altKey || e.ctrlKey) return;
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step || e.metaKey || !canSeek || segments.length === 0) {
      scrollsByHand();
      return;
    }
    e.preventDefault();
    leave(false);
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
        aria-describedby={noteId}
        aria-keyshortcuts={canSeek && !untimed ? 'ArrowUp ArrowDown' : undefined}
        data-seekable={canSeek || undefined}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onWheel={scrollsByHand}
        onTouchMove={scrollsByHand}
        onPointerDown={scrollsByHand} // the scroll bar
        onScroll={handleScroll}
      >
        {/* Not on the region, whose name is English. */}
        <span lang={langOf(catalog, makeVoiceRef(clip.model ?? DEFAULT_MODEL, clip.voice))}>
          <Sentences text={clip.text} segments={segments} />
        </span>
      </div>
      {away && segments.length > 0 && (
        <div className="reader-follow">
          <button type="button" className="btn" onClick={backToSentence}>
            Back to Current Sentence
          </button>
        </div>
      )}
      <p id={noteId} className="reader-note text-meta">
        {note}
      </p>
    </>
  );
}
