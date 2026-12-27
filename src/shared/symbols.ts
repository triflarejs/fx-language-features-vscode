/** Adapters over core project analysis: locations, hierarchy, references, rename. */
import type {
  ProjectAnalysis,
  ProjectInclude,
  SymbolDefinition,
  SymbolKind,
  SymbolReference,
} from '@triflarejs/fx-core';
import { tokenizeWithComments } from '@triflarejs/fx-core/language';
import type { Token } from '@triflarejs/fx-core/language';
import { coreSpanToRange } from './locations.ts';
import { dirnamePath, normalizePath } from './paths.ts';
import type { Position, Range, TextEditData } from './types.ts';

export interface BlockSpan {
  kind: 'sprite' | 'stage' | 'function';
  name: string;
  startLine: number;
  endLine: number;
  nameLine: number;
  nameColumn: number;
  openLine: number;
  closeLine: number;
}

function safeTokens(text: string, file = '<input>'): Token[] {
  try {
    return tokenizeWithComments(text, file).tokens;
  } catch {
    return [];
  }
}

function matchingClose(tokens: Token[], openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const value = tokens[index]?.value;
    if (value === '{') depth += 1;
    else if (value === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return tokens.length - 1;
}

/** Find sprite, stage, and function declaration spans from the core lexer. */
export function findBlocks(text: string, file = '<input>'): BlockSpan[] {
  const tokens = safeTokens(text, file);
  const blocks: BlockSpan[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.type !== 'ident') continue;
    if (token.value === 'sprite') {
      const nameToken = tokens[index + 1];
      if (!nameToken || nameToken.type !== 'string') continue;
      let open = index + 2;
      while (open < tokens.length && tokens[open]?.value !== '{') open += 1;
      if (open >= tokens.length) continue;
      const close = matchingClose(tokens, open);
      blocks.push({
        kind: 'sprite',
        name: nameToken.value,
        startLine: token.line,
        endLine: tokens[close]?.line ?? token.line,
        nameLine: nameToken.line,
        nameColumn: nameToken.column + 1,
        openLine: tokens[open]?.line ?? token.line,
        closeLine: tokens[close]?.line ?? token.line,
      });
    } else if (token.value === 'stage') {
      const next = tokens[index + 1];
      if (!next || next.value !== '{') continue;
      const close = matchingClose(tokens, index + 1);
      blocks.push({
        kind: 'stage',
        name: 'Stage',
        startLine: token.line,
        endLine: tokens[close]?.line ?? token.line,
        nameLine: token.line,
        nameColumn: token.column,
        openLine: next.line,
        closeLine: tokens[close]?.line ?? token.line,
      });
    } else if (token.value === 'function') {
      const nameToken = tokens[index + 1];
      if (!nameToken || nameToken.type !== 'ident') continue;
      let open = index + 2;
      while (open < tokens.length && tokens[open]?.value !== '{') open += 1;
      if (open >= tokens.length) continue;
      const close = matchingClose(tokens, open);
      blocks.push({
        kind: 'function',
        name: nameToken.value,
        startLine: token.line,
        endLine: tokens[close]?.line ?? token.line,
        nameLine: nameToken.line,
        nameColumn: nameToken.column,
        openLine: tokens[open]?.line ?? token.line,
        closeLine: tokens[close]?.line ?? token.line,
      });
    }
  }
  return blocks;
}

export function activeTargetAt(text: string, line: number, file = '<input>'): string {
  const blocks = findBlocks(text, file).filter((block) => block.kind === 'sprite');
  for (const block of blocks) {
    if (line >= block.startLine && line <= block.endLine) return block.name;
  }
  return 'Stage';
}

export function activeFunctionAt(text: string, line: number, file = '<input>'): string | null {
  const blocks = findBlocks(text, file).filter((block) => block.kind === 'function');
  let best: BlockSpan | null = null;
  for (const block of blocks) {
    if (line < block.startLine || line > block.endLine) continue;
    if (best === null || block.endLine - block.startLine < best.endLine - best.startLine) best = block;
  }
  return best?.name ?? null;
}

