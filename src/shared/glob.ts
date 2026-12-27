/** Glob matching for core config patterns such as `test/**\/*.test.tfx`. */

export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.?\//, '');
  let source = '';
  for (let index = 0; index < normalized.length; index += 1) {
    const ch = normalized[index] as string;
    if (ch === '*') {
      if (normalized[index + 1] === '*') {
        // `/**/` matches zero or more directories; `**` alone matches everything.
        if (normalized[index + 2] === '/') {
          source += '(?:.*/)?';
          index += 2;
        } else {
          source += '.*';
          index += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else if (ch === '{') {
      const close = normalized.indexOf('}', index + 1);
      if (close > index) {
        const options = normalized
          .slice(index + 1, close)
          .split(',')
          .map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        source += `(?:${options.join('|')})`;
        index = close;
      } else {
        source += '\\{';
      }
    } else if (ch === '[') {
      const close = normalized.indexOf(']', index + 1);
      if (close > index) {
        source += normalized.slice(index, close + 1);
        index = close;
      } else {
        source += '\\[';
      }
    } else {
      source += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`, 'u');
}

export function matchesGlob(path: string, pattern: string): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\.?\//, '');
  return globToRegExp(pattern).test(normalized);
}

export const DEFAULT_TEST_PATTERN = 'test/**/*.test.tfx';
export const DEFAULT_RUN_PATTERN = 'run/**/*.run.tfx';

export function testPatternFromConfig(fx: { tests?: { pattern?: unknown } | false | null } | null | undefined): string {
  const pattern =
    fx && typeof fx === 'object' && fx.tests && typeof fx.tests === 'object' ? fx.tests.pattern : undefined;
  return typeof pattern === 'string' && pattern !== '' ? pattern : DEFAULT_TEST_PATTERN;
}

export function runPatternFromConfig(fx: { run?: { pattern?: unknown } | false | null } | null | undefined): string {
  const pattern = fx && typeof fx === 'object' && fx.run && typeof fx.run === 'object' ? fx.run.pattern : undefined;
  return typeof pattern === 'string' && pattern !== '' ? pattern : DEFAULT_RUN_PATTERN;
}
