/** Small semver subset for checking a project's `fx.version` pin. */
import { DEFAULT_PRODUCT } from '@triflarejs/fx-core';

export const VERIFIED_FX_RANGE = '>=3.0.0 <4.0.0';
export const VERIFIED_FX_TEXT = 'Fx 3.x';

export const BUNDLED_CORE_VERSION: string = String(DEFAULT_PRODUCT.version ?? '0.0.0');

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export function parseVersion(value: unknown): ParsedVersion | null {
  if (typeof value !== 'string') return null;
  const match = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(value);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
    prerelease: match[4] ?? null,
  };
}

export function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === null) return 1;
  if (right.prerelease === null) return -1;
  return left.prerelease < right.prerelease ? -1 : 1;
}

function satisfiesComparator(version: ParsedVersion, comparator: string): boolean {
  const trimmed = comparator.trim();
  if (trimmed === '' || trimmed === '*' || trimmed === 'x' || trimmed === 'X') return true;
  const match = /^(\^|~|>=|<=|>|<|=)?\s*(v?\d+(?:\.\d+)?(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)$/.exec(trimmed);
  if (!match) return false;
  const operator = match[1] ?? '=';
  const target = parseVersion(match[2]);
  if (!target) return false;
  const cmp = compareVersions(version, target);
  if (operator === '=') return cmp === 0;
  if (operator === '>') return cmp > 0;
  if (operator === '>=') return cmp >= 0;
  if (operator === '<') return cmp < 0;
  if (operator === '<=') return cmp <= 0;
  if (operator === '^') {
    if (cmp < 0) return false;
    if (target.major > 0) return version.major === target.major;
    if (target.minor > 0) return version.major === 0 && version.minor === target.minor;
    return version.major === 0 && version.minor === 0 && version.patch === target.patch;
  }
  if (operator === '~') {
    if (cmp < 0) return false;
    return version.major === target.major && version.minor === target.minor;
  }
  return false;
}

/** True when the version satisfies the range. Unparseable versions are reported as not matching. */
export function satisfiesRange(versionInput: unknown, range: string): boolean {
  const version = parseVersion(versionInput);
  if (!version) return false;
  const alternatives = range.split('||').map((part) => part.trim());
  return alternatives.some((alternative) => {
    const comparators = alternative.match(/(\^|~|>=|<=|>|<|=)?\s*v?\d+(?:\.\d+)?(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?/g);
    if (!comparators || comparators.length === 0) return alternative === '';
    if (!comparators.every((comparator) => satisfiesComparator(version, comparator))) return false;
    if (version.prerelease === null) return true;
    return comparators.some((comparator) => {
      const match = /^(\^|~|>=|<=|>|<|=)?\s*(v?\d+(?:\.\d+)?(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)$/u.exec(comparator);
      const target = match ? parseVersion(match[2]) : null;
      return (
        target !== null &&
        target.prerelease !== null &&
        target.major === version.major &&
        target.minor === version.minor &&
        target.patch === version.patch
      );
    });
  });
}

export function requestedFxVersion(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const fx = record.fx;
  if (!fx || typeof fx !== 'object') return null;
  const version = (fx as Record<string, unknown>).version;
  if (typeof version !== 'string' || version.trim() === '') return null;
  return version.trim();
}

export interface FxVersionState {
  requested: string | null;
  verified: boolean;
  message: string | null;
}

export function fxVersionState(raw: unknown): FxVersionState {
  const requested = requestedFxVersion(raw);
  if (requested === null) return { requested: null, verified: true, message: null };
  if (satisfiesRange(requested, VERIFIED_FX_RANGE)) {
    return { requested, verified: true, message: null };
  }
  return {
    requested,
    verified: false,
    message: `This project asks for Fx ${requested}, but the bundled Fx Core ${BUNDLED_CORE_VERSION} is verified for ${VERIFIED_FX_TEXT}. Check and build still run; results may differ.`,
  };
}
