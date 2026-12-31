/** VS Code language providers for `.tfx` and `fx.yaml` over Fx Core data. */
import * as vscode from 'vscode';
import type { CatalogEntry, ProjectAnalysis } from '@triflarejs/fx-core';
import { catalogEntry, catalogHover } from '../shared/catalog.ts';
import { completionItems, type CompletionItemData, type CompletionOptions } from '../shared/completion.ts';
import { configCompletions, configHover } from '../shared/config-metadata.ts';
import { linksInConfig, linksInSource } from '../shared/document-links.ts';
import { foldingRangesFrom } from '../shared/folding.ts';
import { formatDocumentText } from '../shared/format.ts';
import { matchesGlob } from '../shared/glob.ts';
import { inlayHintsForText } from '../shared/inlay-hints.ts';
import { coreSpanToRange, dottedWordAt, offsetsToRange, wordAt } from '../shared/locations.ts';
import { minimalTextEdits } from '../shared/edits.ts';
import { basenamePath, isConfigFilename, normalizePath, relativePath } from '../shared/paths.ts';
import { configQuickFix, disableRuleQuickFix, lintFixQuickFix, type QuickFixData } from '../shared/quickfix.ts';
import {
  encodeSemanticTokens,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  semanticTokensForText,
} from '../shared/semantic.ts';
import { signatureHelpAt } from '../shared/signature.ts';
import {
  documentSymbolsFor,
  hoverMarkdownForSymbol,
  includeAt,
  planRename,
  referencesFor,
  resolveIncludeFile,
  symbolHitAt,
  symbolRange,
  workspaceSymbolsFrom,
  type DocumentSymbolData,
} from '../shared/symbols.ts';
import { discoverTestsFromAnalysis, runEntryForFile } from '../shared/test-results.ts';
import type { DiagnosticData, Position, Range as SharedRange } from '../shared/types.ts';
import type { ProjectState, ProjectService } from './project-service.ts';
import type { FxLog } from './logging.ts';

const TFX_SELECTOR: vscode.DocumentSelector = { language: 'tfx' };
const CONFIG_SELECTOR: vscode.DocumentSelector = [{ pattern: '**/fx.yaml' }, { pattern: '**/fx.yml' }];
const ALL_FX_SELECTOR: vscode.DocumentSelector = [
  { language: 'tfx' },
  { pattern: '**/fx.yaml' },
  { pattern: '**/fx.yml' },
];

const EMPTY_ANALYSIS: ProjectAnalysis = {
  files: [],
  symbols: [],
  references: [],
  byName: {},
  unresolved: [],
  includes: [],
  diagnostics: [],
};

const BUILTIN_HOVERS: Readonly<Record<string, string>> = {
  'state.variable': '**state.variable(name)** — current value of a variable in a test.',
  'state.list': '**state.list(name)** — list query with `.length`, `.items`, or `.itemAt(i)`.',
  'state.sprite': '**state.sprite(name)** — sprite query with `x`, `y`, `direction`, `visible`, `size`, and `costume`.',
  'state.broadcasted': '**state.broadcasted(name)** — true when the test sent that broadcast.',
  'state.errors': '**state.errors()** — runtime errors captured by the test.',
  'state.ticks': '**state.ticks()** — frames stepped so far.',
  'state.calls': '**state.calls(name)** — recorded argument arrays for a test fake.',
  'state.callCount': '**state.callCount(name)** — number of calls recorded for a test fake.',
  'generate.integer': '**generate.integer(min, max)** — deterministic integer in the inclusive range.',
  'generate.number': '**generate.number(min, max)** — deterministic floating-point number between min and max.',
  'generate.string':
    '**generate.string(minLength, maxLength, alphabet?)** — deterministic string with an inclusive length range.',
  'generate.boolean': '**generate.boolean()** — deterministic true or false value.',
  'generate.pick': '**generate.pick(values)** — deterministic item from a non-empty array.',
  'run.print': '**run.print(text)** — print a line to the run output.',
  'run.warn': '**run.warn(text)** — print a warning. It does not fail the run.',
  'run.error': '**run.error(text)** — record an error and fail the run.',
  'run.assert': '**run.assert(condition, message)** — fail the run when the condition is false.',
  'run.prompt': '**run.prompt(question)** — ask for a line of input.',
  'run.stop': '**run.stop()** — stop the run.',
};

