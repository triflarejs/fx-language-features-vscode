/** Pure POSIX-style path helpers over VS Code URI paths. No Node built-ins. */

export const IGNORED_DIRECTORIES: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.fx',
  'build',
  'dist',
  'coverage',
  '.cache',
]);

export const CONFIG_FILENAMES = ['fx.yaml', 'fx.yml'] as const;
export const SOURCE_EXTENSION = '.tfx';
export const OUTPUT_DIRECTORY = 'build';

export function normalizePath(value: string): string {
  const replaced = value.replace(/\\/g, '/');
  const prefix = replaced.startsWith('/') ? '/' : '';
  const parts: string[] = [];
  for (const part of replaced.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop();
      else if (!prefix) parts.push('..');
      continue;
    }
    parts.push(part);
  }
  return `${prefix}${parts.join('/')}` || (prefix ? '/' : '.');
}

export function joinPath(...parts: string[]): string {
  const joined = parts.filter((part) => part !== '').join('/');
  return normalizePath(joined.startsWith('/') ? joined : `/${joined}`).replace(/^\/+/, '');
}

export function dirnamePath(value: string): string {
  const path = normalizePath(value);
  const index = path.lastIndexOf('/');
  if (index < 0) return '.';
  if (index === 0) return '/';
  return path.slice(0, index);
}

export function basenamePath(value: string): string {
  const path = normalizePath(value);
  const index = path.lastIndexOf('/');
  return index < 0 ? path : path.slice(index + 1);
}

export function extnamePath(value: string): string {
  const base = basenamePath(value);
  const index = base.lastIndexOf('.');
  return index <= 0 ? '' : base.slice(index);
}

export function stripExtension(value: string): string {
  const ext = extnamePath(value);
  return ext === '' ? value : value.slice(0, -ext.length);
}

export function isInsidePath(root: string, file: string): boolean {
  const normalizedRoot = normalizePath(root);
  const normalizedFile = normalizePath(file);
  if (normalizedRoot === '/') return normalizedFile.startsWith('/');
  return normalizedFile === normalizedRoot || normalizedFile.startsWith(`${normalizedRoot}/`);
}

/** Return the project-relative path for a file, or null when it is outside the root. */
export function relativePath(root: string, file: string): string | null {
  const normalizedRoot = normalizePath(root);
  const normalizedFile = normalizePath(file);
  if (normalizedFile === normalizedRoot) return '';
  const prefix = normalizedRoot === '/' ? '/' : `${normalizedRoot}/`;
  if (!normalizedFile.startsWith(prefix)) return null;
  return normalizedFile.slice(prefix.length);
}

/** Turn a project-relative path into a normalized path below the root. */
export function resolvePath(root: string, relative: string): string {
  if (relative.startsWith('/')) return normalizePath(relative);
  const normalizedRoot = normalizePath(root);
  return normalizePath(`${normalizedRoot === '/' ? '' : normalizedRoot}/${relative}`);
}

/** Pick the deepest candidate root that contains the file, or the nearest workspace root. */
export function nearestRoot(filePath: string, candidates: readonly string[]): string | null {
  const normalizedFile = normalizePath(filePath);
  let best: string | null = null;
  for (const candidate of candidates) {
    const normalized = normalizePath(candidate);
    if (!isInsidePath(normalized, normalizedFile)) continue;
    if (best === null || normalized.length > best.length) best = normalized;
  }
  return best;
}

export function isConfigFilename(name: string): boolean {
  return name === 'fx.yaml' || name === 'fx.yml';
}

export function isTfxPath(path: string): boolean {
  return path.toLowerCase().endsWith(SOURCE_EXTENSION);
}

/** Walk filter matching the Fx CLI ignore list. */
export function isIgnoredEntry(name: string, isDirectory: boolean): boolean {
  if (isDirectory) return IGNORED_DIRECTORIES.has(name) || name.startsWith('.');
  if (name === '.gitignore') return false;
  return name.startsWith('.');
}

/** Parse a URI string into its path portion without the `vscode` module. */
export function uriStringToPath(uri: string): string | null {
  try {
    const parsed = new URL(uri);
    return normalizePath(decodeURIComponent(parsed.pathname));
  } catch {
    // Some virtual URIs (for example `untitled:Untitled-1`) do not parse as URLs.
    const match = /^[a-zA-Z][\w+.-]*:\/*(.*)$/.exec(uri);
    if (!match) return null;
    return normalizePath(`/${match[1] ?? ''}`);
  }
}

export function isVirtualScheme(scheme: string): boolean {
  return scheme === 'vscode-vfs' || scheme === 'vscode-remote' || scheme === 'vscode-test-web' || scheme === 'untitled';
}
