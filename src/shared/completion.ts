/** Completion context detection, ranking, and suggestion generation. */
import type { CatalogEntry, ProjectAnalysis } from '@triflarejs/fx-core';
import { CATALOG } from '@triflarejs/fx-core/language';
import { callInputs, callSnippet, catalogCategories, catalogEntry, menuValues } from './catalog.ts';
import { offsetAt } from './locations.ts';
import { visibleSymbols } from './symbols.ts';
import type { Position } from './types.ts';

export type CompletionKind =
  'keyword' | 'variable' | 'list' | 'function' | 'parameter' | 'namespace' | 'method' | 'snippet' | 'value';

export interface CompletionContext {
  kind: 'member' | 'callArg' | 'identifier' | 'none';
  start: number;
  end: number;
  prefix: string;
  object?: string;
  callName?: string;
  argumentIndex?: number;
  quote?: string;
}

export interface CompletionItemData {
  label: string;
  kind: CompletionKind;
  detail?: string;
  documentation?: string;
  insertText?: string;
  filterText?: string;
  isSnippet?: boolean;
  sortText?: string;
  rangeStart: number;
  rangeEnd: number;
}

const KEYWORDS = [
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
];

const VALUE_SNIPPETS: Array<{
  label: string;
  filterText: string;
  detail: string;
  snippet: string;
  documentation?: string;
}> = [
  { label: 'stage (snippet)', filterText: 'stage', detail: 'stage block', snippet: 'stage {\n    $0\n}' },
  {
    label: 'sprite (snippet)',
    filterText: 'sprite',
    detail: 'sprite block',
    snippet: 'sprite "${1:Name}" {\n    $0\n}',
  },
  {
    label: 'when greenFlag (snippet)',
    filterText: 'when',
    detail: 'event hat',
    snippet: 'when greenFlag {\n    $0\n}',
  },
  {
    label: 'when keyPressed (snippet)',
    filterText: 'when',
    detail: 'event hat',
    snippet: 'when keyPressed("${1:space}") {\n    $0\n}',
  },
  {
    label: 'when broadcast (snippet)',
    filterText: 'when',
    detail: 'event hat',
    snippet: 'when broadcast("${1:name}") {\n    $0\n}',
  },
  {
    label: 'when spriteClicked (snippet)',
    filterText: 'when',
    detail: 'event hat',
    snippet: 'when spriteClicked {\n    $0\n}',
  },
  {
    label: 'when cloneStart (snippet)',
    filterText: 'when',
    detail: 'event hat',
    snippet: 'when cloneStart {\n    $0\n}',
  },
  {
    label: 'function (snippet)',
    filterText: 'function',
    detail: 'function',
    snippet: 'function ${1:name}(${2}) {\n    $0\n}',
  },
  {
    label: 'returning function (snippet)',
    filterText: 'returning',
    detail: 'returning function',
    snippet: 'returning function ${1:name}(${2}) {\n    return $0;\n}',
  },
  {
    label: 'warp function (snippet)',
    filterText: 'warp',
    detail: 'warp function',
    snippet: 'warp function ${1:name}(${2}) {\n    $0\n}',
  },
  { label: 'let (snippet)', filterText: 'let', detail: 'variable declaration', snippet: 'let ${1:name} = ${2:0};$0' },
  { label: 'list (snippet)', filterText: 'list', detail: 'list declaration', snippet: 'list ${1:name} = [];$0' },
  { label: 'if (snippet)', filterText: 'if', detail: 'if block', snippet: 'if (${1:condition}) {\n    $0\n}' },
  { label: 'else (snippet)', filterText: 'else', detail: 'else block', snippet: 'else {\n    $0\n}' },
  {
    label: 'while (snippet)',
    filterText: 'while',
    detail: 'while loop',
    snippet: 'while (${1:condition}) {\n    $0\n}',
  },
  {
    label: 'repeat (snippet)',
    filterText: 'repeat',
    detail: 'repeat loop',
    snippet: 'repeat (${1:times}) {\n    $0\n}',
  },
  { label: 'test (snippet)', filterText: 'test', detail: 'test block', snippet: 'test "${1:name}" {\n    $0\n}' },
  {
    label: 'test with seed (snippet)',
    filterText: 'testseed',
    detail: 'test block with seed',
    snippet: 'test "${1:name}" with seed ${2:42} {\n    $0\n}',
  },
  {
    label: 'match (snippet)',
    filterText: 'match',
    detail: 'match block',
    snippet: 'match ${1:value} {\n    case ${2:label} {\n        $0\n    }\n}',
  },
  { label: 'defer (snippet)', filterText: 'defer', detail: 'deferred cleanup', snippet: 'defer {\n    $0\n}' },
  {
    label: 'fake (snippet)',
    filterText: 'fake',
    detail: 'test fake declaration',
    snippet: 'fake ${1:Cat.greet}(${2:args}) returns ${3:0};$0',
  },
  { label: 'expect (snippet)', filterText: 'expect', detail: 'test expectation', snippet: 'expect ${1:condition};$0' },
  { label: 'include (snippet)', filterText: 'include', detail: 'include file', snippet: 'include "${1:path}";$0' },
];

