import assert from 'node:assert/strict';
import { test } from 'rstack/test';
import { analyzeProject } from '@triflarejs/fx-core';

import {
  callSnippet,
  catalogEntry,
  catalogHover,
  catalogPickItems,
  catalogSignature,
  menuValues,
} from '../../src/shared/catalog.ts';
import {
  completionContext,
  completionItems,
  filterCompletionItems,
  snippetArgumentPlaceholders,
} from '../../src/shared/completion.ts';
import { linksInConfig, linksInSource } from '../../src/shared/document-links.ts';
import { foldingRangesFrom } from '../../src/shared/folding.ts';
import { inlayHintsForText, visibleInlayHints } from '../../src/shared/inlay-hints.ts';
import { lintFixQuickFix, disableRuleQuickFix } from '../../src/shared/quickfix.ts';
import {
  createGenerationState,
  createRunTracker,
  isCurrentGeneration,
  nextGeneration,
  shouldIgnoreResult,
} from '../../src/shared/runner-state.ts';
import { encodeSemanticTokens, semanticTokensForText } from '../../src/shared/semantic.ts';
import { findCallAt, signatureHelpAt } from '../../src/shared/signature.ts';
import {
  documentSymbolsFor,
  hoverMarkdownForSymbol,
  normalizeAnalysis,
  planRename,
  symbolHitAt,
  visibleSymbols,
  workspaceSymbolsFrom,
} from '../../src/shared/symbols.ts';
import {
  crlfLines,
  discoverTestsFromAnalysis,
  failureLocation,
  formatTestFailure,
  mapTestOutcome,
  reportTests,
  runEntryForFile,
} from '../../src/shared/test-results.ts';

const source = `// Shared score.
let score = 0;

sprite "Cat" {
    let local = 1;
    function add(n) {
        local += n;
    }
    when greenFlag {
        score = score + 1;
        motion.moveSteps(10);
    }
}

test "score works" {
    start();
    step(2);
    expect state.variable("score") == 1;
}

test "score works extra" {
    start();
    step(2);
    expect state.variable("score") == 1;
}
`;
const files = [
  { path: 'fx.yaml', text: 'project:\n  name: Demo\n' },
  {
    path: 'src/main.tfx',
    text: 'let score = 0;\nsprite "Cat" {\n    let local = 1;\n    function add(n) {\n        local += n;\n    }\n    when greenFlag {\n        score = score + 1;\n        motion.moveSteps(10);\n    }\n}\n',
  },
  { path: 'test/main.test.tfx', text: source.slice(source.indexOf('test "score works"')) },
  { path: 'run/main.run.tfx', text: 'function main() {\n    run.print("hi");\n}\n' },
];
const analysisRaw = analyzeProject(files);
const fileTexts = new Map(files.map((file) => [file.path, file.text]));
const analysis = normalizeAnalysis(analysisRaw, fileTexts);

test('catalog snippets, signatures, and menus come from CATALOG', () => {
  const move = catalogEntry('motion.moveSteps');
  assert.ok(move);
  assert.equal(callSnippet('motion.moveSteps', move), 'motion.moveSteps(${1:steps});$0');
  assert.deepEqual(snippetArgumentPlaceholders(move), ['STEPS']);
  const forever = catalogEntry('control.forever');
  assert.ok(forever);
  assert.equal(callSnippet('control.forever', forever), 'control.forever {\n    $0\n}');
  const repeat = catalogEntry('control.repeat');
  assert.ok(repeat);
  assert.equal(callSnippet('control.repeat', repeat), 'control.repeat(${1:times}) {\n    $0\n}');
  const ifElse = catalogEntry('control.ifElse');
  assert.ok(ifElse);
  assert.ok(callSnippet('control.ifElse', ifElse).includes('} else {'));
  const reporter = catalogEntry('motion.xPosition');
  assert.ok(reporter);
  assert.equal(callSnippet('motion.xPosition', reporter), 'motion.xPosition()$0');
  assert.equal(catalogSignature('motion.moveSteps')?.label, 'motion.moveSteps(steps)');
  assert.ok(catalogSignature('motion.glideToXY')?.parameters.length === 3);
  const hover = catalogHover('motion.moveSteps');
  assert.ok(hover?.includes('motion_movesteps'));
  assert.ok(hover?.includes('STEPS'));
  const pickItems = catalogPickItems();
  assert.ok(pickItems.length > 500);
  assert.ok(pickItems.some((item) => item.name === 'motion.moveSteps'));
  assert.ok(menuValues('sensing_keyoptions').includes('space'));
  assert.ok(menuValues('motion_goto_menu').includes('_mouse_'));
  assert.deepEqual(menuValues(undefined, 'default'), ['default']);
});

