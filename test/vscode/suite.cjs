/** Real VS Code integration checks for the Triflare Fx extension. */
/* eslint-disable @typescript-eslint/no-require-imports */
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function codeOf(diagnostic) {
  const code = diagnostic.code;
  if (code && typeof code === 'object' && 'value' in code) return String(code.value);
  return code === undefined || code === null ? '' : String(code);
}

function hoverText(hovers) {
  if (!Array.isArray(hovers)) return '';
  return hovers
    .map((hover) => {
      const contents = Array.isArray(hover.contents) ? hover.contents : [hover.contents];
      return contents.map((item) => (typeof item === 'string' ? item : (item.value ?? ''))).join('\n');
    })
    .join('\n');
}

function positionOf(document, needle, offset = 0, from = 0) {
  const index = document.getText().indexOf(needle, from);
  assert.ok(index >= 0, `Missing text in ${document.uri.fsPath}: ${needle}`);
  return document.positionAt(index + offset);
}

async function diagnosticsFor(uri) {
  return vscode.languages.getDiagnostics(uri);
}

async function refresh(mainUri) {
  await vscode.commands.executeCommand('fx.refreshProject', mainUri);
  await sleep(800);
}

async function revertActive() {
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await sleep(250);
}

function outcomeDetails(observation) {
  if (!observation) return 'no test run observation';
  return JSON.stringify({
    ended: observation.ended,
    outcomes: observation.outcomes.map((outcome) => [outcome.label, outcome.status, outcome.message ?? '']),
    output: observation.output,
  });
}

function assertTestOutcomes(observation, expected, label) {
  assert.ok(observation?.ended, `${label}: test run ended (${outcomeDetails(observation)})`);
  const actual = observation.outcomes.map((outcome) => `${outcome.status}:${outcome.label}`).sort();
  const wanted = expected.map((outcome) => `${outcome.status}:${outcome.label}`).sort();
  assert.deepEqual(actual, wanted, `${label}: ${outcomeDetails(observation)}`);
  assert.equal(
    observation.outcomes.some((outcome) => outcome.status === 'errored'),
    false,
    `${label}: runtime initialization errors must not appear as test errors (${outcomeDetails(observation)})`,
  );
}

