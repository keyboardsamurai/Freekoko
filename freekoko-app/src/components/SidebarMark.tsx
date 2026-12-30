import { useJob } from '../hooks/useJobs';
import type { Tab } from '../store/useAppStore';
import { Icon } from './Icon';

/** The state of a view's work, on its sidebar item: a ring while it runs, then
 * a dot or a warning until the view is opened. The text describes the item. */
export function SidebarMark({ tab, id }: { tab: Tab; id: string }) {
  const job = useJob(tab);
  if (!job) return null;
  const { text, progress, failed } = job;
  return (
    <>
      <span className={`sidebar-mark${failed ? ' sidebar-mark-failed' : ''}`} title={text} aria-hidden="true">
        {progress !== undefined ? (
          <svg className="sidebar-ring" viewBox="0 0 16 16" width="16" height="16">
            <circle cx="8" cy="8" r="6" />
            {/* A sliver from the start, or the ring would look like an empty circle. */}
            <circle
              cx="8"
              cy="8"
              r="6"
              pathLength="1"
              strokeDasharray={`${Math.max(progress, 0.04)} 1`}
            />
          </svg>
        ) : failed ? (
          <Icon name="warning" />
        ) : (
          <span className="sidebar-dot" />
        )}
      </span>
      <span id={id} hidden>
        {text}
      </span>
    </>
  );
}