const STATE_MEMBERS: Array<{ label: string; snippet: string; documentation: string }> = [
  {
    label: 'variable',
    snippet: 'variable("${1:name}")',
    documentation: 'The current value of a variable, local or global.',
  },
  { label: 'list', snippet: 'list("${1:name}")', documentation: 'A list query with .length, .items, or .itemAt(i).' },
  {
    label: 'sprite',
    snippet: 'sprite("${1:name}")',
    documentation: 'A sprite query: x, y, direction, visible, size, costume.',
  },
  {
    label: 'broadcasted',
    snippet: 'broadcasted("${1:name}")',
    documentation: 'True when this test sent that broadcast.',
  },
  { label: 'errors', snippet: 'errors()', documentation: 'Runtime errors captured by this test.' },
  { label: 'ticks', snippet: 'ticks()', documentation: 'Frames stepped so far.' },
  {
    label: 'calls',
    snippet: 'calls("${1:name}")',
    documentation: 'Recorded argument arrays for a test fake.',
  },
  {
    label: 'callCount',
    snippet: 'callCount("${1:name}")',
    documentation: 'Number of calls recorded for a test fake.',
  },
];

const GENERATE_MEMBERS: Array<{ label: string; snippet: string; documentation: string }> = [
  {
    label: 'integer',
    snippet: 'integer(${1:min}, ${2:max})',
    documentation: 'Deterministic integer in the inclusive range.',
  },
  {
    label: 'number',
    snippet: 'number(${1:min}, ${2:max})',
    documentation: 'Deterministic floating-point number between min and max.',
  },
  {
    label: 'string',
    snippet: 'string(${1:minLength}, ${2:maxLength})',
    documentation: 'Deterministic string with an inclusive length range.',
  },
  { label: 'boolean', snippet: 'boolean()', documentation: 'Deterministic true or false value.' },
  { label: 'pick', snippet: 'pick(${1:values})', documentation: 'Deterministic item from a non-empty array.' },
];

const RUN_MEMBERS: Array<{ label: string; snippet: string; documentation: string }> = [
  { label: 'print', snippet: 'print(${1:text})', documentation: 'Print a line to the run output.' },
  { label: 'warn', snippet: 'warn(${1:text})', documentation: 'Print a warning. It does not fail the run.' },
  { label: 'error', snippet: 'error(${1:text})', documentation: 'Record an error and fail the run.' },
  {
    label: 'assert',
    snippet: 'assert(${1:condition}, ${2:message})',
    documentation: 'Fail the run when the condition is false.',
  },
  { label: 'prompt', snippet: 'prompt("${1:question}")', documentation: 'Ask for a line of input.' },
  { label: 'stop', snippet: 'stop()', documentation: 'Stop the run.' },
];

const TEST_ACTIONS: Array<{ label: string; snippet: string; documentation: string }> = [
  { label: 'reset', snippet: 'reset();$0', documentation: 'Restore the project to its initial state.' },
  { label: 'start', snippet: 'start();$0', documentation: 'Click the green flag.' },
  { label: 'step', snippet: 'step(${1:1});$0', documentation: 'Advance simulated project time.' },
  { label: 'keyDown', snippet: 'keyDown("${1:space}");$0', documentation: 'Hold a key down.' },
  { label: 'keyUp', snippet: 'keyUp("${1:space}");$0', documentation: 'Release a key.' },
  { label: 'click', snippet: 'click();$0', documentation: 'Click the stage and every sprite.' },
  { label: 'broadcast', snippet: 'broadcast("${1:name}");$0', documentation: 'Send a broadcast and continue.' },
  {
    label: 'broadcastAndWait',
    snippet: 'broadcastAndWait("${1:name}");$0',
    documentation: 'Send a broadcast and wait for receivers.',
  },
];