test('completion context detects members, strings, and identifiers', () => {
  const member = completionContext('motion.', { line: 0, character: 7 });
  assert.equal(member.kind, 'member');
  assert.equal(member.object, 'motion');
  assert.equal(member.prefix, '');
  assert.equal(member.start, 7);

  const partial = completionContext('motion.mov', { line: 0, character: 10 });
  assert.equal(partial.kind, 'member');
  assert.equal(partial.prefix, 'mov');
  assert.equal(partial.start, 7);

  const stringArg = completionContext('sensing.keyPressed("sp', { line: 0, character: 22 });
  assert.equal(stringArg.kind, 'callArg');
  assert.equal(stringArg.callName, 'sensing.keyPressed');
  assert.equal(stringArg.argumentIndex, 0);
  assert.equal(stringArg.prefix, 'sp');
  assert.equal(stringArg.start, 20);

  const identifier = completionContext('motion.moveSteps(va', { line: 0, character: 19 });
  assert.equal(identifier.kind, 'identifier');
  assert.equal(identifier.prefix, 'va');

  const memberItems = completionItems('motion.', { line: 0, character: 7 }).items;
  const moveSteps = memberItems.find((item) => item.label === 'moveSteps');
  assert.ok(moveSteps);
  assert.equal(moveSteps.insertText?.includes('${1:steps}'), true);
  assert.equal(moveSteps.rangeStart, 7);

  const stateItems = completionItems('state.', { line: 0, character: 6 }).items.map((item) => item.label);
  assert.ok(stateItems.includes('variable'));
  assert.ok(stateItems.includes('list'));
  const runItems = completionItems('run.', { line: 0, character: 4 }).items.map((item) => item.label);
  assert.ok(runItems.includes('print'));

  const keyItems = completionItems('sensing.keyPressed("sp', { line: 0, character: 22 }).items.map(
    (item) => item.label,
  );
  assert.deepEqual(keyItems, ['space']);
  const allKeys = completionItems('sensing.keyPressed("', { line: 0, character: 20 }).items.map((item) => item.label);
  assert.ok(allKeys.includes('enter'));
  assert.ok(allKeys.includes('ArrowUp') === false);
});

test('language support covers 2.0 defaults, match, defer, fakes, seeds, and generators', () => {
  const text = `let label = title ?? "Untitled";

sprite "Cat" {
    function greet(name) {
        defer { motion.moveSteps(1); }
        match name {
            case "Ada" { return "Hi Ada"; }
            else { return "Hi"; }
        }
    }
}

fake Cat.greet(name) returns "Fake ";

test "seeded" with seed 42 {
    expect Cat.greet("Ada") == "Fake ";
    expect state.calls("Cat.greet").length >= 0;
    expect state.callCount("Cat.greet") == 1;
    expect generate.integer(1, 5) >= 1;
}
`;
  const tokens = semanticTokensForText(text, 'test/seed.test.tfx', null);
  const lines = text.split('\n');
  const textOf = (token: { line: number; character: number; length: number }) =>
    (lines[token.line] ?? '').slice(token.character, token.character + token.length);
  assert.ok(tokens.some((token) => token.tokenType === 'operator' && textOf(token) === '??'));
  assert.ok(tokens.some((token) => token.tokenType === 'keyword' && textOf(token) === 'match'));
  assert.ok(tokens.some((token) => token.tokenType === 'keyword' && textOf(token) === 'defer'));
  assert.ok(tokens.some((token) => token.tokenType === 'keyword' && textOf(token) === 'fake'));
  assert.ok(tokens.some((token) => token.tokenType === 'keyword' && textOf(token) === 'seed'));
  assert.ok(tokens.some((token) => token.tokenType === 'namespace' && textOf(token) === 'generate'));

  const keywords = completionItems('de', { line: 0, character: 2 }).items.map((item) => item.label);
  assert.ok(keywords.includes('defer'));
  const generateItems = completionItems('generate.', { line: 0, character: 9 }).items.map((item) => item.label);
  assert.ok(generateItems.includes('integer'));
  assert.ok(generateItems.includes('pick'));
  const stateItems = completionItems('state.', { line: 0, character: 6 }).items.map((item) => item.label);
  assert.ok(stateItems.includes('calls'));
  assert.ok(stateItems.includes('callCount'));
  const fakeItems = completionItems('state.calls("Cat.', { line: 0, character: 16 }, { fileText: text }).items;
  assert.ok(fakeItems.some((item) => item.label === 'Cat.greet'));

  const signature = signatureHelpAt('generate.integer(1, ', { line: 0, character: 20 });
  assert.equal(signature?.label, 'generate.integer(min, max)');
  assert.equal(signature?.activeParameter, 1);
});

