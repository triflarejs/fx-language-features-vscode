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

type GlobToken =
  | { type: 'star' }
  | { type: 'globstar' }
  | { type: 'globstarDir' }
  | { type: 'question' }
  | { type: 'literal'; value: string }
  | { type: 'alternatives'; options: string[] }
  | { type: 'class'; regex: RegExp };

function compileGlob(pattern: string): GlobToken[] {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.?\//, '');
  const tokens: GlobToken[] = [];
  for (let index = 0; index < normalized.length; index += 1) {
    const ch = normalized[index] as string;
    if (ch === '*') {
      if (normalized[index + 1] === '*') {
        if (normalized[index + 2] === '/') {
          tokens.push({ type: 'globstarDir' });
          index += 2;
        } else {
          tokens.push({ type: 'globstar' });
          index += 1;
        }
      } else {
        tokens.push({ type: 'star' });
      }
    } else if (ch === '?') {
      tokens.push({ type: 'question' });
    } else if (ch === '{') {
      const close = normalized.indexOf('}', index + 1);
      if (close > index) {
        tokens.push({ type: 'alternatives', options: normalized.slice(index + 1, close).split(',') });
        index = close;
      } else {
        tokens.push({ type: 'literal', value: '{' });
      }
    } else if (ch === '[') {
      const close = normalized.indexOf(']', index + 1);
      if (close > index) {
        tokens.push({ type: 'class', regex: new RegExp(`^${normalized.slice(index, close + 1)}$`, 'u') });
        index = close;
      } else {
        tokens.push({ type: 'literal', value: '[' });
      }
    } else {
      tokens.push({ type: 'literal', value: ch });
    }
  }
  return tokens;
}

const globCache = new Map<string, GlobToken[]>();

function tokensForPattern(pattern: string): GlobToken[] {
  const cached = globCache.get(pattern);
  if (cached) return cached;
  const tokens = compileGlob(pattern);
  if (globCache.size >= 100) globCache.clear();
  globCache.set(pattern, tokens);
  return tokens;
}

export function matchesGlob(path: string, pattern: string): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\.?\//, '');
  const tokens = tokensForPattern(pattern);
  const length = normalized.length;
  const rows: Uint8Array[] = [];
  for (let index = 0; index <= tokens.length; index += 1) rows.push(new Uint8Array(length + 1));
  rows[tokens.length]![length] = 1;
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    const next = rows[index + 1]!;
    const token = tokens[index]!;
    if (token.type === 'globstarDir') {
      let slashMatch = false;
      for (let cursor = length; cursor >= 0; cursor -= 1) {
        if (cursor < length && normalized[cursor] === '/' && next[cursor + 1] === 1) slashMatch = true;
        row[cursor] = next[cursor] === 1 || slashMatch ? 1 : 0;
      }
      continue;
    }
    for (let cursor = length; cursor >= 0; cursor -= 1) {
      let ok = false;
      if (token.type === 'star') {
        if (next[cursor] === 1) ok = true;
        else if (cursor < length && normalized[cursor] !== '/' && row[cursor + 1] === 1) ok = true;
      } else if (token.type === 'globstar') {
        if (next[cursor] === 1) ok = true;
        else if (cursor < length && row[cursor + 1] === 1) ok = true;
      } else if (token.type === 'alternatives') {
        for (const option of token.options) {
          if (
            cursor + option.length <= length &&
            normalized.startsWith(option, cursor) &&
            next[cursor + option.length] === 1
          ) {
            ok = true;
            break;
          }
        }
      } else if (cursor < length && next[cursor + 1] === 1) {
        if (token.type === 'question') ok = normalized[cursor] !== '/';
        else if (token.type === 'literal') ok = normalized[cursor] === token.value;
        else if (token.type === 'class') ok = token.regex.test(normalized[cursor] as string);
      }
      row[cursor] = ok ? 1 : 0;
    }
  }
  return rows[0]![0] === 1;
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
