import type { SVGProps } from 'react';

/** Path data on a 16px grid. */
const PATHS = {
  'arrow-down': 'M8 3v10M4 9l4 4 4-4',
  'arrow-up': 'M8 13V3M4 7l4-4 4 4',
  blend: 'M2 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0zM6 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0z',
  book: 'M8 4.5C6.5 3.4 4.5 3 2.5 3v9.5c2 0 4 .4 5.5 1.5 1.5-1.1 3.5-1.5 5.5-1.5V3c-2 0-4 .4-5.5 1.5zM8 4.5V14',
  check: 'M3.5 8.5l3 3 6-7',
  'chevron-down': 'M4 6l4 4 4-4',
  clock: 'M8 2.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 1 1 0-11zM8 5v3l2 1.5',
  close: 'M4 4l8 8M12 4l-8 8',
  export: 'M8 10V2.5M5 5.5l3-3 3 3M5 7.5H3.5v6h9v-6H11',
  import: 'M8 2.5V10M5 7l3 3 3-3M5 5.5H3.5v8h9v-8H11',
  keyboard: 'M2 4.5h12v7H2zM4.5 7v0M6.8 7v0M9.2 7v0M11.5 7v0M5.5 9.3h5',
  link: 'M6.5 9.5l3-3M7.5 4.8l1.3-1.3a2.6 2.6 0 0 1 3.7 3.7l-1.3 1.3M8.5 11.2l-1.3 1.3a2.6 2.6 0 0 1-3.7-3.7l1.3-1.3',
  list: 'M3 4.5h10M3 8h10M3 11.5h6',
  pause: 'M5 4v8h1V4zM10 4v8h1V4z',
  'pause-insert': 'M3.5 4v8M6.5 4v8M9.5 8h4.5M11.75 5.75v4.5',
  play: 'M5 3.5v9L12.5 8z',
  plus: 'M8 3v10M3 8h10',
  previous: 'M12.5 4l-6 4 6 4zM3.5 4v8',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.5L13 6M13 2.5V6H9.5',
  reset: 'M3 8a5 5 0 1 0 1.5-3.5L3 6M3 2.5V6h3.5',
  reuse: 'M6 3.5L2.5 7 6 10.5M2.5 7h8a3 3 0 0 1 0 6H8',
  save: 'M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10',
  skip: 'M3.5 4l6 4-6 4zM12.5 4v8',
  sliders:
    'M2.5 5h5M10.5 5h3M7.5 5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0zM2.5 11h3M8.5 11h5M5.5 11a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0z',
  star: 'M8 2.2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4L2.2 6.5l4-.6z',
  stop: 'M4.5 4.5h7v7h-7z',
  studio: 'M2.5 2.5h7v5h-4L3.5 9.5v-2h-1zM11.5 6h2v5h-1v2l-2-2h-4V9.5',
  text: 'M3.5 5V3.5h9V5M8 3.5v9M6.5 12.5h3',
  trash:
    'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.5 8.5h6l.5-8.5M6.8 7v3.5M9.2 7v3.5',
  warning: 'M8 2.5l6 11H2zM8 7v2.5M8 11.5v0',
  waveform: 'M2.5 6.5v3M5.25 4v8M8 2.5v11M10.75 5v6M13.5 6.5v3',
} as const;

export type IconName = keyof typeof PATHS;

const FILLED: ReadonlySet<IconName> = new Set<IconName>(['pause', 'play', 'stop']);

interface Props extends SVGProps<SVGSVGElement> {
  name: IconName;
}

export function Icon({ name, ...rest }: Props) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill={FILLED.has(name) ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
