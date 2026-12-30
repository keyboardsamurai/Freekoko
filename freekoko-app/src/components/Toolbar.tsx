import type { ReactNode } from 'react';

/** Title bar of a view. Drags the window; its actions do not. */
export function Toolbar({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="toolbar">
      {/* Takes the focus when a view is opened that has no better place for it. */}
      <h2 tabIndex={-1}>{title}</h2>
      {children && <div className="toolbar-actions">{children}</div>}
    </header>
  );
}