function lineTextAt(text: string, line: number): string {
  return text.split(/\r?\n/)[line - 1] ?? '';
}

function isWholeWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function findWholeWord(text: string, name: string, from = 0): number {
  if (name === '') return -1;
  let start = from;
  for (;;) {
    const index = text.indexOf(name, start);
    if (index < 0) return -1;
    const before = text[index - 1];
    const after = text[index + name.length];
    if (!isWholeWordChar(before) && !isWholeWordChar(after)) return index;
    start = index + 1;
  }
}

function findDefinitionLocation(
  symbol: SymbolDefinition,
  fileTexts: ReadonlyMap<string, string>,
): { file: string; line: number; column: number; endLine: number; endColumn: number } | null {
  if (symbol.kind === 'sprite') {
    for (const [file, text] of fileTexts) {
      const blocks = findBlocks(text, file).filter((block) => block.kind === 'sprite' && block.name === symbol.name);
      const block = blocks[0];
      if (block) {
        return {
          file,
          line: block.nameLine,
          column: block.nameColumn,
          endLine: block.nameLine,
          endColumn: block.nameColumn + block.name.length,
        };
      }
    }
    return null;
  }
  if (symbol.kind === 'stage') {
    for (const [file, text] of fileTexts) {
      const block = findBlocks(text, file).find((item) => item.kind === 'stage');
      if (block) {
        return {
          file,
          line: block.startLine,
          column: block.nameColumn,
          endLine: block.nameLine,
          endColumn: block.nameColumn + 5,
        };
      }
    }
    return null;
  }
  return null;
}

/** Clone an analysis and correct declaration locations that point at keywords. */
export function normalizeAnalysis(analysis: ProjectAnalysis, fileTexts: ReadonlyMap<string, string>): ProjectAnalysis {
  const symbols: SymbolDefinition[] = analysis.symbols.map((symbol) => {
    const targetLocation =
      symbol.file === '<input>' || !fileTexts.has(symbol.file) ? findDefinitionLocation(symbol, fileTexts) : null;
    if (targetLocation) {
      return { ...symbol, ...targetLocation };
    }
    const text = fileTexts.get(symbol.file);
    if (!text) return symbol;
    const line = typeof symbol.line === 'number' && symbol.line > 0 ? symbol.line : 1;
    const lineText = lineTextAt(text, line);
    const startIndex = Math.max(0, (symbol.column ?? 1) - 1);
    const current = text.slice(
      offsetFromLineColumn(text, line, symbol.column ?? 1),
      offsetFromLineColumn(text, line, symbol.endColumn ?? (symbol.column ?? 1) + symbol.name.length),
    );
    if (current === symbol.name) return symbol;
    let foundIndex: number;
    if (symbol.kind === 'test') {
      foundIndex = lineText.indexOf(symbol.name);
    } else {
      foundIndex = findWholeWord(lineText, symbol.name, startIndex);
      if (foundIndex < 0) foundIndex = findWholeWord(lineText, symbol.name, 0);
    }
    if (foundIndex < 0) {
      // Parameters may wrap onto a following line.
      const lines = text.split(/\r?\n/);
      for (let probe = line; probe < Math.min(lines.length, line + 4); probe += 1) {
        const candidateLine = lines[probe] ?? '';
        const candidateIndex = findWholeWord(candidateLine, symbol.name, 0);
        if (candidateIndex >= 0) {
          return {
            ...symbol,
            line: probe + 1,
            column: candidateIndex + 1,
            endLine: probe + 1,
            endColumn: candidateIndex + 1 + symbol.name.length,
          };
        }
      }
      return symbol;
    }
    return {
      ...symbol,
      line,
      column: foundIndex + 1,
      endLine: line,
      endColumn: foundIndex + 1 + symbol.name.length,
    };
  });
  const byName: Record<string, SymbolDefinition[]> = {};
  for (const symbol of symbols) {
    (byName[symbol.name] ??= []).push(symbol);
  }
  return { ...analysis, symbols, byName };
}

