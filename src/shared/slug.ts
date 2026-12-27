/** Build slugs and default output paths. Matches the Fx CLI rules. */
import { OUTPUT_DIRECTORY } from './paths.ts';

export const FALLBACK_SLUG = 'project';

function textValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return '';
}

export function slugify(value: unknown): string {
  const slug = textValue(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || FALLBACK_SLUG;
}

/** Slug derived from the project name, or the folder name when no name is set. */
export function projectSlug(projectName: unknown, folderName: unknown): string {
  const name = typeof projectName === 'string' && projectName.trim() !== '' ? projectName : textValue(folderName);
  return slugify(name);
}

export function defaultBuildPath(slug: string): string {
  return `${OUTPUT_DIRECTORY}/${slugify(slug)}.pmp`;
}

export function defaultPackagePath(slug: string, target: 'zip' | 'html'): string {
  return `${OUTPUT_DIRECTORY}/${slugify(slug)}.${target}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(2)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}m ${rest}s`;
}