const STATE_QUERY_SNIPPETS: Array<{ label: string; snippet: string }> = [
  { label: 'state.variable', snippet: 'state.variable("${1:name}")' },
  { label: 'state.list', snippet: 'state.list("${1:name}")' },
  { label: 'state.sprite', snippet: 'state.sprite("${1:name}")' },
  { label: 'state.broadcasted', snippet: 'state.broadcasted("${1:name}")' },
  { label: 'state.errors', snippet: 'state.errors()' },
  { label: 'state.ticks', snippet: 'state.ticks()' },
  { label: 'state.calls', snippet: 'state.calls("${1:name}")' },
  { label: 'state.callCount', snippet: 'state.callCount("${1:name}")' },
];

const GENERATE_SNIPPETS: Array<{ label: string; snippet: string }> = [
  { label: 'generate.integer', snippet: 'generate.integer(${1:1}, ${2:10})' },
  { label: 'generate.number', snippet: 'generate.number(${1:0}, ${2:1})' },
  { label: 'generate.string', snippet: 'generate.string(${1:1}, ${2:8})' },
  { label: 'generate.boolean', snippet: 'generate.boolean()' },
  { label: 'generate.pick', snippet: 'generate.pick([${1:values}])' },
];

const RUN_SNIPPETS: Array<{ label: string; snippet: string }> = [
  { label: 'run.print', snippet: 'run.print(${1:text})' },
  { label: 'run.warn', snippet: 'run.warn(${1:text})' },
  { label: 'run.error', snippet: 'run.error(${1:text})' },
  { label: 'run.assert', snippet: 'run.assert(${1:condition}, ${2:message})' },
  { label: 'run.prompt', snippet: 'run.prompt("${1:question}")' },
  { label: 'run.stop', snippet: 'run.stop()' },
];

interface CodeState {
  quote: string | null;
  quoteStart: number;
  lineComment: boolean;
  blockComment: boolean;
}

function codeStateAt(text: string, offset: number): CodeState {
  let quote: string | null = null;
  let quoteStart = -1;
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
      if (ch === quote) {
        quote = null;
        quoteStart = -1;
      }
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
      quoteStart = index;
    }
  }
  return { quote, quoteStart, lineComment, blockComment };
}

function callBeforeString(text: string, quoteOffset: number): { callName: string; argumentIndex: number } | null {
  interface Delimiter {
    index: number;
    ch: string;
  }
  const stack: Delimiter[] = [];
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < quoteOffset; index += 1) {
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
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push({ index, ch });
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const expected = ch === ')' ? '(' : ch === ']' ? '[' : '{';
      if (stack.length > 0 && stack[stack.length - 1]?.ch === expected) stack.pop();
    }
  }
  for (let stackIndex = stack.length - 1; stackIndex >= 0; stackIndex -= 1) {
    const opener = stack[stackIndex];
    if (!opener || opener.ch !== '(') continue;
    const nameMatch = /([A-Za-z_$][\w$.]*)\s*$/.exec(text.slice(0, opener.index));
    if (!nameMatch) continue;
    const callName = nameMatch[1] ?? '';
    if (!catalogEntry(callName) && !callName.startsWith('state.') && !callName.startsWith('run.')) continue;
    // Count top-level commas between this parenthesis and the string.
    let depth = 0;
    let innerQuote: string | null = null;
    let innerLineComment = false;
    let innerBlockComment = false;
    let commas = 0;
    for (let probe = opener.index + 1; probe < quoteOffset; probe += 1) {
      const current = text[probe];
      const next = text[probe + 1];
      if (innerLineComment) {
        if (current === '\n') innerLineComment = false;
        continue;
      }
      if (innerBlockComment) {
        if (current === '*' && next === '/') {
          innerBlockComment = false;
          probe += 1;
        }
        continue;
      }
      if (innerQuote !== null) {
        if (current === '\\') probe += 1;
        else if (current === innerQuote) innerQuote = null;
        continue;
      }
      if (current === '/' && next === '/') {
        innerLineComment = true;
        probe += 1;
        continue;
      }
      if (current === '/' && next === '*') {
        innerBlockComment = true;
        probe += 1;
        continue;
      }
      if (current === '"' || current === "'") {
        innerQuote = current;
        continue;
      }
      if (current === '(' || current === '[' || current === '{') depth += 1;
      else if (current === ')' || current === ']' || current === '}') depth = Math.max(0, depth - 1);
      else if (current === ',' && depth === 0) commas += 1;
    }
    return { callName, argumentIndex: commas };
  }
  return null;
}