function fromPosition(position: vscode.Position): Position {
  return { line: position.line, character: position.character };
}

function toRange(range: SharedRange): vscode.Range {
  return new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character);
}

function fromRange(range: vscode.Range): SharedRange {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

function fileUri(rootUri: vscode.Uri, file: string): vscode.Uri {
  const normalized = normalizePath(file).replace(/^\/+/u, '');
  if (normalized === '' || normalized === '.') return rootUri;
  return vscode.Uri.joinPath(rootUri, ...normalized.split('/'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function guard<T>(log: FxLog, key: string, fallback: T, work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    log.error('Fx', key, 'Fx language provider failed', error);
    return fallback;
  }
}

async function documentContext(
  service: ProjectService,
  document: vscode.TextDocument,
  fresh = false,
): Promise<{ project: ProjectState | null; rel: string; analysis: ProjectAnalysis | null }> {
  const project = await service.findProjectForDocument(document.uri);
  if (!project) {
    return { project: null, rel: basenamePath(document.uri.path), analysis: null };
  }
  const rel = relativePath(project.rootUri.path, document.uri.path) ?? basenamePath(document.uri.path);
  const analysis = await service.ensureAnalysis(project, fresh);
  return { project, rel, analysis };
}

function mapCompletionKind(kind: CompletionItemData['kind']): vscode.CompletionItemKind {
  switch (kind) {
    case 'keyword':
      return vscode.CompletionItemKind.Keyword;
    case 'variable':
      return vscode.CompletionItemKind.Variable;
    case 'list':
      return vscode.CompletionItemKind.Value;
    case 'function':
      return vscode.CompletionItemKind.Function;
    case 'parameter':
      return vscode.CompletionItemKind.Variable;
    case 'namespace':
      return vscode.CompletionItemKind.Module;
    case 'method':
      return vscode.CompletionItemKind.Method;
    case 'snippet':
      return vscode.CompletionItemKind.Snippet;
    case 'value':
      return vscode.CompletionItemKind.EnumMember;
    default:
      return vscode.CompletionItemKind.Text;
  }
}

function stringField(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return fallback;
}

function extensionCatalog(project: ProjectState | null): Record<string, CatalogEntry> | null {
  const extensions = project?.checkResult?.extensions;
  if (!Array.isArray(extensions)) return null;
  const catalog: Record<string, CatalogEntry> = {};
  for (const extension of extensions) {
    if (!isRecord(extension)) continue;
    const blocks = extension.blocks;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      const name = typeof block.name === 'string' ? block.name : '';
      if (name === '') continue;
      let inputs: Record<string, { type: string }> = {};
      if (isRecord(block.inputs)) {
        for (const key of Object.keys(block.inputs)) inputs[key] = { type: 'string' };
      } else if (Array.isArray(block.inputs)) {
        inputs = Object.fromEntries(block.inputs.map((key) => [String(key), { type: 'string' }]));
      }
      catalog[name] = {
        opcode: stringField(block.opcode),
        kind: stringField(block.kind, 'command'),
        extension: stringField(block.extension ?? extension.id),
        inputs,
      } as unknown as CatalogEntry;
    }
  }
  return Object.keys(catalog).length > 0 ? catalog : null;
}

function toCompletionItem(data: CompletionItemData, document: vscode.TextDocument): vscode.CompletionItem {
  const item = new vscode.CompletionItem(data.label, mapCompletionKind(data.kind));
  item.range = new vscode.Range(document.positionAt(data.rangeStart), document.positionAt(data.rangeEnd));
  if (data.detail !== undefined) item.detail = data.detail;
  if (data.documentation !== undefined) {
    item.documentation = new vscode.MarkdownString(data.documentation);
  }
  if (data.insertText !== undefined) {
    if (data.isSnippet) item.insertText = new vscode.SnippetString(data.insertText);
    else item.insertText = data.insertText;
  }
  if (data.filterText !== undefined) item.filterText = data.filterText;
  if (data.sortText !== undefined) item.sortText = data.sortText;
  return item;
}

function builtinHover(name: string): string | null {
  if (BUILTIN_HOVERS[name]) return BUILTIN_HOVERS[name] ?? null;
  if (name.startsWith('state.')) {
    return `**${name}** — test state query. [Fx docs](https://triflarejs.github.io/fx/)`;
  }
  if (name.startsWith('run.')) {
    return `**${name}** — run command. [Fx docs](https://triflarejs.github.io/fx/)`;
  }
  if (name.startsWith('generate.')) {
    return `**${name}** — test generator. [Fx docs](https://triflarejs.github.io/fx/)`;
  }
  return null;
}

function mapSymbolKind(kind: DocumentSymbolData['kind']): vscode.SymbolKind {
  switch (kind) {
    case 'object':
      return vscode.SymbolKind.Object;
    case 'function':
      return vscode.SymbolKind.Function;
    case 'variable':
      return vscode.SymbolKind.Variable;
    case 'constant':
      return vscode.SymbolKind.Constant;
    case 'array':
      return vscode.SymbolKind.Array;
    case 'string':
      return vscode.SymbolKind.String;
    case 'module':
      return vscode.SymbolKind.Module;
    default:
      return vscode.SymbolKind.Variable;
  }
}

function mapCoreSymbolKind(kind: string): vscode.SymbolKind {
  if (kind === 'function') return vscode.SymbolKind.Function;
  if (kind === 'list') return vscode.SymbolKind.Array;
  if (kind === 'sprite' || kind === 'stage') return vscode.SymbolKind.Object;
  if (kind === 'test') return vscode.SymbolKind.Function;
  return vscode.SymbolKind.Variable;
}

function toDocumentSymbol(data: DocumentSymbolData): vscode.DocumentSymbol {
  const symbol = new vscode.DocumentSymbol(
    data.name,
    data.detail ?? '',
    mapSymbolKind(data.kind),
    toRange(data.range),
    toRange(data.selectionRange),
  );
  symbol.children = data.children.map(toDocumentSymbol);
  return symbol;
}

function codeString(diagnostic: vscode.Diagnostic): string {
  if (typeof diagnostic.code === 'string') return diagnostic.code;
  if (typeof diagnostic.code === 'number') return String(diagnostic.code);
  if (diagnostic.code && typeof diagnostic.code === 'object' && 'value' in diagnostic.code) {
    return String(diagnostic.code.value);
  }
  return '';
}

function quickFixAction(
  title: string,
  document: vscode.TextDocument,
  fix: QuickFixData,
  diagnostic?: vscode.Diagnostic,
): vscode.CodeAction {
  const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
  const edit = new vscode.WorkspaceEdit();
  for (const item of fix.edits) {
    edit.replace(document.uri, toRange(item.range), item.newText);
  }
  action.edit = edit;
  if (fix.preferred) action.isPreferred = true;
  if (diagnostic) action.diagnostics = [diagnostic];
  return action;
}

function fallbackTestDeclarations(text: string): Array<{ name: string; line: number; column: number }> {
  const result: Array<{ name: string; line: number; column: number }> = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const match = /^\s*test\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?:\s+with\s+seed\s+-?\d+)?/u.exec(line);
    if (!match) continue;
    const raw = match[1] ?? '';
    const name = raw.slice(1, -1).replace(/\\(.)/gu, '$1');
    const nameIndex = line.indexOf(raw) + 1;
    result.push({ name, line: index + 1, column: Math.max(1, nameIndex) });
  }
  return result;
}