test('completion offers visible symbols, keywords, test actions, and run commands', () => {
  const mainText = files[1]?.text ?? '';
  const insideFunction = completionItems(
    mainText,
    { line: 4, character: 8 },
    { analysis, file: 'src/main.tfx', fileText: mainText },
  );
  const labels = insideFunction.items.map((item) => item.label);
  assert.ok(labels.includes('local'));
  assert.ok(labels.includes('n'));
  assert.ok(labels.includes('add'));
  assert.ok(labels.includes('score'));
  assert.ok(labels.includes('let'));
  assert.ok(labels.includes('motion'));
  const paramItem = insideFunction.items.find((item) => item.label === 'n');
  assert.ok(paramItem?.sortText?.startsWith('0_'));

  const testText = files[2]?.text ?? '';
  const testItems = completionItems(
    testText,
    { line: 1, character: 4 },
    { analysis, file: 'test/main.test.tfx', fileText: testText, isTestFile: true },
  ).items.map((item) => item.label);
  assert.ok(testItems.includes('start()'));
  assert.ok(testItems.includes('state.variable'));
  assert.ok(testItems.includes('expect'));

  const runText = files[3]?.text ?? '';
  const runItems = completionItems(
    runText,
    { line: 1, character: 4 },
    { analysis, file: 'run/main.run.tfx', fileText: runText, isRunFile: true },
  ).items.map((item) => item.label);
  assert.ok(runItems.includes('run.print'));

  const ranked = filterCompletionItems(
    [
      { label: 'moveSteps', kind: 'method', rangeStart: 0, rangeEnd: 0 },
      { label: 'motion', kind: 'namespace', rangeStart: 0, rangeEnd: 0 },
    ],
    'mo',
  );
  assert.equal(ranked[0]?.label, 'moveSteps');
});

