/** The parts of the Popover API the app uses; happy-dom has none of them. */
export function stubPopover() {
  const toggle = (el: HTMLElement, open: boolean) => {
    if ((el.dataset.open === 'true') === open) return;
    const send = (type: string) =>
      el.dispatchEvent(Object.assign(new Event(type), { newState: open ? 'open' : 'closed' }));
    send('beforetoggle');
    el.dataset.open = String(open);
    el.style.display = open ? '' : 'none';
    send('toggle');
  };
  Object.assign(HTMLElement.prototype, {
    showPopover(this: HTMLElement) {
      toggle(this, true);
    },
    hidePopover(this: HTMLElement) {
      toggle(this, false);
    },
    togglePopover(this: HTMLElement) {
      toggle(this, this.dataset.open !== 'true');
    },
  });
  document.removeEventListener('click', onClick);
  document.addEventListener('click', onClick);
}

function onClick(e: Event) {
  const id = (e.target as Element).closest('[popovertarget]')?.getAttribute('popovertarget');
  if (id) document.getElementById(id)?.togglePopover();
}
