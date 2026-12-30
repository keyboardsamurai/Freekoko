/** What a browser does around `showModal()` and happy-dom does not: focus moves
 * in and back out, and Escape sends `cancel`, then closes. */
export function stubDialog() {
  const openers = new WeakMap<HTMLDialogElement, Element | null>();
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      if (this.open) return;
      openers.set(this, document.activeElement);
      this.setAttribute('open', '');
      const first = this.querySelector<HTMLElement>(
        '[autofocus], :is(button, input, select, textarea):not([disabled]), [tabindex="0"]'
      );
      first?.focus();
      this.addEventListener(
        'close',
        () => (openers.get(this) as HTMLElement | null)?.focus?.(),
        { once: true }
      );
    },
  });
  document.removeEventListener('keydown', onKeyDown);
  document.addEventListener('keydown', onKeyDown);
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const dialog = [...document.querySelectorAll('dialog')].filter((d) => d.open).at(-1);
  if (dialog?.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
}
