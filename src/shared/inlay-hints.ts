/** Inlay hint data for catalog and user function calls. */
import type { CatalogEntry, ProjectAnalysis } from '@triflarejs/fx-core';
import { callInputs, catalogEntry } from './catalog.ts';
import { offsetAt, positionAt } from './locations.ts';
import { findBlocks } from './symbols.ts';
import type { Position, Range } from './types.ts';

export interface InlayHintData {
  position: Position;
  label: string;
  paddingRight: boolean;
}

function parameterNamesForCall(
  name: string,
  analysis: ProjectAnalysis | null | undefined,
  catalog?: Record<string, CatalogEntry> | null,
): string[] {
  const entry = catalog?.[name] ?? catalogEntry(name);
  if (entry) return callInputs(entry).map((input) => input.key.toLowerCase());
  if (!analysis) return [];
  const fn = analysis.symbols.find((symbol) => symbol.kind === 'function' && symbol.name === name);
  if (!fn) return [];
  const match = /^\(([^)]*)\)/.exec(fn.detail ?? '');
  if (match && match[1]) {
    return match[1]
      .split(',')
      .map((item) => item.trim().replace(/:.*$/u, ''))
      .filter(Boolean);
  }
  return analysis.symbols
    .filter((symbol) => symbol.kind === 'parameter' && symbol.container === fn.name && symbol.target === fn.target)
    .map((symbol) => symbol.name);
}

export function inlayHintsForText(
  text: string,
  range: Range,
  analysis?: ProjectAnalysis | null,
  catalog?: Record<string, CatalogEntry> | null,
): InlayHintData[] {
  const startOffset = offsetAt(text, range.start);
  const endOffset = offsetAt(text, range.end);
  const hints: InlayHintData[] = [];
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      index += 1;
      while (index < text.length && text[index] !== quote) {
        if (text[index] === '\\') index += 1;
        index += 1;
      }
      index += 1;
      continue;
    }
    if (ch === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index);
      index = newline < 0 ? text.length : newline + 1;
      continue;
    }
    if (ch === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      index = close < 0 ? text.length : close + 2;
      continue;
    }
    if (!/[A-Za-z_$]/.test(ch ?? '')) {
      index += 1;
      continue;
    }
    const start = index;
    while (index < text.length && /[A-Za-z0-9_$.]/.test(text[index] ?? '')) index += 1;
    const name = text.slice(start, index);
    let probe = index;
    while (probe < text.length && /\s/.test(text[probe] ?? '')) probe += 1;
    if (text[probe] !== '(') continue;
    // Declarations such as `function add(n)` and `fake Cat.greet(name)` are not calls.
    if (/\b(?:function|fake)\s+$/u.test(text.slice(Math.max(0, start - 24), start))) continue;
    const params = parameterNamesForCall(name, analysis, catalog);
    if (params.length === 0) continue;
    // Only suggest hints for blocks/functions, not language constructs like `if` or `while`.
    if (/^(if|while|repeat|for)$/.test(name)) continue;
    let depth = 0;
    let quote: string | null = null;
    let argumentIndex = 0;
    const insertHint = (offset: number, paramIndex: number) => {
      if (offset < startOffset || offset > endOffset) return;
      const param = params[paramIndex];
      if (!param) return;
      const before = text.slice(Math.max(0, offset - 1), offset);
      if (before === ':') return;
      hints.push({
        position: positionAt(text, offset),
        label: `${param}:`,
        paddingRight: true,
      });
    };
    let hasArgument = false;
    for (let cursor = probe + 1; cursor < text.length; cursor += 1) {
      const current = text[cursor];
      const next = text[cursor + 1];
      if (quote !== null) {
        if (current === '\\') cursor += 1;
        else if (current === quote) quote = null;
        continue;
      }
      if (current === '/' && next === '/') {
        const newline = text.indexOf('\n', cursor + 2);
        if (newline < 0) break;
        cursor = newline;
        continue;
      }
      if (current === '/' && next === '*') {
        const close = text.indexOf('*/', cursor + 2);
        if (close < 0) break;
        cursor = close + 1;
        continue;
      }
      if (current === '"' || current === "'") {
        if (!hasArgument) {
          hasArgument = true;
          insertHint(cursor, argumentIndex);
        }
        quote = current;
        continue;
      }
      if (current === '(' || current === '[' || current === '{') {
        if (!hasArgument) {
          hasArgument = true;
          insertHint(cursor, argumentIndex);
        }
        depth += 1;
        continue;
      }
      if (current === ')' || current === ']' || current === '}') {
        if (current === ')' && depth === 0) break;
        depth = Math.max(0, depth - 1);
        continue;
      }
      if (current === ',' && depth === 0) {
        argumentIndex += 1;
        hasArgument = false;
        continue;
      }
      if (!hasArgument && !/\s/u.test(current ?? '')) {
        hasArgument = true;
        insertHint(cursor, argumentIndex);
      }
    }
  }
  return hints;
}

/** Limit hint positions to the range and drop duplicate positions. */
export function visibleInlayHints(hints: InlayHintData[], range: Range): InlayHintData[] {
  const seen = new Set<string>();
  return hints.filter((hint) => {
    if (
      hint.position.line < range.start.line ||
      hint.position.line > range.end.line ||
      (hint.position.line === range.start.line && hint.position.character < range.start.character) ||
      (hint.position.line === range.end.line && hint.position.character > range.end.character)
    ) {
      return false;
    }
    const key = `${hint.position.line}:${hint.position.character}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function functionCount(text: string): number {
  return findBlocks(text).filter((block) => block.kind === 'function').length;
}
