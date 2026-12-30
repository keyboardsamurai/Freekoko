import path from 'node:path';

/** Where a damaged file is kept: `index.json` → `index.damaged-2026-12-30T10-20-30-400Z.json`. */
export function damagedPath(file: string): string {
  const { dir, name, ext } = path.parse(file);
  return path.join(dir, `${name}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}${ext}`);
}
