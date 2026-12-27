/** Conversion between Fx Core's 1-based locations and VS Code's 0-based positions. */
import type { Position, Range } from './types.ts';

export interface CoreLocation {
  line?: number | null | undefined;
  column?: number | null | undefined;
  length?: number | null | undefined;
  endLine?: number | null | undefined;
  endColumn?: number | null | undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Convert a 1-based core line and column to a 0-based position. */
export function corePositionToPosition(line: number, column: number): Position {
  return {
    line: Math.max(0, Math.trunc(line) - 1),
    character: Math.max(0, Math.trunc(column) - 1),
  };
}

/** Convert a 1-based inclusive-start / exclusive-end core span to a VS Code range. */
export function coreSpanToRange(location: CoreLocation): Range | null {
  if (typeof location.line !== 'number' || !Number.isFinite(location.line)) return null;
  const startLine = Math.max(0, Math.trunc(location.line) - 1);
  const startCharacter = Math.max(0, Math.trunc(location.column ?? 1) - 1);
  let endLine = startLine;
  let endCharacter: number;
  if (typeof location.endLine === 'number' && Number.isFinite(location.endLine)) {
    endLine = Math.max(0, Math.trunc(location.endLine) - 1);
    endCharacter = Math.max(0, Math.trunc(location.endColumn ?? 1) - 1);
  } else if (typeof location.length === 'number' && Number.isFinite(location.length) && location.length > 0) {
    endCharacter = startCharacter + Math.max(0, Math.trunc(location.length));
  } else {
    endCharacter = startCharacter + 1;
  }
  if (endLine < startLine) {
    endLine = startLine;
    endCharacter = startCharacter + 1;
  }
  if (endLine === startLine && endCharacter <= startCharacter) endCharacter = startCharacter + 1;
  return {
    start: { line: startLine, character: startCharacter },
    end: { line: endLine, character: endCharacter },
  };
}

/** Convert a 1-based diagnostic location to a range, optionally clamping to a document. */
export function diagnosticRange(location: CoreLocation, documentText?: string): Range {
  const base = coreSpanToRange(location) ?? {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 1 },
  };
  if (!documentText) return base;
  const endOfDocument = positionAt(documentText, documentText.length);
  return clampRange(base, endOfDocument);
}

export function clampRange(range: Range, max: Position): Range {
  const start = clampPosition(range.start, max);
  const end = clampPosition(range.end, max);
  if (end.line < start.line || (end.line === start.line && end.character < start.character)) {
    return { start, end: start };
  }
  return { start, end };
}

export function clampPosition(position: Position, max: Position): Position {
  const line = clamp(position.line, 0, max.line);
  if (line < max.line) return { line, character: Math.max(0, position.character) };
  return { line, character: clamp(position.character, 0, max.character) };
}

/** Offset in a string for a 0-based position. Returns text.length for positions past the end. */
export function offsetAt(text: string, position: Position): number {
  let line = 0;
  let offset = 0;
  while (line < position.line && offset < text.length) {
    const newline = text.indexOf('\n', offset);
    if (newline < 0) return text.length;
    offset = newline + 1;
    line += 1;
  }
  let column = 0;
  while (column < position.character && offset < text.length && text[offset] !== '\n' && text[offset] !== '\r') {
    offset += 1;
    column += 1;
  }
  return offset;
}

/** 0-based position for an offset in a string. */
export function positionAt(text: string, offset: number): Position {
  const limit = clamp(offset, 0, text.length);
  let line = 0;
  let lineStart = 0;
  for (let index = 0; index < limit; index += 1) {
    if (text[index] === '\n') {
      line += 1;
      lineStart = index + 1;
    }
  }
  return { line, character: limit - lineStart };
}

/** Range from two offsets in a document. */
export function offsetsToRange(text: string, start: number, end: number): Range {
  return { start: positionAt(text, start), end: positionAt(text, Math.max(start, end)) };
}

/** Return the word (identifier or dotted name) under a position. */
export function wordAt(text: string, position: Position): { word: string; start: number; end: number } | null {
  const offset = offsetAt(text, position);
  const isPart = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
  if (!isPart(text[offset]) && !isPart(text[offset - 1])) return null;
  let start = offset;
  let end = offset;
  while (start > 0 && isPart(text[start - 1])) start -= 1;
  while (end < text.length && isPart(text[end])) end += 1;
  if (start === end) return null;
  return { word: text.slice(start, end), start, end };
}

/** Dotted call name under a position, such as `motion.moveSteps`. */
export function dottedWordAt(text: string, position: Position): { word: string; start: number; end: number } | null {
  const offset = offsetAt(text, position);
  const isPart = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_$.]/.test(ch);
  if (!isPart(text[offset]) && !isPart(text[offset - 1])) return null;
  let start = offset;
  let end = offset;
  while (start > 0 && isPart(text[start - 1])) start -= 1;
  while (end < text.length && isPart(text[end])) end += 1;
  const word = text.slice(start, end).replace(/^\.+|\.+$/g, '');
  if (word === '') return null;
  start += text.slice(start, end).length - text.slice(start, end).replace(/^\.+/, '').length;
  end = start + word.length;
  return { word, start, end };
}
