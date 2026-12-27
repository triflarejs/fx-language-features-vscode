import assert from 'node:assert/strict';
import { test } from 'rstack/test';

import { minimalTextEdits, configSuggestionEdit, disableRuleEdit } from '../../src/shared/edits.ts';
import { detectEol, formatDocumentText, normalizeEol } from '../../src/shared/format.ts';
import { globToRegExp, matchesGlob, runPatternFromConfig, testPatternFromConfig } from '../../src/shared/glob.ts';
import { createOutputReporter } from '../../src/shared/log-reporter.ts';
import {
  coreSpanToRange,
  diagnosticRange,
  offsetAt,
  offsetsToRange,
  positionAt,
  wordAt,
} from '../../src/shared/locations.ts';
import {
  encodeBase64,
  packageHtml,
  packageReadme,
  packageZipBytes,
  zipEntries,
  zipEntryText,
} from '../../src/shared/package-templates.ts';
import {
  basenamePath,
  dirnamePath,
  isIgnoredEntry,
  isInsidePath,
  nearestRoot,
  normalizePath,
  relativePath,
  resolvePath,
  uriStringToPath,
} from '../../src/shared/paths.ts';
import { parseVersion, satisfiesRange, fxVersionState, VERIFIED_FX_RANGE } from '../../src/shared/semver.ts';
import { defaultBuildPath, defaultPackagePath, formatDuration, projectSlug, slugify } from '../../src/shared/slug.ts';

test('paths map nested, multi-root, and virtual URIs', () => {
  assert.equal(normalizePath('/a/b/../c/./d'), '/a/c/d');
  assert.equal(relativePath('/workspace/game', '/workspace/game/src/main.tfx'), 'src/main.tfx');
  assert.equal(relativePath('/workspace/game', '/workspace/other/src/main.tfx'), null);
  assert.equal(relativePath('/workspace/game', '/workspace/game'), '');
  assert.equal(resolvePath('/workspace/game', 'src/main.tfx'), '/workspace/game/src/main.tfx');
  assert.equal(isInsidePath('/workspace/game', '/workspace/game/src/main.tfx'), true);
  assert.equal(isInsidePath('/workspace/game', '/workspace/game2/src/main.tfx'), false);
  assert.equal(
    nearestRoot('/workspace/game/sub/src/a.tfx', ['/workspace', '/workspace/game', '/workspace/game/sub']),
    '/workspace/game/sub',
  );
  assert.equal(nearestRoot('/workspace/other/a.tfx', ['/workspace/game']), null);
  assert.equal(dirnamePath('/workspace/game/src/main.tfx'), '/workspace/game/src');
  assert.equal(basenamePath('/workspace/game/src/main.tfx'), 'main.tfx');
  const virtualPath = uriStringToPath('vscode-vfs://github/owner/repo/project/src/main.tfx');
  assert.equal(virtualPath, '/owner/repo/project/src/main.tfx');
  assert.equal(relativePath('/owner/repo/project', virtualPath ?? ''), 'src/main.tfx');
  assert.equal(relativePath('/workspace/project-a', '/workspace/project-b/src/main.tfx'), null);
});

test('file walk ignore list matches the CLI rules', () => {
  for (const dir of ['node_modules', '.git', '.hg', '.svn', '.fx', 'build', 'dist', 'coverage', '.cache', '.hidden']) {
    assert.equal(isIgnoredEntry(dir, true), true, dir);
  }
  assert.equal(isIgnoredEntry('src', true), false);
  assert.equal(isIgnoredEntry('.gitignore', false), false);
  assert.equal(isIgnoredEntry('.env', false), true);
  assert.equal(isIgnoredEntry('main.tfx', false), false);
});

