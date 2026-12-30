import { useEffect } from 'react';
import { useAppStore } from '../store/useAppStore';

/** Has the shell say `text` to assistive technology, once it has held for
 * `delay` ms. Views have no live region of their own. */
export function useAnnouncement(text: string, delay = 0) {
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(() => useAppStore.setState({ announcement: text }), delay);
    return () => {
      clearTimeout(timer);
      if (useAppStore.getState().announcement === text) useAppStore.setState({ announcement: '' });
    };
  }, [text, delay]);
}
