import { useAppStore, type Tab } from '../store/useAppStore';

/** Where the focus last was in each view. */
const last = new Map<Tab, HTMLElement>();

export const rememberFocus = (tab: Tab, element: EventTarget): void => {
  if (element instanceof HTMLElement) last.set(tab, element);
};

/** Where the work is, in views that are about a text. */
const TEXT: Partial<Record<Tab, string[]>> = {
  generate: ['.reader', '#tts-text'],
  studio: ['#studio-paste', '.studio-block > textarea'],
};

function tryFocus(element: HTMLElement | null | undefined): boolean {
  if (!element?.isConnected || element.closest('[hidden]')) return false;
  element.focus({ preventScroll: true });
  return document.activeElement === element;
}

/** The focused element is gone or can't be seen. */
export function focusLost(): boolean {
  const now = document.activeElement;
  return !now || now === document.body || now.closest('[hidden]') !== null;
}

/** Puts the focus into the view on screen: where it last was, else on its text,
 * else on its title. Leaves it alone if it is there already. */
export function focusView(): void {
  const tab = useAppStore.getState().currentTab;
  const slot = document.getElementById(`view-${tab}`);
  if (slot?.contains(document.activeElement)) return;
  const find = (selector: string) => slot?.querySelector<HTMLElement>(selector);
  if (tryFocus(last.get(tab))) return;
  if ([...(TEXT[tab] ?? []), '.toolbar h2'].some((selector) => tryFocus(find(selector)))) return;
  tryFocus(document.querySelector<HTMLElement>('.sidebar-item[aria-current]'));
}
