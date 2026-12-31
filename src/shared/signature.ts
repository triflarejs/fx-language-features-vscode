/** Find the enclosing call and active argument for signature help and inlay hints. */
import { callInputs, catalogEntry, catalogSignature } from './catalog.ts';
import { offsetAt } from './locations.ts';
import type { Position } from './types.ts';
import type { CatalogEntry, ProjectAnalysis } from '@triflarejs/fx-core';

export interface CallSite {
  name: string;
  openOffset: number;
  closeOffset: number | null;
  argumentIndex: number;
  argumentStarts: number[];
  activeArgumentStart: number | null;
}

function isIdentifierChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$.]/.test(ch);
}

/** Scan forward to the cursor to find the enclosing call. */
export function findCallAt(text: string, position: Position): CallSite | null {
  const offset = offsetAt(text, position);
  const stack: number[] = [];
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < offset; index += 1) {
    const ch = text[index];
    const next = text[index + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote !== null) {
      if (ch === '\\') {
        index += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') stack.push(index);
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (stack.length > 0) stack.pop();
    }
  }
  if (lineComment || blockComment) return null;
  let openOffset = -1;
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const opener = stack[index];
    if (opener !== undefined && text[opener] === '(') {
      openOffset = opener;
      break;
    }
  }
  if (openOffset < 0) return null;
  let nameEnd = openOffset;
  while (nameEnd > 0 && /\s/.test(text[nameEnd - 1] ?? '')) nameEnd -= 1;
  let nameStart = nameEnd;
  while (nameStart > 0 && isIdentifierChar(text[nameStart - 1])) nameStart -= 1;
  const name = text.slice(nameStart, nameEnd);
  if (name === '' || !/^[A-Za-z_$][\w$.]*$/.test(name)) return null;
  const argumentStarts: number[] = [];
  let argumentIndex = 0;
  const cursorOffset = offset;
  let innerQuote: string | null = null;
  let innerDepth = 0;
  argumentStarts.push(openOffset + 1);
  let closeOffset: number | null = null;
  for (let index = openOffset + 1; index < text.length; index += 1) {
    const ch = text[index];
    if (innerQuote !== null) {
      if (ch === '\\') index += 1;
      else if (ch === innerQuote) innerQuote = null;
      continue;
    }
    if (ch === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index + 2);
      if (newline < 0) break;
      index = newline;
      continue;
    }
    if (ch === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      if (close < 0) break;
      index = close + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      innerQuote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') innerDepth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (innerDepth === 0) {
        if (ch === ')') {
          closeOffset = index;
          break;
        }
        continue;
      }
      innerDepth -= 1;
    } else if (ch === ',' && innerDepth === 0) {
      if (index < cursorOffset) {
        argumentIndex += 1;
        let next = index + 1;
        while (next < text.length && /\s/.test(text[next] ?? '')) next += 1;
        argumentStarts.push(next);
      }
    }
  }
  const activeArgumentStart = argumentStarts[argumentIndex] ?? null;
  return { name, openOffset, closeOffset, argumentIndex, argumentStarts, activeArgumentStart };
}

export interface SignatureParameterData {
  label: string;
  documentation: string;
}

export interface SignatureData {
  label: string;
  parameters: SignatureParameterData[];
  activeParameter: number;
}

const BUILTIN_SIGNATURES: Readonly<Record<string, { label: string; parameters: string[] }>> = {
  'state.calls': { label: 'state.calls(name)', parameters: ['name'] },
  'state.callCount': { label: 'state.callCount(name)', parameters: ['name'] },
  'generate.integer': { label: 'generate.integer(min, max)', parameters: ['min', 'max'] },
  'generate.number': { label: 'generate.number(min, max)', parameters: ['min', 'max'] },
  'generate.string': {
    label: 'generate.string(minLength, maxLength, alphabet)',
    parameters: ['minLength', 'maxLength', 'alphabet'],
  },
  'generate.boolean': { label: 'generate.boolean()', parameters: [] },
  'generate.pick': { label: 'generate.pick(values)', parameters: ['values'] },
};

/** Signature for a catalog call or a user function. */
export function signatureForCall(
  name: string,
  analysis?: ProjectAnalysis | null,
  catalogEntries?: Record<string, CatalogEntry> | null,
): SignatureData | null {
  const entry = catalogEntries?.[name] ?? catalogEntry(name);
  const catalog = entry ? catalogSignature(name, entry) : null;
  if (catalog) {
    return {
      label: catalog.label,
      parameters: catalog.parameters,
      activeParameter: 0,
    };
  }
  const builtin = BUILTIN_SIGNATURES[name];
  if (builtin) {
    return {
      label: builtin.label,
      parameters: builtin.parameters.map((label) => ({ label, documentation: `argument of ${name}` })),
      activeParameter: 0,
    };
  }
  if (!analysis) return null;
  const fn = analysis.symbols.find((symbol) => symbol.kind === 'function' && symbol.name === name);
  if (!fn) return null;
  const params = analysis.symbols.filter(
    (symbol) => symbol.kind === 'parameter' && symbol.container === fn.name && symbol.target === fn.target,
  );
  const detail = fn.detail ?? '';
  const match = /^\(([^)]*)\)/.exec(detail);
  const names =
    match && match[1]
      ? match[1]
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : params.map((p) => p.name);
  const parameters = names.map((label) => ({ label, documentation: `parameter of ${name}` }));
  const label = `${name}(${names.join(', ')})${detail.includes('-> value') ? ' -> value' : ''}`;
  return { label, parameters, activeParameter: 0 };
}

export function signatureHelpAt(
  text: string,
  position: Position,
  analysis?: ProjectAnalysis | null,
  catalogEntries?: Record<string, CatalogEntry> | null,
): SignatureData | null {
  const call = findCallAt(text, position);
  if (!call) return null;
  const signature = signatureForCall(call.name, analysis, catalogEntries);
  if (!signature) return null;
  return { ...signature, activeParameter: call.argumentIndex };
}

export function catalogInputCount(name: string): number {
  const entry = catalogEntry(name);
  return entry ? callInputs(entry).length : 0;
}