test('glob patterns match test and run files', () => {
  assert.equal(matchesGlob('test/score.test.tfx', 'test/**/*.test.tfx'), true);
  assert.equal(matchesGlob('test/nested/score.test.tfx', 'test/**/*.test.tfx'), true);
  assert.equal(matchesGlob('test/score.tfx', 'test/**/*.test.tfx'), false);
  assert.equal(matchesGlob('run/main.run.tfx', 'run/**/*.run.tfx'), true);
  assert.equal(matchesGlob('src/test.tfx', 'test/**/*.test.tfx'), false);
  assert.equal(globToRegExp('src/*.{tfx,txt}').test('src/a.tfx'), true);
  assert.equal(testPatternFromConfig(null), 'test/**/*.test.tfx');
  assert.equal(testPatternFromConfig({ tests: { pattern: 'custom/**/*.tfx' } }), 'custom/**/*.tfx');
  assert.equal(runPatternFromConfig({ run: { pattern: 'jobs/*.tfx' } }), 'jobs/*.tfx');
  assert.equal(runPatternFromConfig({ run: false }), 'run/**/*.run.tfx');
});

test('locations convert core 1-based spans to VS Code ranges', () => {
  const range = coreSpanToRange({ line: 14, column: 9, length: 0 });
  assert.deepEqual(range, {
    start: { line: 13, character: 8 },
    end: { line: 13, character: 9 },
  });
  const exclusive = coreSpanToRange({ line: 1, column: 1, endLine: 1, endColumn: 4 });
  assert.deepEqual(exclusive, {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 3 },
  });
  assert.equal(coreSpanToRange({ line: null }), null);
  const emptyLine = diagnosticRange({ line: 3, column: 1 }, 'a\nb\n');
  assert.deepEqual(emptyLine.start, { line: 2, character: 0 });
  const text = 'let x = 1;\nlet y = 2;\n';
  assert.equal(offsetAt(text, { line: 1, character: 4 }), 15);
  assert.deepEqual(positionAt(text, 15), { line: 1, character: 4 });
  assert.deepEqual(offsetsToRange(text, 4, 5), {
    start: { line: 0, character: 4 },
    end: { line: 0, character: 5 },
  });
  const word = wordAt(text, { line: 0, character: 5 });
  assert.deepEqual(word, { word: 'x', start: 4, end: 5 });
});

test('slug, paths, and durations follow CLI rules', () => {
  assert.equal(slugify('My Game!'), 'my-game');
  assert.equal(slugify('  Hello___World  '), 'hello-world');
  assert.equal(slugify('!!!'), 'project');
  assert.equal(projectSlug('Fixture Game', 'folder'), 'fixture-game');
  assert.equal(projectSlug(undefined, 'My Folder'), 'my-folder');
  assert.equal(defaultBuildPath('My Game'), 'build/my-game.pmp');
  assert.equal(defaultPackagePath('game', 'zip'), 'build/game.zip');
  assert.equal(defaultPackagePath('game', 'html'), 'build/game.html');
  assert.equal(formatDuration(950), '950ms');
  assert.equal(formatDuration(1500), '1.50s');
  assert.equal(formatDuration(65_000), '1m 5s');
});

test('semver checks fx.version against the verified range', () => {
  assert.equal(parseVersion('3.0.0')?.major, 3);
  assert.equal(parseVersion('v3.1.2-beta.1')?.prerelease, 'beta.1');
  assert.equal(parseVersion('nope'), null);
  assert.equal(satisfiesRange('3.0.0', VERIFIED_FX_RANGE), true);
  assert.equal(satisfiesRange('3.9.9', VERIFIED_FX_RANGE), true);
  assert.equal(satisfiesRange('4.0.0', VERIFIED_FX_RANGE), false);
  assert.equal(satisfiesRange('2.9.0', VERIFIED_FX_RANGE), false);
  assert.equal(satisfiesRange('3.1.0', '^3.0.0'), true);
  assert.equal(satisfiesRange('4.0.0', '^3.0.0'), false);
  assert.equal(satisfiesRange('1.2.9', '~1.2.0'), true);
  assert.equal(satisfiesRange('1.3.0', '~1.2.0'), false);
  assert.equal(satisfiesRange('2.5.0', '>=2.0.0 <3.0.0 || 4.0.0'), true);
  assert.equal(satisfiesRange('bad', VERIFIED_FX_RANGE), false);
  assert.deepEqual(fxVersionState({ fx: { version: '3.0.0' } }).verified, true);
  assert.deepEqual(fxVersionState({ fx: { version: '4.0.0' } }).verified, false);
  assert.equal(fxVersionState(null).verified, true);
});