export function offsetFromLineColumn(text: string, line: number, column: number): number {
  const lines = text.split(/\r?\n/);
  let offset = 0;
  const targetLine = Math.max(0, Math.min(lines.length - 1, line - 1));
  for (let index = 0; index < targetLine; index += 1) offset += (lines[index]?.length ?? 0) + 1;
  return Math.min(text.length, offset + Math.max(0, column - 1));
}

function spanContains(
  location: { file?: string; line?: number; column?: number; endLine?: number; endColumn?: number },
  file: string,
  line: number,
  column: number,
): boolean {
  if (location.file !== file) return false;
  if (location.line !== line) {
    if (!(typeof location.line === 'number' && typeof location.endLine === 'number')) return false;
    if (line < location.line || line > location.endLine) return false;
  }
  const startColumn = location.line === line ? (location.column ?? 1) : 1;
  const endColumn = (location.endLine ?? location.line) === line ? (location.endColumn ?? 1) : Number.MAX_SAFE_INTEGER;
  return column >= startColumn && column <= endColumn;
}

export interface SymbolHit {
  definition: SymbolDefinition;
  reference: SymbolReference | null;
}

export function symbolHitAt(analysis: ProjectAnalysis, file: string, position: Position): SymbolHit | null {
  const line = position.line + 1;
  const column = position.character + 1;
  for (const reference of analysis.references) {
    if (!reference.resolved || !reference.symbolId) continue;
    if (!spanContains(reference, file, line, column)) continue;
    const definition = analysis.symbols.find((symbol) => symbol.id === reference.symbolId);
    if (definition) return { definition, reference };
  }
  for (const definition of analysis.symbols) {
    if (definition.kind === 'test') continue;
    if (!spanContains(definition, file, line, column)) continue;
    return { definition, reference: null };
  }
  for (const definition of analysis.symbols) {
    if (definition.kind !== 'test') continue;
    if (!spanContains(definition, file, line, column)) continue;
    return { definition, reference: null };
  }
  return null;
}

export function definitionById(analysis: ProjectAnalysis, id: string): SymbolDefinition | null {
  return analysis.symbols.find((symbol) => symbol.id === id) ?? null;
}

export function referencesFor(analysis: ProjectAnalysis, definition: SymbolDefinition): SymbolReference[] {
  return analysis.references.filter((reference) => reference.symbolId === definition.id && reference.resolved);
}

export function docCommentAbove(text: string, line: number): string | null {
  const lines = text.split(/\r?\n/);
  const collected: string[] = [];
  let index = line - 2;
  while (index >= 0) {
    const trimmed = (lines[index] ?? '').trim();
    if (trimmed.startsWith('//')) {
      collected.unshift(trimmed.replace(/^\/\/\s?/u, ''));
      index -= 1;
      continue;
    }
    if (trimmed.endsWith('*/')) {
      const block: string[] = [];
      const closingIndex = index;
      let blockIndex = index;
      let currentLine = trimmed;
      while (blockIndex >= 0) {
        const open = currentLine.indexOf('/*');
        if (open >= 0) {
          let content = currentLine.slice(open + 2).replace(/^\*+/u, '');
          if (blockIndex === closingIndex) content = content.replace(/\*\/$/u, '');
          content = content.replace(/^\*\s?/u, '').trim();
          if (content !== '') block.unshift(content);
          break;
        }
        let content = currentLine;
        if (blockIndex === closingIndex) content = content.replace(/\*\/$/u, '');
        content = content.replace(/^\*\s?/u, '').trim();
        if (content !== '') block.unshift(content);
        blockIndex -= 1;
        if (blockIndex < 0) break;
        currentLine = (lines[blockIndex] ?? '').trim();
      }
      collected.unshift(...block);
      break;
    }
    break;
  }
  const result = collected.join('\n').trim();
  return result === '' ? null : result;
}

export interface SymbolSourceMap {
  files: ReadonlyMap<string, string>;
}