test('signature help and inlay hints follow top-level arguments', () => {
  const text = 'motion.glideToXY(1, 2, 3);\nfunction add(n) {}\nadd(2);\n';
  const call = findCallAt(text, { line: 0, character: 21 });
  assert.ok(call);
  assert.equal(call.name, 'motion.glideToXY');
  assert.equal(call.argumentIndex, 1);
  const help = signatureHelpAt(text, { line: 0, character: 21 });
  assert.ok(help);
  assert.equal(help.activeParameter, 1);
  assert.equal(help.label, 'motion.glideToXY(secs, x, y)');
  const nested = findCallAt('motion.glideToXY(operators.add(1, 2), 3', { line: 0, character: 38 });
  assert.ok(nested);
  assert.equal(nested.argumentIndex, 1);
  const userCall = signatureHelpAt('add(2);', { line: 0, character: 5 }, analysis);
  assert.equal(userCall?.label, 'add(n)');
  const insideString = signatureHelpAt('motion.glideToXY("ab", 2)', {
    line: 0,
    character: 'motion.glideToXY("a'.length,
  });
  assert.equal(insideString?.label, 'motion.glideToXY(secs, x, y)');
  assert.equal(insideString?.activeParameter, 0);
  const afterString = signatureHelpAt('motion.glideToXY("ab", 2)', {
    line: 0,
    character: 'motion.glideToXY("ab", '.length,
  });
  assert.equal(afterString?.activeParameter, 1);
  assert.equal(findCallAt('motion.glideToXY("a)b"', { line: 0, character: 22 })?.name, 'motion.glideToXY');

  const hints = inlayHintsForText(
    'motion.moveSteps(10);\nadd(2);\n',
    {
      start: { line: 0, character: 0 },
      end: { line: 2, character: 0 },
    },
    analysis,
  );
  assert.equal(
    hints.some((hint) => hint.label === 'steps:'),
    true,
  );
  assert.equal(
    hints.some((hint) => hint.label === 'n:'),
    true,
  );
  assert.equal(
    visibleInlayHints(hints, { start: { line: 0, character: 0 }, end: { line: 0, character: 100 } }).length,
    1,
  );
  const declarationText = 'function add(n) {}\nadd(2);\n';
  const declarationHints = inlayHintsForText(
    declarationText,
    { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
    analysis,
  );
  assert.equal(declarationHints.length, 1);
  assert.equal(declarationHints[0]?.position.line, 1);
  assert.equal(declarationHints[0]?.label, 'n:');
});

test('folding ranges cover brace blocks and comments', () => {
  const ranges = foldingRangesFrom('sprite "Cat" {\n    // one\n    // two\n    /* three\n       four */\n}\n');
  assert.ok(ranges.some((range) => range.kind === 'region' && range.start === 0 && range.end === 5));
  assert.ok(ranges.some((range) => range.kind === 'comment' && range.start === 1 && range.end === 2));
  assert.ok(ranges.some((range) => range.kind === 'comment' && range.start === 3 && range.end === 4));
  assert.deepEqual(foldingRangesFrom('let x = 1;\n'), []);
});

test('semantic tokens cover keywords, strings, symbols, and catalog calls', () => {
  const mainText = files[1]?.text ?? '';
  const tokens = semanticTokensForText(mainText, 'src/main.tfx', analysis);
  assert.ok(tokens.some((token) => token.tokenType === 'keyword'));
  assert.ok(tokens.some((token) => token.tokenType === 'string'));
  assert.ok(tokens.some((token) => token.tokenType === 'variable' && token.modifiers.includes('declaration')));
  assert.ok(tokens.some((token) => token.tokenType === 'method'));
  assert.ok(tokens.some((token) => token.tokenType === 'namespace'));
  const encoded = encodeSemanticTokens(tokens);
  assert.equal(encoded.length % 5, 0);
  assert.ok(encoded.length > 0);
  assert.deepEqual(semanticTokensForText('sprite "Bad {\n', 'src/bad.tfx', null), []);

  const dotted =
    'test "score works" {\n    expect state.variable("score") == 1;\n}\nfunction main() {\n    run.print("hello");\n}\n';
  const dottedLines = dotted.split('\n');
  const dottedTokens = semanticTokensForText(dotted, 'test/a.test.tfx', null);
  const textOf = (token: { line: number; character: number; length: number }) =>
    (dottedLines[token.line] ?? '').slice(token.character, token.character + token.length);
  const stringToken = dottedTokens.find((token) => token.line === 0 && token.tokenType === 'string');
  assert.equal(stringToken ? textOf(stringToken) : '', '"score works"');
  const stateNamespace = dottedTokens.find(
    (token) => token.line === 1 && token.tokenType === 'namespace' && textOf(token) === 'state',
  );
  assert.ok(stateNamespace);
  assert.ok(
    dottedTokens.some((token) => token.line === 1 && token.tokenType === 'method' && textOf(token) === 'variable'),
  );
  assert.ok(
    dottedTokens.some((token) => token.line === 4 && token.tokenType === 'namespace' && textOf(token) === 'run'),
  );
  assert.ok(
    dottedTokens.some((token) => token.line === 4 && token.tokenType === 'method' && textOf(token) === 'print'),
  );
});

test('document links resolve includes, assets, and local config files', () => {
  const projectFiles = new Set(['src/main.tfx', 'src/lib/helpers.tfx', 'assets/cat.svg', 'extensions/tools.js']);
  const exists = (path: string) => projectFiles.has(path);
  const sourceText =
    'include "lib/helpers.tfx";\nsprite "Cat" {\n    costumes: { cat: "../assets/cat.svg", missing: "../assets/none.svg" };\n}\n';
  const includeAnalysis = analyzeProject([
    { path: 'src/main.tfx', text: sourceText },
    { path: 'src/lib/helpers.tfx', text: 'let helper = 1;\n' },
  ]);
  const links = linksInSource(sourceText, 'src/main.tfx', includeAnalysis, exists);
  assert.equal(
    links.some((link) => link.target === 'src/lib/helpers.tfx'),
    true,
  );
  assert.equal(
    links.some((link) => link.target === 'assets/cat.svg'),
    true,
  );
  assert.equal(
    links.some((link) => link.target === 'assets/none.svg'),
    false,
  );
  const includeLink = links.find((link) => link.target === 'src/lib/helpers.tfx');
  assert.ok(includeLink);
  assert.equal(sourceText.slice(includeLink.range.start.character, includeLink.range.end.character), 'lib/helpers.tfx');

  const configText =
    'vendor:\n  tools:\n    file: extensions/tools.js\n    url: https://example.com/tools.js\nfx:\n  libraries:\n    - lib/shared\n';
  const configLinks = linksInConfig(
    configText,
    'fx.yaml',
    (path) => path === 'extensions/tools.js' || path === 'lib/shared',
  );
  assert.equal(configLinks.length, 2);
  assert.equal(
    configLinks.some((link) => link.target === 'extensions/tools.js'),
    true,
  );
  assert.equal(
    configLinks.some((link) => link.target === 'lib/shared'),
    true,
  );
  const shorthandLinks = linksInConfig(
    'vendor:\n  fixtureTools: ./extensions/fixture-tools.js\n  sandbox: true\n  other:\n    file: extensions/tools.js\n',
    'fx.yaml',
    (path) => path === 'extensions/fixture-tools.js' || path === 'extensions/tools.js',
  );
  assert.equal(
    shorthandLinks.some((link) => link.target === 'extensions/fixture-tools.js'),
    true,
  );
  assert.equal(
    shorthandLinks.some((link) => link.target === 'extensions/tools.js'),
    true,
  );
  assert.equal(shorthandLinks.length, 2);
});

test('symbols normalize locations, build a hierarchy, and support rename', () => {
  const catSymbol = analysis.symbols.find((symbol) => symbol.kind === 'sprite' && symbol.name === 'Cat');
  assert.ok(catSymbol);
  assert.equal(catSymbol.file, 'src/main.tfx');
  assert.equal(catSymbol.line, 2);
  const addSymbol = analysis.symbols.find((symbol) => symbol.kind === 'function' && symbol.name === 'add');
  assert.ok(addSymbol);
  const mainText = files[1]?.text ?? '';
  const mainLines = mainText.split('\n');
  assert.equal((mainLines[addSymbol.line - 1] ?? '').slice(addSymbol.column - 1, addSymbol.endColumn - 1), 'add');
  const param = analysis.symbols.find((symbol) => symbol.kind === 'parameter' && symbol.name === 'n');
  assert.ok(param);
  assert.equal((mainLines[param.line - 1] ?? '').slice(param.column - 1, param.endColumn - 1), 'n');

  const symbols = documentSymbolsFor(analysis, 'src/main.tfx', mainText);
  const cat = symbols.find((symbol) => symbol.name === 'Cat');
  assert.ok(cat);
  assert.equal(cat.kind, 'object');
  assert.ok(
    cat.children.some(
      (child) => child.name === 'add' && child.children.some((paramSymbol) => paramSymbol.name === 'n'),
    ),
  );
  assert.ok(cat.children.some((child) => child.name === 'local'));
  const stage = symbols.find((symbol) => symbol.name === 'Stage');
  assert.ok(stage?.children.some((child) => child.name === 'score'));

  const testText = files[2]?.text ?? '';
  const testSymbols = documentSymbolsFor(analysis, 'test/main.test.tfx', testText);
  assert.ok(testSymbols.some((symbol) => symbol.name === 'score works'));

  const hover = hoverMarkdownForSymbol(
    analysis.symbols.find((symbol) => symbol.name === 'score') ?? addSymbol,
    fileTexts,
  );
  assert.ok(hover.includes('**score**'));
  const docText = '// Counts points.\nlet points = 1;\n';
  const docAnalysis = normalizeAnalysis(
    analyzeProject([{ path: 'src/doc.tfx', text: docText }]),
    new Map([['src/doc.tfx', docText]]),
  );
  const docSymbol = docAnalysis.symbols.find((symbol) => symbol.name === 'points');
  assert.ok(docSymbol);
  assert.ok(hoverMarkdownForSymbol(docSymbol, new Map([['src/doc.tfx', docText]])).includes('Counts points.'));
  assert.ok(workspaceSymbolsFrom(analysis).some((symbol) => symbol.name === 'add' && symbol.file === 'src/main.tfx'));

  const hit = symbolHitAt(analysis, 'src/main.tfx', { line: 7, character: 10 });
  assert.ok(hit);
  assert.equal(hit.definition.name, 'score');
  assert.ok(hit.reference);

  const visible = visibleSymbols(analysis, 'src/main.tfx', 5, mainText);
  assert.ok(visible.some((item) => item.definition.name === 'local' && item.local));
  assert.ok(visible.some((item) => item.definition.name === 'n' && item.local));
  assert.ok(visible.some((item) => item.definition.name === 'score' && !item.local));

  const rename = planRename(analysis, 'src/main.tfx', { line: 7, character: 10 }, 'points');
  assert.equal(rename.ok, true);
  if (rename.ok) {
    assert.equal(rename.plan.edits.length, 3);
    assert.ok(rename.plan.edits.every((edit) => edit.newText === 'points'));
    assert.ok(rename.plan.edits.some((edit) => edit.range.start.line === 0));
  }
  const collision = planRename(analysis, 'src/main.tfx', { line: 4, character: 10 }, 'add');
  assert.equal(collision.ok, false);
  const invalid = planRename(analysis, 'src/main.tfx', { line: 7, character: 10 }, 'bad name');
  assert.equal(invalid.ok, false);
  const spriteRename = planRename(analysis, 'src/main.tfx', { line: 1, character: 10 }, 'Dog');
  assert.equal(spriteRename.ok, false);
});

test('quick fixes use fixSource and disable comments', () => {
  const text = 'sprite "Cat" {\n    when greenFlag {\n        missing = 1;\n    }\n}\n';
  const config = { fx: { lint: { extends: 'recommended', rules: {} } } };
  const fix = lintFixQuickFix(text, 'src/main.tfx', { ruleId: 'FX204', line: 3, column: 9 }, config);
  assert.ok(fix);
  assert.ok(fix.title.includes('FX204'));
  const edit = fix.edits[0];
  assert.ok(edit);
  const start = edit.range.start.line * 1;
  assert.equal(start, 1);
  assert.ok(edit.newText.includes('let missing = 0;'));
  assert.equal(lintFixQuickFix(text, 'src/main.tfx', { ruleId: 'FX201' }, config), null);
  const disable = disableRuleQuickFix(
    text,
    {
      file: 'src/main.tfx',
      range: { start: { line: 2, character: 8 }, end: { line: 2, character: 9 } },
      severity: 'error',
      message: 'missing',
      code: 'FX204',
      ruleId: 'FX204',
      source: 'fx',
    },
    '\n',
  );
  assert.ok(disable);
  assert.equal(disable.edits[0]?.newText, '        // fx-lint-disable-next-line FX204\n');
  assert.equal(
    disableRuleQuickFix(
      text,
      {
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        severity: 'error',
        message: 'x',
        ruleId: 'FX001',
        source: 'fx',
      },
      '\n',
    ),
    null,
  );
});

test('test discovery keeps duplicate names apart and maps failures', () => {
  const groups = discoverTestsFromAnalysis(analysis, '/workspace/game', 'test/**/*.test.tfx');
  assert.equal(groups.length, 1);
  const tests = groups[0]?.tests ?? [];
  assert.deepEqual(
    tests.map((item) => item.name),
    ['score works', 'score works extra'],
  );
  assert.notEqual(tests[0]?.id, tests[1]?.id);
  assert.ok(tests[0]?.id.includes(':1:7:'));
  assert.ok(tests[1]?.id.includes(':7:7:'));
  const duplicates = discoverTestsFromAnalysis(
    analyzeProject([
      {
        path: 'test/a.test.tfx',
        text: 'test "same" {\n    expect 1 == 1;\n}\ntest "same" {\n    expect 1 == 1;\n}\n',
      },
    ]),
    '/workspace/game',
    'test/**/*.test.tfx',
  );
  assert.equal(duplicates[0]?.tests.length, 2);
  assert.notEqual(duplicates[0]?.tests[0]?.id, duplicates[0]?.tests[1]?.id);

  const runText = files[3]?.text ?? '';
  const runEntry = runEntryForFile(analysis, 'run/main.run.tfx', 'run/**/*.run.tfx', runText);
  assert.equal(runEntry?.name, 'main');
  assert.equal(runEntry?.line, 1);
  assert.equal(runEntryForFile(analysis, 'src/main.tfx', 'run/**/*.run.tfx', runText), null);
  const runSymbols = documentSymbolsFor(analysis, 'run/main.run.tfx', runText);
  assert.ok(runSymbols.some((symbol) => symbol.name === 'main' && symbol.kind === 'function'));

  const outcome = {
    file: 'test/a.test.tfx',
    name: 'one',
    status: 'failed' as const,
    durationMs: 12,
    error: {
      message: 'values differ',
      expected: 1,
      received: 2,
      fxSource: { file: 'src/main.tfx', line: 9, column: 5 },
    },
    prints: ['line one', 'line two'],
  };
  const mapped = mapTestOutcome(outcome);
  assert.equal(mapped.status, 'failed');
  assert.equal(mapped.location.file, 'src/main.tfx');
  assert.deepEqual(mapped.location.range?.start, { line: 8, character: 4 });
  assert.equal(mapped.message.includes('Expected: 1'), true);
  assert.equal(mapped.message.includes('Received: 2'), true);
  assert.equal(mapped.message.includes('src/main.tfx:9:5'), true);
  assert.equal(mapped.output, 'line one\r\nline two\r\n');
  const locationWithoutFx = failureLocation({
    file: 'test/a.test.tfx',
    name: 'one',
    status: 'error',
    durationMs: 0,
    error: { message: 'boom', file: 'src/other.tfx', line: 3, column: 2 },
  });
  assert.equal(locationWithoutFx.file, 'src/other.tfx');
  assert.deepEqual(locationWithoutFx.range?.start, { line: 2, character: 1 });
  const formatted = formatTestFailure({ ...outcome, status: 'error', error: { message: 'boom' } });
  assert.equal(formatted.message, 'boom');
  const seeded = formatTestFailure({
    ...outcome,
    seed: 7,
    generatorVersion: 'mulberry32-v1',
    generated: [5],
    generatedCount: 3,
  });
  assert.equal(seeded.seed, 7);
  assert.equal(seeded.generated, '5');
  assert.ok(seeded.message.includes('Generated values (last 1 of 3): 5'));
  assert.ok(seeded.message.includes('Replay this test with seed 7 (mulberry32-v1).'));
  assert.equal(crlfLines(['a', 'b\nc']), 'a\r\nb c\r\n');
  assert.equal(
    reportTests({
      ok: false,
      files: [{ file: 'test/a.test.tfx', tests: [outcome] }],
    }).length,
    1,
  );
  const fromFiles = reportTests({
    ok: true,
    files: [{ file: 'test/score.test.tfx', tests: [{ ...outcome, file: undefined as unknown as string }] }],
    tests: [{ ...outcome, file: undefined as unknown as string }],
  });
  assert.equal(fromFiles.length, 1);
  assert.equal(fromFiles[0]?.file, 'test/score.test.tfx');
  const topLevelOnly = reportTests({
    ok: true,
    files: [],
    tests: [
      { ...outcome, file: 'test/a.test.tfx' },
      { ...outcome, file: undefined as unknown as string },
    ],
  });
  assert.equal(topLevelOnly.length, 1);
  assert.equal(topLevelOnly[0]?.file, 'test/a.test.tfx');
});

test('run tracker ignores late results after cancel', () => {
  const state = createGenerationState();
  const first = nextGeneration(state);
  assert.equal(isCurrentGeneration(state, first), true);
  const second = nextGeneration(state);
  assert.equal(isCurrentGeneration(state, first), false);
  assert.equal(isCurrentGeneration(state, second), true);
  assert.equal(shouldIgnoreResult(state, first, false), true);
  assert.equal(shouldIgnoreResult(state, second, true), true);
  assert.equal(shouldIgnoreResult(state, second, false), false);

  const tracker = createRunTracker();
  const run = tracker.start('test', 'score');
  assert.equal(tracker.isActive(run.token), true);
  tracker.cancel();
  assert.equal(tracker.active, null);
  assert.equal(tracker.isActive(run.token), false);
  assert.equal(tracker.finish(run.token, 'test'), false);
  const nextRun = tracker.start('run', 'main');
  assert.equal(tracker.finish(nextRun.token, 'test'), false);
  assert.equal(tracker.isActive(nextRun.token), true);
  assert.equal(tracker.finish(nextRun.token, 'run'), true);
  assert.equal(tracker.active, null);
});