/** Detect the completion context at a document position. */
export function completionContext(text: string, position: Position): CompletionContext {
  const offset = offsetAt(text, position);
  const state = codeStateAt(text, offset);
  if (state.quote !== null) {
    const call = callBeforeString(text, state.quoteStart);
    if (call) {
      const start = state.quoteStart + 1;
      return {
        kind: 'callArg',
        start,
        end: offset,
        prefix: text.slice(start, offset),
        callName: call.callName,
        argumentIndex: call.argumentIndex,
        quote: state.quote,
      };
    }
    return { kind: 'none', start: offset, end: offset, prefix: '' };
  }
  if (state.lineComment || state.blockComment) {
    return { kind: 'none', start: offset, end: offset, prefix: '' };
  }
  const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const line = text.slice(lineStart, offset);
  const member = /([A-Za-z_$][\w$]*)\.([A-Za-z0-9_$]*)$/.exec(line);
  if (member) {
    const prefix = member[2] ?? '';
    return {
      kind: 'member',
      start: offset - prefix.length,
      end: offset,
      prefix,
      object: member[1] ?? '',
    };
  }
  const ident = /[A-Za-z_$][A-Za-z0-9_$]*$/.exec(line);
  if (ident) {
    const prefix = ident[0];
    return { kind: 'identifier', start: offset - prefix.length, end: offset, prefix };
  }
  return { kind: 'identifier', start: offset, end: offset, prefix: '' };
}

export interface CompletionOptions {
  analysis?: ProjectAnalysis | null;
  file?: string;
  fileText?: string;
  isTestFile?: boolean;
  isRunFile?: boolean;
  catalog?: Record<string, CatalogEntry>;
  limit?: number;
}

function catalogFromOptions(options: CompletionOptions): Record<string, CatalogEntry> {
  if (!options.catalog) return CATALOG;
  return { ...CATALOG, ...options.catalog };
}

function resolveEntry(name: string, options: CompletionOptions): CatalogEntry | null {
  if (options.catalog && options.catalog[name]) return options.catalog[name];
  return catalogEntry(name);
}