export function hoverMarkdownForSymbol(definition: SymbolDefinition, files: ReadonlyMap<string, string>): string {
  const detail = definition.detail ? ` ${definition.detail}` : '';
  const lines: string[] = [`**${definition.name}** — ${definition.kind}${detail ? ` \`${detail.trim()}\`` : ''}`];
  const where: string[] = [];
  if (definition.scope === 'global') where.push('global');
  else if (definition.scope === 'target' && definition.target) where.push(`in ${definition.target}`);
  else if (definition.scope === 'function' && definition.container) where.push(`in ${definition.container}`);
  else if (definition.scope === 'file') where.push('test helper');
  if (where.length > 0) lines.push(`Scope: ${where.join(' ')}`);
  if (definition.target && definition.scope !== 'global') lines.push(`Target: ${definition.target}`);
  const text = files.get(definition.file);
  if (text) {
    const comment = docCommentAbove(text, definition.line ?? 1);
    if (comment) lines.push('', comment);
  }
  return lines.join('\n');
}

export type DocumentSymbolKindValue = 'object' | 'function' | 'variable' | 'constant' | 'array' | 'string' | 'module';

export interface DocumentSymbolData {
  name: string;
  detail?: string;
  kind: DocumentSymbolKindValue;
  range: Range;
  selectionRange: Range;
  children: DocumentSymbolData[];
}

function rangeForSpan(file: string, line: number, column: number, endLine: number, endColumn: number): Range {
  return (
    coreSpanToRange({ line, column, endLine, endColumn }) ?? {
      start: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
      end: { line: Math.max(0, line - 1), character: Math.max(0, column) },
    }
  );
}

function symbolDetail(symbol: SymbolDefinition): string | undefined {
  if (symbol.detail) return symbol.detail;
  if (symbol.kind === 'sprite' || symbol.kind === 'stage') return symbol.kind;
  if (symbol.detail === null) return undefined;
  return undefined;
}

function toDocumentSymbol(symbol: SymbolDefinition, children: DocumentSymbolData[] = []): DocumentSymbolData {
  const startLine = symbol.line ?? 1;
  const endLine = symbol.endLine ?? startLine;
  const startColumn = symbol.column ?? 1;
  const endColumn = symbol.endColumn ?? startColumn + Math.max(1, symbol.name.length);
  const selectionRange = rangeForSpan(symbol.file, startLine, startColumn, endLine, endColumn);
  const kind: DocumentSymbolKindValue =
    symbol.kind === 'sprite' || symbol.kind === 'stage'
      ? 'object'
      : symbol.kind === 'function' || symbol.kind === 'test'
        ? 'function'
        : symbol.kind === 'list'
          ? 'array'
          : 'variable';
  const item: DocumentSymbolData = {
    name: symbol.kind === 'stage' ? 'Stage' : symbol.name,
    kind,
    range: selectionRange,
    selectionRange,
    children,
  };
  const detail = symbolDetail(symbol);
  if (detail !== undefined) item.detail = detail;
  return item;
}

export function documentSymbolsFor(analysis: ProjectAnalysis, file: string, text: string): DocumentSymbolData[] {
  const blocks = findBlocks(text, file);
  const fileSymbols = analysis.symbols.filter((symbol) => symbol.file === file);
  const rootSymbols: DocumentSymbolData[] = [];
  const targetNames = new Set<string>();

  for (const block of blocks) {
    if (block.kind === 'sprite') targetNames.add(block.name);
  }
  for (const symbol of fileSymbols) {
    if (symbol.kind === 'sprite') targetNames.add(symbol.name);
    if (symbol.target && symbol.target !== 'Stage') targetNames.add(symbol.target);
  }

  const hasStageSymbols = fileSymbols.some(
    (symbol) => (symbol.target === 'Stage' || symbol.scope === 'global') && symbol.kind !== 'test',
  );
  const stageBlock = blocks.find((block) => block.kind === 'stage');
  if (hasStageSymbols || stageBlock) targetNames.add('Stage');

  for (const targetName of targetNames) {
    const spriteBlock = blocks.find((block) => block.kind === 'sprite' && block.name === targetName);
    const stage = targetName === 'Stage' ? stageBlock : undefined;
    const targetSymbol = fileSymbols.find(
      (symbol) => symbol.kind === (targetName === 'Stage' ? 'stage' : 'sprite') && symbol.name === targetName,
    );
    const children: DocumentSymbolData[] = [];
    const targetItems = fileSymbols.filter(
      (symbol) =>
        symbol !== targetSymbol &&
        symbol.kind !== 'test' &&
        symbol.kind !== 'sprite' &&
        symbol.kind !== 'stage' &&
        symbol.target === targetName &&
        (symbol.scope === 'target' || symbol.scope === 'global' || symbol.scope === 'function'),
    );
    const variables = targetItems.filter((symbol) => symbol.kind === 'variable' || symbol.kind === 'list');
    const functions = targetItems.filter((symbol) => symbol.kind === 'function');
    for (const variable of variables) children.push(toDocumentSymbol(variable));
    for (const fn of functions) {
      const params = targetItems
        .filter((symbol) => symbol.kind === 'parameter' && symbol.container === fn.name)
        .map((symbol) => toDocumentSymbol(symbol));
      children.push(toDocumentSymbol(fn, params));
    }
    if (spriteBlock) {
      const blockRange = rangeForSpan(file, spriteBlock.startLine, spriteBlock.nameColumn - 1, spriteBlock.endLine, 1);
      const selectionRange = rangeForSpan(
        file,
        spriteBlock.nameLine,
        spriteBlock.nameColumn,
        spriteBlock.nameLine,
        spriteBlock.nameColumn + spriteBlock.name.length,
      );
      rootSymbols.push({
        name: spriteBlock.name,
        kind: 'object',
        detail: 'sprite',
        range: blockRange,
        selectionRange,
        children,
      });
    } else if (stage) {
      const blockRange = rangeForSpan(file, stage.startLine, 1, stage.endLine, 1);
      const selectionRange = rangeForSpan(file, stage.startLine, 1, stage.startLine, 6);
      rootSymbols.push({
        name: 'Stage',
        kind: 'object',
        detail: 'stage',
        range: blockRange,
        selectionRange,
        children,
      });
    } else if (targetName === 'Stage') {
      const lastLine = Math.max(1, text.split(/\r?\n/).length);
      const range = rangeForSpan(file, 1, 1, lastLine, 1);
      const selectionRange = rangeForSpan(file, 1, 1, 1, 2);
      rootSymbols.push({
        name: 'Stage',
        kind: 'object',
        detail: 'stage',
        range,
        selectionRange,
        children,
      });
    } else if (targetSymbol) {
      rootSymbols.push(toDocumentSymbol(targetSymbol, children));
    } else {
      rootSymbols.push({
        name: targetName,
        kind: 'object',
        detail: 'sprite',
        range: rangeForSpan(file, 1, 1, 1, 1 + targetName.length),
        selectionRange: rangeForSpan(file, 1, 1, 1, 1 + targetName.length),
        children,
      });
    }
  }

  for (const symbol of fileSymbols) {
    if (symbol.kind === 'test') rootSymbols.push(toDocumentSymbol(symbol));
    if (symbol.scope === 'file' && symbol.kind !== 'test') rootSymbols.push(toDocumentSymbol(symbol));
  }
  const seenFunctions = new Set(
    fileSymbols.filter((symbol) => symbol.kind === 'function').map((symbol) => `${symbol.line}:${symbol.name}`),
  );
  for (const block of blocks) {
    if (block.kind !== 'function') continue;
    if (seenFunctions.has(`${block.nameLine}:${block.name}`)) continue;
    const range = rangeForSpan(
      file,
      block.nameLine,
      block.nameColumn,
      block.nameLine,
      block.nameColumn + block.name.length,
    );
    const children = fileSymbols
      .filter(
        (symbol) => symbol.kind === 'parameter' && symbol.container === block.name && symbol.line === block.nameLine,
      )
      .map((symbol) => toDocumentSymbol(symbol));
    rootSymbols.push({
      name: block.name,
      kind: 'function',
      detail: 'function',
      range,
      selectionRange: range,
      children,
    });
  }
  return rootSymbols;
}

export interface WorkspaceSymbolData {
  name: string;
  kind: SymbolKind;
  detail?: string;
  file: string;
  range: Range;
  container?: string | null;
}

export function workspaceSymbolsFrom(analysis: ProjectAnalysis): WorkspaceSymbolData[] {
  const result: WorkspaceSymbolData[] = [];
  for (const symbol of analysis.symbols) {
    if (symbol.kind === 'stage' || symbol.kind === 'parameter') continue;
    const range = coreSpanToRange({
      line: symbol.line,
      column: symbol.column,
      endLine: symbol.endLine,
      endColumn: symbol.endColumn,
    });
    if (!range || !symbol.file || symbol.file === '<input>') continue;
    const item: WorkspaceSymbolData = {
      name: symbol.name,
      kind: symbol.kind,
      file: symbol.file,
      range,
    };
    if (symbol.detail) item.detail = symbol.detail;
    if (symbol.container) item.container = symbol.container;
    result.push(item);
  }
  return result;
}

export interface VisibleSymbol {
  definition: SymbolDefinition;
  kind: SymbolKind;
  local: boolean;
  detail: string | null;
}

export function visibleSymbols(
  analysis: ProjectAnalysis,
  file: string,
  line: number,
  fileText: string,
): VisibleSymbol[] {
  const target = activeTargetAt(fileText, line, file);
  const container = activeFunctionAt(fileText, line, file);
  const result: VisibleSymbol[] = [];
  const seen = new Set<string>();
  for (const symbol of analysis.symbols) {
    if (symbol.kind === 'sprite' || symbol.kind === 'stage' || symbol.kind === 'test') continue;
    let visible = false;
    let local = false;
    if (symbol.scope === 'file') {
      visible = symbol.file === file;
    } else if (symbol.scope === 'global') {
      visible = true;
    } else if (symbol.scope === 'target') {
      visible = symbol.target === target || symbol.target === null;
      local = visible;
    } else if (symbol.scope === 'function') {
      if (symbol.kind === 'parameter') {
        visible = symbol.container === container && (symbol.target === target || symbol.target === null);
        local = visible;
      } else {
        visible = symbol.container === container && (symbol.target === target || symbol.target === null);
        local = visible;
      }
    }
    if (!visible) continue;
    if (seen.has(symbol.id)) continue;
    seen.add(symbol.id);
    result.push({ definition: symbol, kind: symbol.kind, local, detail: symbol.detail ?? null });
  }
  return result;
}

const RESERVED_WORDS: ReadonlySet<string> = new Set([
  'stage',
  'sprite',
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
  'true',
  'false',
  'null',
  'and',
  'or',
]);

export function isValidIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !RESERVED_WORDS.has(name);
}

export interface RenameEdit {
  file: string;
  range: Range;
  newText: string;
}

export interface RenamePlan {
  oldName: string;
  newName: string;
  range: Range;
  placeholder: string;
  edits: RenameEdit[];
}

export type RenameResult = { ok: true; plan: RenamePlan } | { ok: false; error: string };

function isTargetLevel(symbol: SymbolDefinition): boolean {
  return symbol.scope === 'global' || symbol.scope === 'target';
}

export function planRename(
  analysis: ProjectAnalysis,
  file: string,
  position: Position,
  newNameInput: string,
): RenameResult {
  const newName = newNameInput.trim();
  const hit = symbolHitAt(analysis, file, position);
  if (!hit) return { ok: false, error: 'No Fx symbol at this position.' };
  const definition = hit.definition;
  if (definition.kind === 'sprite' || definition.kind === 'stage') {
    return { ok: false, error: 'Sprite and stage rename is not supported in this version.' };
  }
  if (definition.kind === 'test') {
    return { ok: false, error: 'Test names are strings, not indexed symbols.' };
  }
  if (!isValidIdentifier(newName)) {
    return { ok: false, error: `"${newName}" is not a valid Fx identifier.` };
  }
  if (newName === definition.name) {
    const selectionRange = coreSpanToRange({
      line: definition.line,
      column: definition.column,
      endLine: definition.endLine,
      endColumn: definition.endColumn,
    }) ?? {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 1 },
    };
    return {
      ok: true,
      plan: { oldName: definition.name, newName, range: selectionRange, placeholder: definition.name, edits: [] },
    };
  }
  const collision = analysis.symbols.find((symbol) => {
    if (symbol.id === definition.id || symbol.name !== newName) return false;
    if (symbol.kind === 'sprite' || symbol.kind === 'stage' || symbol.kind === 'test') return false;
    if (definition.scope === 'file' || symbol.scope === 'file') {
      return symbol.scope === definition.scope && symbol.file === definition.file;
    }
    if (isTargetLevel(definition) && isTargetLevel(symbol)) {
      return symbol.target === definition.target;
    }
    if (definition.scope === 'function' && symbol.scope === 'function') {
      return symbol.target === definition.target && symbol.container === definition.container;
    }
    return (
      symbol.scope === definition.scope &&
      symbol.target === definition.target &&
      symbol.container === definition.container
    );
  });
  if (collision) {
    return { ok: false, error: `"${newName}" already exists in this scope.` };
  }
  const edits: RenameEdit[] = [];
  const seen = new Set<string>();
  const addEdit = (
    filePath: string,
    location: { line?: number; column?: number; endLine?: number; endColumn?: number },
  ) => {
    const range = coreSpanToRange(location);
    if (!range) return;
    const key = `${filePath}:${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
    if (seen.has(key)) return;
    seen.add(key);
    edits.push({ file: filePath, range, newText: newName });
  };
  addEdit(definition.file, definition);
  for (const reference of referencesFor(analysis, definition)) addEdit(reference.file, reference);
  edits.sort((left, right) => {
    if (left.file !== right.file) return left.file.localeCompare(right.file);
    if (left.range.start.line !== right.range.start.line) return left.range.start.line - right.range.start.line;
    return left.range.start.character - right.range.start.character;
  });
  const range = coreSpanToRange({
    line: definition.line,
    column: definition.column,
    endLine: definition.endLine,
    endColumn: definition.endColumn,
  }) ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
  return { ok: true, plan: { oldName: definition.name, newName, range, placeholder: definition.name, edits } };
}

