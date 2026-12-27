/** Minimal text edit helpers for quick fixes and suggestions. */
import { offsetsToRange } from './locations.ts';
import type { ConfigDiagnosticData, TextEditData } from './types.ts';

function lineStartOffsets(text: string): number[] {
  const offsets = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') offsets.push(index + 1);
  }
  return offsets;
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index += 1;
  // Do not split a surrogate pair.
  if (
    index > 0 &&
    index < left.length &&
    left.charCodeAt(index - 1) >= 0xd800 &&
    left.charCodeAt(index - 1) <= 0xdbff
  ) {
    index -= 1;
  }
  return index;
}

function commonSuffixLength(left: string, right: string, prefix: number): number {
  const limit = Math.min(left.length, right.length) - prefix;
  let count = 0;
  while (count < limit && left.charCodeAt(left.length - 1 - count) === right.charCodeAt(right.length - 1 - count)) {
    count += 1;
  }
  return count;
}

/** Compute one minimal replacement from old text to new text. */
export function minimalTextEdits(oldText: string, newText: string): TextEditData[] {
  if (oldText === newText) return [];
  const prefix = commonPrefixLength(oldText, newText);
  const suffix = commonSuffixLength(oldText, newText, prefix);
  const oldEnd = oldText.length - suffix;
  const newEnd = newText.length - suffix;
  return [
    {
      range: offsetsToRange(oldText, prefix, oldEnd),
      newText: newText.slice(prefix, newEnd),
    },
  ];
}

/** Edit that applies a config diagnostic's key suggestion. */
export function configSuggestionEdit(text: string, diagnostic: ConfigDiagnosticData): TextEditData | null {
  if (typeof diagnostic.suggestion !== 'string' || diagnostic.suggestion === '') return null;
  const lineIndex = diagnostic.line - 1;
  if (lineIndex < 0) return null;
  const lines = text.split(/\r?\n/);
  const line = lines[lineIndex];
  if (line === undefined) return null;
  const key = typeof diagnostic.key === 'string' && diagnostic.key !== '' ? diagnostic.key : null;
  let startCharacter = Math.max(0, diagnostic.column - 1);
  let length = key ? key.length : 0;
  if (key && line.slice(startCharacter, startCharacter + key.length) !== key) {
    const found = line.indexOf(key);
    if (found >= 0) startCharacter = found;
  }
  if (length === 0) {
    const match = /[A-Za-z0-9_$-]+/u.exec(line.slice(startCharacter));
    length = match ? match[0].length : 0;
  }
  if (length === 0) return null;
  const startOffset = (lineStartOffsets(text)[lineIndex] ?? 0) + startCharacter;
  const inText = text.slice(startOffset, startOffset + length);
  if (inText === diagnostic.suggestion) return null;
  return {
    range: offsetsToRange(text, startOffset, startOffset + length),
    newText: diagnostic.suggestion,
  };
}

/** Edit that disables one lint rule for the given 1-based line. */
export function disableRuleEdit(text: string, line: number, ruleId: string, eol = '\n'): TextEditData | null {
  if (!Number.isFinite(line) || line < 1) return null;
  const lines = text.split(/\r?\n/);
  if (line > lines.length + 1) return null;
  const target = lines[line - 1] ?? '';
  const indentMatch = /^[ \t]*/u.exec(target);
  const indent = indentMatch ? indentMatch[0] : '';
  const startOffset = lineStartOffsets(text)[line - 1] ?? text.length;
  const snippet = `${indent}// fx-lint-disable-next-line ${ruleId}${eol}`;
  return {
    range: offsetsToRange(text, startOffset, startOffset),
    newText: snippet,
  };
}