function fakeNames(fileText: string): string[] {
  const names = new Set<string>();
  for (const line of fileText.split(/\r?\n/u)) {
    const match = /^\s*fake\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/u.exec(line);
    if (match?.[1]) names.add(match[1]);
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}

function symbolNames(analysis: ProjectAnalysis | null | undefined, kinds: readonly string[]): string[] {
  if (!analysis) return [];
  const names = new Set<string>();
  for (const symbol of analysis.symbols) {
    if (kinds.includes(symbol.kind)) names.add(symbol.name);
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}

function buildMemberItems(context: CompletionContext, options: CompletionOptions): CompletionItemData[] {
  const object = context.object ?? '';
  const items: CompletionItemData[] = [];
  const base = { rangeStart: context.start, rangeEnd: context.end };
  if (object === 'state') {
    for (const member of STATE_MEMBERS) {
      items.push({
        ...base,
        label: member.label,
        kind: 'method',
        detail: 'state query',
        documentation: member.documentation,
        insertText: member.snippet,
        isSnippet: true,
      });
    }
    return items;
  }
  if (object === 'run') {
    for (const member of RUN_MEMBERS) {
      items.push({
        ...base,
        label: member.label,
        kind: 'method',
        detail: 'run command',
        documentation: member.documentation,
        insertText: member.snippet,
        isSnippet: true,
      });
    }
    return items;
  }
  if (object === 'generate') {
    for (const member of GENERATE_MEMBERS) {
      items.push({
        ...base,
        label: member.label,
        kind: 'method',
        detail: 'test generator',
        documentation: member.documentation,
        insertText: member.snippet,
        isSnippet: true,
      });
    }
    return items;
  }
  const catalog = catalogFromOptions(options);
  const blocks = Object.entries(catalog)
    .filter(([name]) => name.startsWith(`${object}.`))
    .map(([name, entry]) => ({ name, rest: name.slice(object.length + 1), entry }))
    .sort((left, right) => left.rest.localeCompare(right.rest));
  for (const block of blocks) {
    const kind = String(block.entry.kind ?? 'command');
    const statement = kind === 'command';
    items.push({
      ...base,
      label: block.rest,
      kind: kind === 'reporter' || kind === 'boolean' ? 'function' : 'method',
      detail: `${kind}${block.entry.opcode ? ` • ${String(block.entry.opcode)}` : ''}`,
      insertText: callSnippet(block.rest, block.entry, { statement }),
      isSnippet: true,
      filterText: block.rest,
    });
  }
  return items;
}

function buildCallArgItems(context: CompletionContext, options: CompletionOptions): CompletionItemData[] {
  const base = { rangeStart: context.start, rangeEnd: context.end };
  const callName = context.callName ?? '';
  const items: CompletionItemData[] = [];
  const addValue = (value: string, detail: string) => {
    if (items.some((item) => item.label === value)) return;
    items.push({ ...base, label: value, kind: 'value', detail, insertText: value });
  };
  if (callName === 'state.variable') {
    for (const name of symbolNames(options.analysis, ['variable'])) addValue(name, 'variable');
    for (const name of symbolNames(options.analysis, ['list'])) addValue(name, 'list');
    return items;
  }
  if (callName === 'state.list') {
    for (const name of symbolNames(options.analysis, ['list'])) addValue(name, 'list');
    return items;
  }
  if (callName === 'state.sprite') {
    for (const name of symbolNames(options.analysis, ['sprite'])) addValue(name, 'sprite');
    return items;
  }
  if (callName === 'state.calls' || callName === 'state.callCount') {
    for (const name of fakeNames(options.fileText ?? '')) addValue(name, 'fake');
    return items;
  }
  const entry = resolveEntry(callName, options);
  if (!entry) return items;
  const inputs = callInputs(entry);
  const input = inputs[context.argumentIndex ?? 0];
  if (!input) return items;
  if (input.menu) {
    for (const value of menuValues(input.menu, input.defaultValue)) addValue(value, `${input.menu} menu value`);
    if (
      input.menu.includes('goto') ||
      input.menu.includes('pointtowards') ||
      input.menu.includes('touchingobject') ||
      input.menu.includes('distance') ||
      input.menu.includes('clone')
    ) {
      for (const name of symbolNames(options.analysis, ['sprite'])) addValue(name, 'sprite');
    }
  }
  return items;
}

function buildIdentifierItems(context: CompletionContext, options: CompletionOptions): CompletionItemData[] {
  const base = { rangeStart: context.start, rangeEnd: context.end };
  const items: CompletionItemData[] = [];
  for (const keyword of KEYWORDS) {
    items.push({ ...base, label: keyword, kind: 'keyword', detail: 'keyword', insertText: keyword });
  }
  for (const snippet of VALUE_SNIPPETS) {
    items.push({
      ...base,
      label: snippet.label,
      filterText: snippet.filterText,
      kind: 'snippet',
      detail: snippet.detail,
      insertText: snippet.snippet,
      isSnippet: true,
    });
  }
  const fileText = options.fileText ?? '';
  // Determine the active line from the context start offset without importing location helpers.
  const lineIndex = (fileText.slice(0, context.start).match(/\n/g) ?? []).length + 1;
  if (options.analysis && options.file) {
    const visible = visibleSymbols(options.analysis, options.file, lineIndex, fileText);
    for (const item of visible) {
      const def = item.definition;
      const kind: CompletionKind =
        def.kind === 'function'
          ? 'function'
          : def.kind === 'parameter'
            ? 'parameter'
            : def.kind === 'list'
              ? 'list'
              : 'variable';
      const detailParts: string[] = [def.kind];
      if (def.detail) detailParts.push(def.detail);
      if (item.local) detailParts.push(def.kind === 'parameter' ? 'parameter' : 'local');
      if (def.scope === 'file') detailParts.push('test helper');
      items.push({
        ...base,
        label: def.name,
        kind,
        detail: detailParts.join(' • '),
        insertText: def.name,
        filterText: def.name,
        sortText: item.local ? `0_${def.name}` : `1_${def.name}`,
      });
    }
  }
  if (options.isTestFile) {
    for (const action of TEST_ACTIONS) {
      items.push({
        ...base,
        label: `${action.label}()`,
        filterText: action.label,
        kind: 'function',
        detail: 'test action',
        documentation: action.documentation,
        insertText: action.snippet,
        isSnippet: true,
      });
    }
    for (const query of STATE_QUERY_SNIPPETS) {
      items.push({
        ...base,
        label: query.label,
        filterText: query.label,
        kind: 'function',
        detail: 'state query',
        insertText: query.snippet,
        isSnippet: true,
      });
    }
    for (const snippet of GENERATE_SNIPPETS) {
      items.push({
        ...base,
        label: snippet.label,
        filterText: snippet.label,
        kind: 'function',
        detail: 'test generator',
        insertText: snippet.snippet,
        isSnippet: true,
      });
    }
    items.push({
      ...base,
      label: 'generate',
      filterText: 'generate',
      kind: 'namespace',
      detail: 'test generator',
      insertText: 'generate.',
    });
    items.push({
      ...base,
      label: 'expect',
      kind: 'keyword',
      detail: 'test expectation',
      insertText: 'expect',
    });
  }
  if (options.isRunFile) {
    for (const snippet of RUN_SNIPPETS) {
      items.push({
        ...base,
        label: snippet.label,
        filterText: snippet.label,
        kind: 'function',
        detail: 'run command',
        insertText: snippet.snippet,
        isSnippet: true,
      });
    }
  }
  for (const category of catalogCategories()) {
    items.push({
      ...base,
      label: category,
      kind: 'namespace',
      detail: 'block category',
      insertText: `${category}.`,
      filterText: category,
    });
  }
  return items;
}

const KIND_ORDER: Record<CompletionKind, number> = {
  parameter: 1,
  variable: 1,
  list: 1,
  function: 2,
  method: 3,
  keyword: 4,
  snippet: 5,
  value: 6,
  namespace: 8,
};

export function filterCompletionItems(items: CompletionItemData[], query: string, limit = 300): CompletionItemData[] {
  const needle = query.toLowerCase();
  const scored: Array<{ item: CompletionItemData; score: number }> = [];
  for (const item of items) {
    const haystack = (item.filterText ?? item.label).toLowerCase();
    if (needle !== '') {
      if (!haystack.startsWith(needle) && !haystack.includes(needle)) continue;
    }
    let score = 100;
    if (needle !== '') {
      if (haystack === needle) score = 0;
      else if (haystack.startsWith(needle)) score = 10;
      else score = 40;
    }
    const kindScore = KIND_ORDER[item.kind] ?? 7;
    const localBonus = item.sortText?.startsWith('0_') ? -2 : 0;
    scored.push({ item, score: score + kindScore + localBonus });
  }
  scored.sort((left, right) => {
    if (left.score !== right.score) return left.score - right.score;
    return left.item.label.localeCompare(right.item.label);
  });
  return scored.slice(0, limit).map((entry) => entry.item);
}

export function completionItems(
  text: string,
  position: Position,
  options: CompletionOptions = {},
): { context: CompletionContext; items: CompletionItemData[] } {
  const context = completionContext(text, position);
  let items: CompletionItemData[] = [];
  if (context.kind === 'member') items = buildMemberItems(context, options);
  else if (context.kind === 'callArg') items = buildCallArgItems(context, options);
  else if (context.kind === 'identifier') items = buildIdentifierItems(context, options);
  return { context, items: filterCompletionItems(items, context.prefix, options.limit ?? 300) };
}

export function snippetArgumentPlaceholders(entry: CatalogEntry): string[] {
  return callInputs(entry).map((input) => input.key);
}