export interface IncludeHit {
  include: ProjectInclude;
  range: Range;
  candidates: string[];
}

export function includeAt(
  analysis: ProjectAnalysis,
  file: string,
  text: string,
  position: Position,
): IncludeHit | null {
  const line = position.line + 1;
  const lineText = lineTextAt(text, line);
  for (const include of analysis.includes) {
    if (include.file !== file || include.line !== line) continue;
    // Prefer the quoted occurrence of the include path on the line.
    let index = lineText.indexOf(`"${include.path}"`);
    let quoteOffset = 1;
    if (index < 0) {
      index = lineText.indexOf(`'${include.path}'`);
      quoteOffset = 1;
    }
    if (index < 0) {
      index = lineText.indexOf(include.path);
      quoteOffset = 0;
    }
    if (index < 0) continue;
    const startColumn = index + quoteOffset;
    const startCharacter = startColumn;
    const endCharacter = startCharacter + include.path.length;
    const cursor = position.character;
    if (cursor < startCharacter || cursor > endCharacter) {
      // Also accept the whole line around the include declaration.
      if (!(position.character >= Math.max(0, include.column - 1) && position.character <= lineText.length)) continue;
    }
    const range: Range = {
      start: { line: line - 1, character: startCharacter },
      end: { line: line - 1, character: endCharacter },
    };
    const relative = include.path.replace(/\\/g, '/');
    const candidates = [normalizePath(`${dirnamePath(include.file)}/${relative}`), normalizePath(relative)];
    return { include, range, candidates: candidates.map((item) => item.replace(/^\/+/, '')) };
  }
  return null;
}

export function resolveIncludeFile(hit: IncludeHit, exists: (path: string) => boolean): string | null {
  for (const candidate of hit.candidates) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

export function symbolRange(definition: SymbolDefinition): Range | null {
  return coreSpanToRange({
    line: definition.line,
    column: definition.column,
    endLine: definition.endLine,
    endColumn: definition.endColumn,
  });
}

export function editForRange(file: string, range: Range, newText: string): TextEditData & { file: string } {
  return { file, range, newText };
}