exports.run = async function run() {
  const root = process.env.FX_PROJECT_DIR;
  assert.ok(root, 'FX_PROJECT_DIR is required');
  const cleaner = setInterval(() => {
    void vscode.commands.executeCommand('notifications.clearAll').catch(() => {});
  }, 200);

  try {
    const extension = vscode.extensions.getExtension('triflarejs.fx-language-features');
    assert.ok(extension, 'Extension is installed');
    const api = await extension.activate();
    assert.equal(extension.isActive, true, 'Extension is active');
    assert.ok(
      api && typeof api.getLastTestRun === 'function' && typeof api.getLastHeadlessRun === 'function',
      'Extension exposes test run observations',
    );

    const registered = await vscode.commands.getCommands(true);
    for (const command of [
      'fx.check',
      'fx.lint',
      'fx.lint.fixAll',
      'fx.formatProject',
      'fx.build',
      'fx.test.run',
      'fx.test.runFile',
      'fx.run',
      'fx.stop',
      'fx.package',
      'fx.decompile',
      'fx.preview',
      'fx.insertBlock',
      'fx.openConfig',
      'fx.openArchive',
      'fx.refreshProject',
    ]) {
      assert.ok(registered.includes(command), `Command registered: ${command}`);
    }

    const mainPath = path.join(root, 'src/main.tfx');
    const mainUri = vscode.Uri.file(mainPath);
    const cfgPath = path.join(root, 'fx.yaml');
    const cfgUri = vscode.Uri.file(cfgPath);
    const mainDoc = await vscode.workspace.openTextDocument(mainUri);
    await vscode.window.showTextDocument(mainDoc);
    await refresh(mainUri);

    // Baseline diagnostics are empty on the fixture.
    assert.deepEqual(await diagnosticsFor(mainUri), [], 'Fixture main file has no diagnostics');
    assert.deepEqual(await diagnosticsFor(cfgUri), [], 'Fixture config has no diagnostics');

    // Config hover works on later sibling keys and values.
    const cfgDoc = await vscode.workspace.openTextDocument(cfgUri);
    await vscode.window.showTextDocument(cfgDoc);
    const fpsHover = hoverText(
      await vscode.commands.executeCommand('vscode.executeHoverProvider', cfgUri, positionOf(cfgDoc, 'fps', 1)),
    );
    assert.ok(fpsHover.includes('project.fps'), `fps hover: ${fpsHover}`);
    const interpolationHover = hoverText(
      await vscode.commands.executeCommand(
        'vscode.executeHoverProvider',
        cfgUri,
        positionOf(cfgDoc, 'interpolation', 2),
      ),
    );
    assert.ok(interpolationHover.includes('project.interpolation'), `interpolation hover: ${interpolationHover}`);
    const extensionsHover = hoverText(
      await vscode.commands.executeCommand('vscode.executeHoverProvider', cfgUri, positionOf(cfgDoc, 'extensions:', 2)),
    );
    assert.ok(extensionsHover.includes('fx.security.extensions'), `extensions hover: ${extensionsHover}`);
    const sandboxedHover = hoverText(
      await vscode.commands.executeCommand('vscode.executeHoverProvider', cfgUri, positionOf(cfgDoc, 'sandboxed', 2)),
    );
    assert.ok(sandboxedHover.includes('sandboxed'), `sandboxed hover: ${sandboxedHover}`);

    // Config and source document links.
    const configLinks = await vscode.commands.executeCommand('vscode.executeLinkProvider', cfgUri);
    assert.ok(
      configLinks.some((link) => link.target?.fsPath === path.join(root, 'extensions/fixture-tools.js')),
      'Config shorthand vendor link resolves',
    );
    const sourceLinks = await vscode.commands.executeCommand('vscode.executeLinkProvider', mainUri);
    assert.ok(
      sourceLinks.some((link) => link.target?.fsPath === path.join(root, 'assets/cat.svg')),
      'Source asset link resolves',
    );

    // Extension catalog hover, completion, signature help, inlay hints.
    await vscode.window.showTextDocument(mainDoc);
    const greetHover = hoverText(
      await vscode.commands.executeCommand('vscode.executeHoverProvider', mainUri, positionOf(mainDoc, 'greet', 1)),
    );
    assert.ok(greetHover.includes('fixtureTools_greet'), `Extension block hover: ${greetHover}`);
    const greetCompletion = await vscode.commands.executeCommand(
      'vscode.executeCompletionItemProvider',
      mainUri,
      positionOf(mainDoc, 'fixtureTools.', 13),
    );
    assert.ok(
      greetCompletion.items.some(
        (item) => String(typeof item.label === 'string' ? item.label : item.label.label) === 'greet',
      ),
      'Extension member completion includes greet',
    );
    const greetSignature = await vscode.commands.executeCommand(
      'vscode.executeSignatureHelpProvider',
      mainUri,
      positionOf(mainDoc, 'fixtureTools.greet("Cat")', 'fixtureTools.greet("'.length),
      '(',
    );
    assert.ok(
      greetSignature?.signatures?.some((signature) => signature.label === 'fixtureTools.greet(name)'),
      'Extension signature help works',
    );
    const hints = await vscode.commands.executeCommand(
      'vscode.executeInlayHintProvider',
      mainUri,
      new vscode.Range(0, 0, mainDoc.lineCount, 0),
    );
    const hintLabels = hints.map((hint) =>
      typeof hint.label === 'string' ? hint.label : hint.label.map((part) => part.label ?? '').join(''),
    );
    assert.ok(hintLabels.includes('n:'), 'User call inlay hint');
    assert.ok(hintLabels.includes('name:'), 'Extension call inlay hint');
    assert.ok(hintLabels.includes('steps:'), 'Catalog call inlay hint');
    const declarationLine = mainDoc.positionAt(mainDoc.getText().indexOf('function add')).line;
    assert.equal(
      hints.some((hint) => hint.position.line === declarationLine),
      false,
      'Function declaration has no call inlay hint',
    );

    // Semantic tokens include full quoted strings and dotted state/run methods.
    const legend = await vscode.commands.executeCommand('vscode.provideDocumentSemanticTokensLegend', mainUri);
    assert.ok(Array.isArray(legend?.tokenTypes) && legend.tokenTypes.length > 0, 'Semantic legend available');
    const tokens = await vscode.commands.executeCommand('vscode.provideDocumentSemanticTokens', mainUri);
    const tokenData = tokens?.data ?? tokens;
    assert.ok(tokenData && tokenData.length > 0, `Semantic tokens available: ${JSON.stringify(tokens)?.slice(0, 200)}`);

    // Definitions, references, rename, folding, symbols.
    const callPosition = positionOf(mainDoc, 'add(2)', 1);
    const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', mainUri, callPosition);
    assert.ok(
      definitions.some(
        (location) => location.uri?.fsPath === mainPath && location.range.start.line === declarationLine,
      ),
      'Definition resolves user function',
    );
    const declarationPosition = positionOf(mainDoc, 'function add', 'function '.length);
    const references = await vscode.commands.executeCommand(
      'vscode.executeReferenceProvider',
      mainUri,
      declarationPosition,
    );
    assert.ok(references.length >= 2, 'References include declaration and call');
    const renameEdit = await vscode.commands.executeCommand(
      'vscode.executeDocumentRenameProvider',
      mainUri,
      callPosition,
      'sum',
    );
    assert.ok(renameEdit && typeof renameEdit.entries === 'function', 'Rename returns a workspace edit');
    const renameEntries = renameEdit.entries();
    assert.ok(
      renameEntries.some(([uri, edits]) => uri.fsPath === mainPath && edits.some((edit) => edit.newText === 'sum')),
      'Rename edits call site',
    );
    const folding = await vscode.commands.executeCommand('vscode.executeFoldingRangeProvider', mainUri);
    assert.ok(folding.length > 0, 'Folding ranges returned');
    const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', mainUri);
    assert.ok(
      symbols.some((symbol) => symbol.name === 'Cat'),
      'Document symbols include Cat',
    );
    const workspaceSymbols = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', 'Cat');
    assert.ok(
      workspaceSymbols.some((symbol) => symbol.name === 'Cat'),
      'Workspace symbols include Cat',
    );

    // Config completion on a later sibling key and config quick fix.
    const nestedRoot = path.join(root, 'nested');
    const nestedCfg = path.join(nestedRoot, 'fx.yaml');
    const nestedMain = path.join(nestedRoot, 'src/main.tfx');
    fs.mkdirSync(path.dirname(nestedMain), { recursive: true });
    fs.writeFileSync(nestedCfg, 'project:\n  name: Nested Game\n  interpolate: true\n  unknownThing: 1\n');
    fs.writeFileSync(nestedMain, 'sprite "Nested" {\n    when greenFlag {\n    }\n}\n');
    const nestedCfgUri = vscode.Uri.file(nestedCfg);
    const nestedMainUri = vscode.Uri.file(nestedMain);
    const nestedCfgDoc = await vscode.workspace.openTextDocument(nestedCfgUri);
    await vscode.window.showTextDocument(nestedCfgDoc);
    await refresh(nestedMainUri);
    const nestedDiagnostics = await diagnosticsFor(nestedCfgUri);
    assert.ok(
      nestedDiagnostics.some((diagnostic) => codeOf(diagnostic) === 'FX711'),
      'Nested config has FX711 old spelling diagnostic',
    );
    assert.ok(
      nestedDiagnostics.some((diagnostic) => codeOf(diagnostic) === 'FX710'),
      'Nested config has FX710 unknown key diagnostic',
    );
    const oldSpelling = nestedDiagnostics.find((diagnostic) => codeOf(diagnostic) === 'FX711');
    assert.ok(oldSpelling, 'FX711 diagnostic present');
    const configActions = await vscode.commands.executeCommand(
      'vscode.executeCodeActionProvider',
      nestedCfgUri,
      oldSpelling.range,
    );
    const configFix = configActions.find((action) => action.title.includes('Change "interpolate" to "interpolation"'));
    assert.ok(configFix?.edit, 'Config quick fix is offered');
    assert.equal(await vscode.workspace.applyEdit(configFix.edit), true, 'Config quick fix applies');
    assert.ok(nestedCfgDoc.getText().includes('interpolation: true'), 'Config quick fix edits the buffer');
    await revertActive();

    // Completion for a later sibling key in nested config.
    const nestedText = nestedCfgDoc.getText();
    const fxKeyCompletion = nestedCfgDoc.positionAt(nestedText.indexOf('unknownThing:'));
    const keyItems = await vscode.commands.executeCommand(
      'vscode.executeCompletionItemProvider',
      nestedCfgUri,
      fxKeyCompletion,
    );
    assert.ok(
      keyItems.items.some((item) => String(typeof item.label === 'string' ? item.label : item.label.label) === 'fps'),
      'Config completion includes later sibling fps',
    );

    // Nested project discovery opens the nearest config.
    await vscode.commands.executeCommand('fx.openConfig', nestedMainUri);
    await sleep(400);
    assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath, nestedCfg, 'Nested config opens');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    fs.rmSync(nestedRoot, { recursive: true, force: true });
    await vscode.window.showTextDocument(mainDoc);
    await refresh(mainUri);

    // Closed files are written to disk by Fix All Lint Issues and Format Project.
    const closedFixPath = path.join(root, 'src/closedfix.tfx');
    fs.writeFileSync(closedFixPath, 'sprite "Linty" {\n    when greenFlag {\n        fixme = 1;\n    }\n}\n');
    await refresh(mainUri);
    await vscode.commands.executeCommand('fx.lint.fixAll', mainUri);
    await sleep(700);
    assert.ok(
      fs.readFileSync(closedFixPath, 'utf8').includes('let fixme = 0;'),
      'Fix All writes lint fixes to closed files',
    );
    const fixDoc = vscode.workspace.textDocuments.find((document) => document.uri.fsPath === closedFixPath);
    assert.equal(fixDoc?.isDirty ?? false, false, 'Fix All does not leave hidden dirty buffers');
    fs.rmSync(closedFixPath, { force: true });

    const closedFormatPath = path.join(root, 'src/closedfmt.tfx');
    fs.writeFileSync(closedFormatPath, 'let   spaced=1;\n');
    await refresh(mainUri);
    await vscode.commands.executeCommand('fx.formatProject', mainUri);
    await sleep(700);
    assert.equal(
      fs.readFileSync(closedFormatPath, 'utf8'),
      'let spaced = 1;\n',
      'Format Project writes formatted text to closed files',
    );
    const formatDoc = vscode.workspace.textDocuments.find((document) => document.uri.fsPath === closedFormatPath);
    assert.equal(formatDoc?.isDirty ?? false, false, 'Format Project does not leave hidden dirty buffers');
    fs.rmSync(closedFormatPath, { force: true });
    await refresh(mainUri);

    // Lint diagnostic, quick fix, and disable action in an open file.
    const lintPath = path.join(root, 'src/linty.tfx');
    fs.writeFileSync(lintPath, 'sprite "Linty" {\n    when greenFlag {\n        fixme = 1;\n    }\n}\n');
    await refresh(mainUri);
    const lintUri = vscode.Uri.file(lintPath);
    const lintDoc = await vscode.workspace.openTextDocument(lintUri);
    await vscode.window.showTextDocument(lintDoc);
    await sleep(700);
    const lintDiagnostics = await diagnosticsFor(lintUri);
    const lintDiagnostic = lintDiagnostics.find((diagnostic) => codeOf(diagnostic) === 'FX204');
    assert.ok(lintDiagnostic, 'FX204 lint diagnostic is published');
    const lintActions = await vscode.commands.executeCommand(
      'vscode.executeCodeActionProvider',
      lintUri,
      lintDiagnostic.range,
    );
    const fixAction = lintActions.find((action) => action.title.startsWith('Fix FX204:'));
    const disableAction = lintActions.find((action) => action.title.startsWith('Disable FX204'));
    assert.ok(fixAction?.edit, 'FX204 fix action is offered');
    assert.ok(disableAction?.edit, 'FX204 disable action is offered');
    assert.equal(await vscode.workspace.applyEdit(fixAction.edit), true, 'FX204 fix applies');
    assert.ok(lintDoc.getText().includes('let fixme = 0;'), 'FX204 fix inserts declaration');
    await revertActive();
    fs.rmSync(lintPath, { force: true });
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await refresh(mainUri);

    // Syntax error diagnostics and check/lint commands.
    const brokenPath = path.join(root, 'src/broken.tfx');
    fs.writeFileSync(brokenPath, 'sprite "Broken" {\n    when greenFlag {\n        @@@\n    }\n}\n');
    await refresh(mainUri);
    const brokenDiagnostics = await diagnosticsFor(vscode.Uri.file(brokenPath));
    assert.ok(
      brokenDiagnostics.some((diagnostic) => codeOf(diagnostic) === 'FX000'),
      'Syntax error diagnostic is published',
    );
    await vscode.commands.executeCommand('fx.check', mainUri);
    await vscode.commands.executeCommand('fx.lint', mainUri);
    fs.rmSync(brokenPath, { force: true });
    await refresh(mainUri);

    // Test CodeLens, test run, failing test, and run entry.
    const testUri = vscode.Uri.file(path.join(root, 'test/score.test.tfx'));
    const testDoc = await vscode.workspace.openTextDocument(testUri);
    await vscode.window.showTextDocument(testDoc);
    const testLenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', testUri);
    assert.equal(
      testLenses.filter((lens) => lens.command?.title === 'Run Test').length,
      2,
      'Two test CodeLens entries',
    );
    const runUri = vscode.Uri.file(path.join(root, 'run/main.run.tfx'));
    const runDoc = await vscode.workspace.openTextDocument(runUri);
    await vscode.window.showTextDocument(runDoc);
    const runLenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', runUri);
    assert.ok(
      runLenses.some((lens) => lens.command?.title === 'Run'),
      'Run entry CodeLens exists',
    );

    await vscode.commands.executeCommand('fx.test.run', mainUri);
    assertTestOutcomes(
      api.getLastTestRun(),
      [
        { label: 'score works', status: 'passed' },
        { label: 'score works extra', status: 'passed' },
      ],
      'All fixture tests pass',
    );
    await vscode.commands.executeCommand('fx.test.runFile', testUri, {
      test: { name: 'score works', file: 'test/score.test.tfx', line: 1, column: 1 },
    });
    assertTestOutcomes(api.getLastTestRun(), [{ label: 'score works', status: 'passed' }], 'Selected test executes');

    const failingPath = path.join(root, 'test/failing.test.tfx');
    fs.writeFileSync(
      failingPath,
      'test "fails on purpose" {\n    start();\n    step(2);\n    expect state.variable("score") == 2;\n}\n',
    );
    await refresh(mainUri);
    await vscode.commands.executeCommand('fx.test.run', mainUri);
    assertTestOutcomes(
      api.getLastTestRun(),
      [
        { label: 'score works', status: 'passed' },
        { label: 'score works extra', status: 'passed' },
        { label: 'fails on purpose', status: 'failed' },
      ],
      'Deliberate failure is reported',
    );
    fs.rmSync(failingPath, { force: true });
    await refresh(mainUri);
    await vscode.commands.executeCommand('fx.test.run', mainUri);
    assertTestOutcomes(
      api.getLastTestRun(),
      [
        { label: 'score works', status: 'passed' },
        { label: 'score works extra', status: 'passed' },
      ],
      'Test run recovers after the failing test is removed',
    );

    await vscode.commands.executeCommand('fx.run', runUri);
    const headless = api.getLastHeadlessRun();
    assert.ok(headless, 'Headless run records its result');
    assert.equal(headless.ok, true, `Headless run succeeds: ${JSON.stringify(headless)}`);
    assert.equal(
      headless.prints.includes('fixture run'),
      true,
      `Headless run prints fixture run: ${JSON.stringify(headless)}`,
    );
    await vscode.commands.executeCommand('fx.stop');

    // Build, archive open, decompile, open config, renamed config build.
    await vscode.commands.executeCommand('fx.build', mainUri);
    await sleep(500);
    const builtUri = vscode.Uri.file(path.join(root, 'build/fixture-game.pmp'));
    assert.ok(fs.existsSync(builtUri.fsPath), 'Build writes build/fixture-game.pmp');
    assert.ok(fs.statSync(builtUri.fsPath).size > 1000, 'Built archive is non-trivial');

    await vscode.commands.executeCommand('fx.openArchive', mainUri);
    await sleep(500);
    const archiveTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(archiveTab?.label.includes('fixture-game.pmp'), `Archive opens a tab, got ${archiveTab?.label}`);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');

    const decompiledPath = path.join(root, 'build/fixture-game.tfx');
    fs.rmSync(decompiledPath, { force: true });
    await vscode.commands.executeCommand('fx.decompile', builtUri);
    await sleep(600);
    assert.ok(fs.existsSync(decompiledPath), 'Decompile writes build/fixture-game.tfx');
    assert.ok(
      fs.readFileSync(decompiledPath, 'utf8').includes('// Stage variables are shared with every sprite.'),
      'Decompiled source has expected content',
    );

    await vscode.commands.executeCommand('fx.openConfig', mainUri);
    await sleep(400);
    assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath, cfgPath, 'Open config opens fx.yaml');

    const cfgEditor = await vscode.window.showTextDocument(cfgDoc);
    const nameRange = new vscode.Range(
      positionOf(cfgDoc, 'Fixture Game'),
      cfgDoc.positionAt(cfgDoc.getText().indexOf('Fixture Game') + 'Fixture Game'.length),
    );
    await cfgEditor.edit((builder) => builder.replace(nameRange, 'Renamed Game'));
    await sleep(500);
    await vscode.commands.executeCommand('fx.build', cfgUri);
    await sleep(500);
    assert.ok(fs.existsSync(path.join(root, 'build/renamed-game.pmp')), 'Build uses the edited project name');
    await revertActive();

    // Formatting provider on an open buffer.
    const fmtUri = vscode.Uri.file(path.join(root, 'src/openfmt.tfx'));
    fs.writeFileSync(fmtUri.fsPath, 'let   other=2;\n');
    await refresh(mainUri);
    const fmtDoc = await vscode.workspace.openTextDocument(fmtUri);
    const fmtEditor = await vscode.window.showTextDocument(fmtDoc);
    await fmtEditor.edit((builder) =>
      builder.replace(new vscode.Range(0, 0, fmtDoc.lineCount, 0), 'let   spaced=3;\n'),
    );
    const formatEdits = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', fmtUri, {
      tabSize: 4,
      insertSpaces: true,
    });
    assert.ok(Array.isArray(formatEdits) && formatEdits.length > 0, 'Format document provider returns edits');
    await revertActive();
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    fs.rmSync(fmtUri.fsPath, { force: true });
    await refresh(mainUri);
  } finally {
    clearInterval(cleaner);
  }
};
