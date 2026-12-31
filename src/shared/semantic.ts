/** Semantic token classification from Fx tokens and project analysis. */
import type { CatalogEntry, ProjectAnalysis } from '@triflarejs/fx-core';
import { tokenizeWithComments } from '@triflarejs/fx-core/language';
import { catalogEntry } from './catalog.ts';

export const SEMANTIC_TOKEN_TYPES = [
  'namespace',
  'variable',
  'parameter',
  'function',
  'method',
  'keyword',
  'string',
  'number',
  'operator',
] as const;

export type SemanticTokenType = (typeof SEMANTIC_TOKEN_TYPES)[number];

export const SEMANTIC_TOKEN_MODIFIERS = ['declaration', 'definition', 'defaultLibrary', 'readonly'] as const;

export type SemanticTokenModifier = (typeof SEMANTIC_TOKEN_MODIFIERS)[number];

export interface SemanticTokenData {
  line: number;
  character: number;
  length: number;
  tokenType: SemanticTokenType;
  modifiers: SemanticTokenModifier[];
}

const KEYWORDS = new Set([
  'stage',
  'sprite',
  'partial',
  'function',
  'returning',
  'warp',
  'let',
  'list',
  'when',
  'test',
  'expect',
  'include',
  'if',
  'else',
  'while',
  'repeat',
  'for',
  'return',
  'match',
  'case',
  'defer',
  'fake',
  'with',
  'seed',
  'returns',
  'true',
  'false',
  'null',
  'and',
  'or',
]);

const BUILTIN_NAMESPACES = new Set(['state', 'run', 'generate']);

const OPERATORS = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  '&&',
  '||',
  '??',
  '!',
  '+=',
  '-=',
  '*=',
  '/=',
]);

function typeForKind(kind: string): SemanticTokenType | null {
  if (kind === 'variable' || kind === 'list') return 'variable';
  if (kind === 'parameter') return 'parameter';
  if (kind === 'function' || kind === 'test') return 'function';
  return null;
}

/** Absolute semantic tokens for one file. Tokens are sorted and never span lines. */
function stringTokenLength(lines: readonly string[], token: { value: string; line: number; column: number }): number {
  const lineText = lines[token.line - 1] ?? '';
  const start = token.column - 1;
  const quote = lineText[start];
  if (quote !== '"' && quote !== "'") return token.value.length;
  let index = start + 1;
  while (index < lineText.length) {
    const ch = lineText[index];
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === quote) return index - start + 1;
    index += 1;
  }
  return Math.max(1, lineText.length - start);
}

export function semanticTokensForText(
  text: string,
  file: string,
  analysis?: ProjectAnalysis | null,
  catalog?: Record<string, CatalogEntry> | null,
): SemanticTokenData[] {
  let tokens: Array<{ type: string; value: string; line: number; column: number }>;
  try {
    tokens = tokenizeWithComments(text, file).tokens.filter((token) => token.type !== 'eof');
  } catch {
    return [];
  }
  const lines = text.split(/\r?\n/u);
  const definitions = new Map<string, string>();
  const references = new Map<string, string>();
  if (analysis) {
    const symbolsById = new Map(analysis.symbols.map((symbol) => [symbol.id, symbol]));
    for (const symbol of analysis.symbols) {
      if (symbol.file === file) definitions.set(`${symbol.line}:${symbol.column}`, symbol.kind);
    }
    for (const reference of analysis.references) {
      if (reference.file !== file || !reference.resolved || !reference.symbolId) continue;
      const symbol = symbolsById.get(reference.symbolId);
      if (symbol) references.set(`${reference.line}:${reference.column}`, symbol.kind);
    }
  }
  const result: SemanticTokenData[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.value.includes('\n')) continue;
    const line = token.line - 1;
    const character = token.column - 1;
    const length = token.value.length;
    if (length <= 0) continue;
    if (token.type === 'string') {
      result.push({
        line,
        character,
        length: stringTokenLength(lines, token),
        tokenType: 'string',
        modifiers: [],
      });
      continue;
    }
    if (token.type === 'number') {
      result.push({ line, character, length, tokenType: 'number', modifiers: [] });
      continue;
    }
    if (token.type === 'punct') {
      if (OPERATORS.has(token.value)) {
        result.push({ line, character, length, tokenType: 'operator', modifiers: [] });
      }
      continue;
    }
    const locationKey = `${token.line}:${token.column}`;
    if (KEYWORDS.has(token.value)) {
      const modifiers: SemanticTokenModifier[] = definitions.has(locationKey) ? ['declaration', 'definition'] : [];
      result.push({ line, character, length, tokenType: 'keyword', modifiers });
      continue;
    }
    const next = tokens[index + 1];
    const afterNext = tokens[index + 2];
    if (token.type === 'ident' && next?.value === '.' && afterNext?.type === 'ident') {
      const dotted = `${token.value}.${afterNext.value}`;
      const entry = catalog?.[dotted] ?? catalogEntry(dotted);
      if (entry || BUILTIN_NAMESPACES.has(token.value)) {
        result.push({ line, character, length, tokenType: 'namespace', modifiers: ['defaultLibrary'] });
        const methodLine = afterNext.line - 1;
        const methodCharacter = afterNext.column - 1;
        const modifiers: SemanticTokenModifier[] = ['defaultLibrary'];
        result.push({
          line: methodLine,
          character: methodCharacter,
          length: afterNext.value.length,
          tokenType: 'method',
          modifiers,
        });
        index += 2;
        continue;
      }
    }
    if (BUILTIN_NAMESPACES.has(token.value)) {
      result.push({ line, character, length, tokenType: 'namespace', modifiers: ['defaultLibrary'] });
      continue;
    }
    const kind = definitions.get(locationKey) ?? references.get(locationKey);
    const tokenType = kind ? typeForKind(kind) : null;
    if (!tokenType) continue;
    const modifiers: SemanticTokenModifier[] = [];
    if (definitions.has(locationKey)) modifiers.push('declaration', 'definition');
    if (kind === 'list') modifiers.push('readonly');
    result.push({ line, character, length, tokenType, modifiers });
  }
  result.sort((left, right) => {
    if (left.line !== right.line) return left.line - right.line;
    return left.character - right.character;
  });
  return result;
}

/** Encode absolute tokens in the VS Code delta format. */
export function encodeSemanticTokens(tokens: SemanticTokenData[]): number[] {
  const typeIndex = new Map<string, number>(SEMANTIC_TOKEN_TYPES.map((type, index) => [type, index]));
  const modifierIndex = new Map<string, number>(SEMANTIC_TOKEN_MODIFIERS.map((name, index) => [name, index]));
  const data: number[] = [];
  let previousLine = 0;
  let previousCharacter = 0;
  for (const token of tokens) {
    const deltaLine = token.line - previousLine;
    const deltaCharacter = deltaLine === 0 ? token.character - previousCharacter : token.character;
    let mask = 0;
    for (const modifier of token.modifiers) {
      const bit = modifierIndex.get(modifier);
      if (bit !== undefined) mask |= 1 << bit;
    }
    data.push(deltaLine, deltaCharacter, token.length, typeIndex.get(token.tokenType) ?? 0, mask);
    previousLine = token.line;
    previousCharacter = token.character;
  }
  return data;
}