test('minimal edits and config fixes only touch changed text', () => {
  const oldText = 'sprite "Cat" {\n    when greenFlag {\n        missing = 1;\n    }\n}\n';
  const newText = 'sprite "Cat" {\n    let missing = 0;\n    when greenFlag {\n        missing = 1;\n    }\n}\n';
  const edits = minimalTextEdits(oldText, newText);
  assert.equal(edits.length, 1);
  const edit = edits[0];
  assert.ok(edit);
  assert.equal((oldText as string) === (newText as string), false);
  const startOffset = offsetAt(oldText, edit.range.start);
  const endOffset = offsetAt(oldText, edit.range.end);
  const result = oldText.slice(0, startOffset) + edit.newText + oldText.slice(endOffset);
  assert.equal(result, newText);
  assert.deepEqual(minimalTextEdits('same', 'same'), []);

  const yaml = 'project:\n  interpolate: true\n';
  const configEdit = configSuggestionEdit(yaml, {
    severity: 'warning',
    code: 'FX711',
    message: 'old spelling',
    file: 'fx.yaml',
    line: 2,
    column: 3,
    key: 'interpolate',
    suggestion: 'interpolation',
  });
  assert.ok(configEdit);
  assert.equal(configEdit.newText, 'interpolation');
  assert.equal(configEdit.range.start.line, 1);
  assert.equal(configEdit.range.start.character, 2);

  const disable = disableRuleEdit(oldText, 3, 'FX204');
  assert.ok(disable);
  assert.equal(disable.newText, '        // fx-lint-disable-next-line FX204\n');
  assert.equal(disable.range.start.line, 2);
  assert.equal(disable.range.start.character, 0);
});

test('formatting preserves line endings', () => {
  assert.equal(detectEol('a\r\nb\r\n'), '\r\n');
  assert.equal(detectEol('a\nb\n'), '\n');
  assert.equal(normalizeEol('a\nb\n', '\r\n'), 'a\r\nb\r\n');
  const formatted = formatDocumentText('let x=1;\r\n');
  assert.equal(formatted, 'let x = 1;\r\n');
  const lf = formatDocumentText('let y=2;\n');
  assert.equal(lf, 'let y = 2;\n');
});

test('libconsole reporter writes server log lines to the sink', async () => {
  const scope = globalThis as unknown as { process?: unknown };
  const original = scope.process;
  let chunks = '';
  let reporter: ReturnType<typeof createOutputReporter> | undefined;
  delete scope.process;
  try {
    reporter = createOutputReporter((chunk) => {
      chunks += chunk;
    });
  } finally {
    if (original === undefined) delete scope.process;
    else scope.process = original;
  }
  assert.ok(reporter);
  reporter.log.info('hello log');
  reporter.log.warn('careful');
  reporter.log.error('broken');
  await reporter.flush();
  assert.match(chunks, /\binfo\s+hello log\n/u);
  assert.match(chunks, /\bwarn\s+careful\n/u);
  assert.match(chunks, /\berror\s+broken\n/u);
  assert.equal(chunks.includes('\u001b'), false);
});

test('package templates match the CLI output', async () => {
  const archive = new Uint8Array([1, 2, 3, 4, 250]);
  assert.equal(encodeBase64(archive), Buffer.from(archive).toString('base64'));
  assert.equal(encodeBase64(new Uint8Array([])), '');
  const zip = await packageZipBytes(archive, 'game');
  const entries = await zipEntries(archive, 'game');
  assert.deepEqual(entries, ['README.txt', 'game.pmp']);
  assert.equal(await zipEntryText(archive, 'game'), packageReadme('game'));
  assert.equal(packageReadme('game'), 'Packaged with Triflare Fx.\nLoad game.pmp in the PenguinMod editor.\n');
  const html = packageHtml(archive, 'game');
  assert.equal(html.includes('<title>game</title>'), true);
  assert.equal(html.includes('download="game.pmp"'), true);
  assert.equal(html.includes('data:application/octet-stream;base64,'), true);
  assert.ok(zip.length > 0);
});
