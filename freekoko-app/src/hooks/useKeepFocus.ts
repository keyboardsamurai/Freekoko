import { useLayoutEffect, useRef } from 'react';
import { focusLost, focusView } from '../lib/focus';

/**
 * For a part of the shell whose buttons come and go: when the focused one goes,
 * the keyboard moves on to `next` if that is there, else into the view.
 * Spread the result on the element around them.
 */
export function useKeepFocus(next?: string) {
  // React sends no blur event for an element it removes.
  const inside = useRef(false);
  useLayoutEffect(() => {
    if (!inside.current || !focusLost()) return;
    inside.current = false;
    if (next) document.querySelector<HTMLElement>(next)?.focus();
    if (focusLost()) focusView();
  });
  return {
    onFocus: () => {
      inside.current = true;
    },
    onBlur: () => {
      inside.current = false;
    },
  };
}
