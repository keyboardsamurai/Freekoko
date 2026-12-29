import type { ReactNode } from 'react';

/** Title bar of a view. Drags the window; its actions do not. */
export function Toolbar({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="toolbar">
      <h2>{title}</h2>
      {children && <div className="toolbar-actions">{children}</div>}
    </header>
  );
}