export function registerProviders(context: vscode.ExtensionContext, log: FxLog, service: ProjectService): void {
  const legend = new vscode.SemanticTokensLegend([...SEMANTIC_TOKEN_TYPES], [...SEMANTIC_TOKEN_MODIFIERS]);

  context.subscriptions.push(
    vscode.languages.registerDocumentFormattingEditProvider(TFX_SELECTOR, {
      provideDocumentFormattingEdits(document) {
        return guard(log, 'format', [], () => {
          const text = document.getText();
          try {
            const formatted = formatDocumentText(text);
            return minimalTextEdits(text, formatted).map((edit) =>
              vscode.TextEdit.replace(toRange(edit.range), edit.newText),
            );
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            log.error('Fx', 'format:', `Fx format failed: ${message}`, error);
            void vscode.window.showWarningMessage(`Fx format failed: ${message}`);
            return [];
          }
        });
      },
    }),

    vscode.languages.registerFoldingRangeProvider(TFX_SELECTOR, {
      provideFoldingRanges(document) {
        return guard(log, 'folding', [], () => {
          const ranges = foldingRangesFrom(document.getText(), basenamePath(document.uri.path));
          return ranges.map((range) => {
            const folding = new vscode.FoldingRange(range.start, range.end);
            if (range.kind === 'comment') folding.kind = vscode.FoldingRangeKind.Comment;
            else if (range.kind === 'region') folding.kind = vscode.FoldingRangeKind.Region;
            return folding;
          });
        });
      },
    }),

    vscode.languages.registerDocumentSymbolProvider(TFX_SELECTOR, {
      provideDocumentSymbols(document) {
        return guard(log, 'documentSymbols', [], async () => {
          const { project, rel, analysis } = await documentContext(service, document);
          const symbols = documentSymbolsFor(analysis ?? EMPTY_ANALYSIS, rel, document.getText());
          void project;
          return symbols.map(toDocumentSymbol);
        });
      },
    }),

    vscode.languages.registerWorkspaceSymbolProvider({
      provideWorkspaceSymbols(query) {
        return guard(log, 'workspaceSymbols', [], async () => {
          const needle = query.trim().toLowerCase();
          const symbols: vscode.SymbolInformation[] = [];
          for (const project of service.getProjects()) {
            const analysis = await service.ensureAnalysis(project);
            if (!analysis) continue;
            for (const item of workspaceSymbolsFrom(analysis)) {
              if (needle !== '') {
                const haystack = `${item.name} ${item.detail ?? ''} ${item.container ?? ''}`.toLowerCase();
                if (!haystack.includes(needle)) continue;
              }
              const location = new vscode.Location(fileUri(project.rootUri, item.file), toRange(item.range));
              symbols.push(
                new vscode.SymbolInformation(item.name, mapCoreSymbolKind(item.kind), item.container ?? '', location),
              );
              if (symbols.length >= 500) return symbols;
            }
          }
          return symbols;
        });
      },
    }),

    vscode.languages.registerDocumentLinkProvider(TFX_SELECTOR, {
      provideDocumentLinks(document) {
        return guard(log, 'documentLinks', [], async () => {
          const { project, rel, analysis } = await documentContext(service, document);
          if (!project) return [];
          const links = linksInSource(document.getText(), rel, analysis, (path) => project.files.has(path));
          return links.map((link) => {
            const item = new vscode.DocumentLink(toRange(link.range), fileUri(project.rootUri, link.target));
            item.tooltip = link.target;
            return item;
          });
        });
      },
    }),

    vscode.languages.registerDocumentLinkProvider(CONFIG_SELECTOR, {
      provideDocumentLinks(document) {
        return guard(log, 'configLinks', [], async () => {
          const { project, rel } = await documentContext(service, document);
          if (!project) return [];
          const links = linksInConfig(document.getText(), rel, (path) => project.files.has(path));
          return links.map((link) => {
            const item = new vscode.DocumentLink(toRange(link.range), fileUri(project.rootUri, link.target));
            item.tooltip = link.target;
            return item;
          });
        });
      },
    }),

    vscode.languages.registerCompletionItemProvider(TFX_SELECTOR, {
      provideCompletionItems(document, position) {
        return guard(log, 'completion', undefined, async () => {
          const { project, rel, analysis } = await documentContext(service, document);
          const text = document.getText();
          const pos = fromPosition(position);
          const options: CompletionOptions = {
            file: rel,
            fileText: text,
            isTestFile: project ? matchesGlob(rel, project.testPattern) : false,
            isRunFile: project ? matchesGlob(rel, project.runPattern) : false,
          };
          if (analysis) options.analysis = analysis;
          const catalog = extensionCatalog(project);
          if (catalog) options.catalog = catalog;
          const result = completionItems(text, pos, options);
          const items = result.items.map((item) => toCompletionItem(item, document));
          if (project && catalog && result.context.kind === 'identifier') {
            const categories = new Set<string>();
            for (const name of Object.keys(catalog)) {
              const category = name.split('.')[0] ?? '';
              if (category !== '') categories.add(category);
            }
            const prefix = result.context.prefix.toLowerCase();
            const existingLabels = new Set(
              items.map((item) => (typeof item.label === 'string' ? item.label : item.label.label).toLowerCase()),
            );
            const range = new vscode.Range(
              document.positionAt(result.context.start),
              document.positionAt(result.context.end),
            );
            for (const category of categories) {
              if (prefix !== '' && !category.toLowerCase().startsWith(prefix)) continue;
              if (existingLabels.has(category.toLowerCase())) continue;
              const item = new vscode.CompletionItem(category, vscode.CompletionItemKind.Module);
              item.detail = 'extension category';
              item.insertText = `${category}.`;
              item.range = range;
              items.push(item);
            }
          }
          return new vscode.CompletionList(items, false);
        });
      },
    }),

    vscode.languages.registerHoverProvider(TFX_SELECTOR, {
      provideHover(document, position) {
        return guard(log, 'hover', null, async () => {
          const text = document.getText();
          const pos = fromPosition(position);
          const { project, rel, analysis } = await documentContext(service, document);
          const extCatalog = extensionCatalog(project);
          const wordInfo = dottedWordAt(text, pos);
          if (wordInfo) {
            const name = wordInfo.word;
            const entry = catalogEntry(name) ?? extCatalog?.[name] ?? null;
            if (entry) {
              const markdown = catalogHover(name, entry);
              if (markdown) {
                const range = toRange(offsetsToRange(text, wordInfo.start, wordInfo.end));
                return new vscode.Hover(new vscode.MarkdownString(markdown), range);
              }
            }
            const builtin = builtinHover(name);
            if (builtin) {
              const range = toRange(offsetsToRange(text, wordInfo.start, wordInfo.end));
              return new vscode.Hover(new vscode.MarkdownString(builtin), range);
            }
          }
          if (!analysis) return null;
          const hit = symbolHitAt(analysis, rel, pos);
          if (!hit) return null;
          const files = project ? service.allFileTexts(project) : new Map<string, string>();
          files.set(rel, text);
          const markdown = hoverMarkdownForSymbol(hit.definition, files);
          return new vscode.Hover(new vscode.MarkdownString(markdown));
        });
      },
    }),

    vscode.languages.registerSignatureHelpProvider(
      TFX_SELECTOR,
      {
        provideSignatureHelp(document, position) {
          return guard(log, 'signatureHelp', null, async () => {
            const { project, analysis } = await documentContext(service, document);
            const signature = signatureHelpAt(
              document.getText(),
              fromPosition(position),
              analysis,
              extensionCatalog(project),
            );
            if (!signature) return null;
            const info = new vscode.SignatureInformation(signature.label);
            info.parameters = signature.parameters.map(
              (parameter) => new vscode.ParameterInformation(parameter.label, parameter.documentation),
            );
            const help = new vscode.SignatureHelp();
            help.signatures = [info];
            help.activeSignature = 0;
            help.activeParameter = Math.max(
              0,
              Math.min(signature.activeParameter, Math.max(0, signature.parameters.length - 1)),
            );
            return help;
          });
        },
      },
      '(',
      ',',
      '"',
      "'",
    ),

    vscode.languages.registerDefinitionProvider(TFX_SELECTOR, {
      provideDefinition(document, position) {
        return guard(log, 'definition', null, async () => {
          const { project, rel, analysis } = await documentContext(service, document);
          if (!project || !analysis) return null;
          const pos = fromPosition(position);
          const text = document.getText();
          const hit = symbolHitAt(analysis, rel, pos);
          if (hit) {
            const definition = hit.definition;
            const range =
              symbolRange(definition) ??
              coreSpanToRange({
                line: definition.line,
                column: definition.column,
                endLine: definition.endLine,
                endColumn: definition.endColumn,
              });
            if (!definition.file || definition.file === '<input>' || !range) return null;
            return new vscode.Location(fileUri(project.rootUri, definition.file), toRange(range));
          }
          const include = includeAt(analysis, rel, text, pos);
          if (include) {
            const target = resolveIncludeFile(include, (path) => project.files.has(path));
            if (target) return new vscode.Location(fileUri(project.rootUri, target), new vscode.Position(0, 0));
          }
          return null;
        });
      },
    }),

    vscode.languages.registerReferenceProvider(TFX_SELECTOR, {
      provideReferences(document, position, context) {
        return guard(log, 'references', [], async () => {
          const { project, rel, analysis } = await documentContext(service, document);
          if (!project || !analysis) return [];
          const hit = symbolHitAt(analysis, rel, fromPosition(position));
          if (!hit) return [];
          const locations: vscode.Location[] = [];
          if (context.includeDeclaration) {
            const range = symbolRange(hit.definition);
            if (range && hit.definition.file && hit.definition.file !== '<input>') {
              locations.push(new vscode.Location(fileUri(project.rootUri, hit.definition.file), toRange(range)));
            }
          }
          for (const reference of referencesFor(analysis, hit.definition)) {
            if (!reference.file) continue;
            const range = coreSpanToRange({
              line: reference.line,
              column: reference.column,
              endLine: reference.endLine,
              endColumn: reference.endColumn,
            });
            if (!range) continue;
            locations.push(new vscode.Location(fileUri(project.rootUri, reference.file), toRange(range)));
          }
          return locations;
        });
      },
    }),

    vscode.languages.registerRenameProvider(TFX_SELECTOR, {
      prepareRename(document, position) {
        return guard<{ range: vscode.Range; placeholder: string } | null>(log, 'prepareRename', null, async () => {
          const { project, rel, analysis } = await documentContext(service, document, true);
          if (!project || !analysis) return null;
          const version = project.version;
          if (project.analysisVersion !== version) return null;
          const hit = symbolHitAt(analysis, rel, fromPosition(position));
          if (!hit) return null;
          if (hit.definition.kind === 'sprite' || hit.definition.kind === 'stage' || hit.definition.kind === 'test') {
            return null;
          }
          const location = hit.reference ?? hit.definition;
          const range = coreSpanToRange({
            line: location.line,
            column: location.column,
            endLine: location.endLine,
            endColumn: location.endColumn,
          });
          if (!range || project.version !== version) return null;
          return { range: toRange(range), placeholder: hit.definition.name };
        });
      },
      provideRenameEdits(document, position, newName) {
        return guard<vscode.WorkspaceEdit | null>(log, 'rename', null, async () => {
          const { project, rel, analysis } = await documentContext(service, document, true);
          if (!project || !analysis) return null;
          const version = project.version;
          if (project.analysisVersion !== version) return null;
          const result = planRename(analysis, rel, fromPosition(position), newName);
          if (!result.ok) {
            void vscode.window.showWarningMessage(result.error);
            return null;
          }
          const edit = new vscode.WorkspaceEdit();
          for (const item of result.plan.edits) {
            edit.replace(fileUri(project.rootUri, item.file), toRange(item.range), item.newText);
          }
          return project.version === version ? edit : null;
        });
      },
    }),

    vscode.languages.registerDocumentSemanticTokensProvider(
      TFX_SELECTOR,
      {
        provideDocumentSemanticTokens(document) {
          return guard(log, 'semanticTokens', new vscode.SemanticTokens(new Uint32Array()), async () => {
            const { project, rel, analysis } = await documentContext(service, document);
            const tokens = semanticTokensForText(document.getText(), rel, analysis, extensionCatalog(project));
            return new vscode.SemanticTokens(new Uint32Array(encodeSemanticTokens(tokens)));
          });
        },
      },
      legend,
    ),

    vscode.languages.registerInlayHintsProvider(TFX_SELECTOR, {
      provideInlayHints(document, range) {
        return guard(log, 'inlayHints', [], async () => {
          const { project, analysis } = await documentContext(service, document);
          const hints = inlayHintsForText(document.getText(), fromRange(range), analysis, extensionCatalog(project));
          return hints.map((hint) => {
            const item = new vscode.InlayHint(
              new vscode.Position(hint.position.line, hint.position.character),
              hint.label,
              vscode.InlayHintKind.Parameter,
            );
            item.paddingRight = hint.paddingRight;
            return item;
          });
        });
      },
    }),

    vscode.languages.registerCodeLensProvider(TFX_SELECTOR, {
      provideCodeLenses(document) {
        return guard(log, 'codeLens', [], async () => {
          const { project, rel, analysis } = await documentContext(service, document);
          const text = document.getText();
          const lenses: vscode.CodeLens[] = [];
          if (project && matchesGlob(rel, project.testPattern)) {
            const groups = analysis
              ? discoverTestsFromAnalysis(analysis, project.rootUri.toString(), project.testPattern)
              : [];
            const group = groups.find((item) => item.file === rel);
            if (group && group.tests.length > 0) {
              for (const test of group.tests) {
                const line = Math.max(0, test.line - 1);
                const lens = new vscode.CodeLens(new vscode.Range(line, 0, line, 0));
                lens.command = {
                  title: 'Run Test',
                  command: 'fx.test.runFile',
                  arguments: [
                    document.uri,
                    { test: { name: test.name, file: rel, line: test.line, column: test.column } },
                  ],
                };
                lenses.push(lens);
              }
            } else if (!analysis) {
              for (const test of fallbackTestDeclarations(text)) {
                const line = Math.max(0, test.line - 1);
                const lens = new vscode.CodeLens(new vscode.Range(line, 0, line, 0));
                lens.command = {
                  title: 'Run Test',
                  command: 'fx.test.runFile',
                  arguments: [document.uri, { test }],
                };
                lenses.push(lens);
              }
            }
          }
          if (project && matchesGlob(rel, project.runPattern)) {
            const entry = runEntryForFile(analysis ?? EMPTY_ANALYSIS, rel, project.runPattern, text);
            let line: number | null = null;
            if (entry) line = Math.max(0, entry.line - 1);
            else if (!analysis) {
              const lines = text.split(/\r?\n/);
              const index = lines.findIndex((item) => /\bfunction\s+main\s*\(/u.test(item));
              if (index >= 0) line = index;
            }
            if (line !== null) {
              const lens = new vscode.CodeLens(new vscode.Range(line, 0, line, 0));
              lens.command = {
                title: 'Run',
                command: 'fx.run',
                arguments: [document.uri],
              };
              lenses.push(lens);
            }
          }
          return lenses;
        });
      },
    }),

    vscode.languages.registerCodeActionsProvider(
      ALL_FX_SELECTOR,
      {
        provideCodeActions(document, _range, context) {
          return guard(log, 'quickFix', [], async () => {
            const actions: vscode.CodeAction[] = [];
            const text = document.getText();
            const configDocument = isConfigFilename(basenamePath(document.uri.path));
            const ctx = await documentContext(service, document);
            const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
            for (const diagnostic of context.diagnostics) {
              if (diagnostic.source !== 'fx') continue;
              const code = codeString(diagnostic);
              if (configDocument) {
                const raw = ctx.project?.config.configDiagnostics.find(
                  (item) =>
                    item.line === diagnostic.range.start.line + 1 &&
                    item.code === code &&
                    item.message === diagnostic.message,
                );
                if (raw) {
                  const fix = configQuickFix(text, raw);
                  if (fix) actions.push(quickFixAction(fix.title, document, fix, diagnostic));
                }
                continue;
              }
              const coreDiagnostic = {
                ruleId: code,
                code,
                message: diagnostic.message,
                line: diagnostic.range.start.line + 1,
                column: diagnostic.range.start.character + 1,
                length: Math.max(1, diagnostic.range.end.character - diagnostic.range.start.character),
              };
              const config =
                ctx.project && Object.keys(ctx.project.config.raw).length > 0 ? ctx.project.config.raw : undefined;
              const fix = fixForDiagnostic(text, ctx.rel, coreDiagnostic, config);
              if (fix) actions.push(quickFixAction(fix.title, document, fix, diagnostic));
              const data: DiagnosticData = {
                file: ctx.rel,
                range: fromRange(diagnostic.range),
                severity: diagnostic.severity === vscode.DiagnosticSeverity.Warning ? 'warning' : 'error',
                message: diagnostic.message,
                source: 'fx',
                code,
                ruleId: code,
              };
              const disable = disableRuleQuickFix(text, data, eol);
              if (disable) actions.push(quickFixAction(disable.title, document, disable, diagnostic));
            }
            return actions;
          });
        },
      },
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),

    vscode.languages.registerCompletionItemProvider(CONFIG_SELECTOR, {
      provideCompletionItems(document, position) {
        return guard(log, 'configCompletion', undefined, () => {
          const text = document.getText();
          const items = configCompletions(text, fromPosition(position));
          const result = items.map((item) => {
            const kind =
              item.kind === 'property'
                ? vscode.CompletionItemKind.Property
                : item.kind === 'rule'
                  ? vscode.CompletionItemKind.Constant
                  : item.kind === 'preset'
                    ? vscode.CompletionItemKind.EnumMember
                    : vscode.CompletionItemKind.Value;
            const completion = new vscode.CompletionItem(item.label, kind);
            if (item.detail !== undefined) completion.detail = item.detail;
            if (item.documentation !== undefined)
              completion.documentation = new vscode.MarkdownString(item.documentation);
            if (item.insertText !== undefined) completion.insertText = item.insertText;
            return completion;
          });
          return new vscode.CompletionList(result, false);
        });
      },
    }),

    vscode.languages.registerHoverProvider(CONFIG_SELECTOR, {
      provideHover(document, position) {
        return guard(log, 'configHover', null, () => {
          const hover = configHover(document.getText(), fromPosition(position));
          if (!hover) return null;
          const word = wordAt(document.getText(), fromPosition(position));
          const range = word ? toRange(offsetsToRange(document.getText(), word.start, word.end)) : undefined;
          return new vscode.Hover(new vscode.MarkdownString(hover.markdown), range);
        });
      },
    }),
  );
}

function fixForDiagnostic(
  text: string,
  file: string,
  coreDiagnostic: {
    ruleId: string;
    code: string;
    message: string;
    line: number;
    column: number;
    length: number;
  },
  config: unknown,
): QuickFixData | null {
  try {
    return lintFixQuickFix(text, file, coreDiagnostic, config);
  } catch {
    return null;
  }
}
