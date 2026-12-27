import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'rstack/test';

import { fxEngine } from '../../src/engine/engine.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtureRoot = path.join(root, 'test/fixtures/project');

function loadFixture(): Array<{ path: string; bytes: Uint8Array }> {
  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  const walk = (dir: string, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, relative);
      else files.push({ path: relative, bytes: new Uint8Array(fs.readFileSync(full)) });
    }
  };
  walk(fixtureRoot);
  return files;
}

interface FixtureCheckReport {
  ok: boolean;
  diagnostics: unknown[];
  config: { name?: string };
  fx: { version?: unknown };
  tests: string[];
  runs: string[];
  extensions: Array<{ id?: string; blocks: unknown[] }>;
}

const files = loadFixture();
const runtimeOptions = {
  child: { fsRead: [path.join(root, 'node_modules'), fixtureRoot] },
};

test('engine checks the fixture project without diagnostics', async () => {
  const report = (await fxEngine.check(files)) as unknown as FixtureCheckReport;
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.config.name, 'Fixture Game');
  assert.equal(report.fx.version, undefined);
  assert.deepEqual(report.tests, ['test/score.test.tfx']);
  assert.deepEqual(report.runs, ['run/main.run.tfx']);
  const extension = report.extensions.find((item) => item.id === 'fixtureTools');
  assert.ok(extension);
  assert.equal(extension.blocks.length, 2);
});

test('engine analysis, format, lint, fix, and sessions work', () => {
  const analysis = fxEngine.analyze(files);
  assert.ok(analysis.symbols.some((symbol) => symbol.name === 'doubleScore' && symbol.kind === 'function'));
  assert.ok(analysis.symbols.some((symbol) => symbol.kind === 'test' && symbol.name === 'score works'));
  assert.equal(fxEngine.format('let x=1;'), 'let x = 1;\n');
  const bad = 'sprite "Cat" {\n    when greenFlag {\n        missing = 1;\n    }\n}\n';
  const config = { fx: { lint: { extends: 'recommended', rules: {} } } };
  const diagnostics = fxEngine.lint(bad, { path: 'src/main.tfx', config });
  assert.ok(diagnostics.some((item: { ruleId?: string }) => item.ruleId === 'FX204'));
  const fixed = fxEngine.fix(bad, { path: 'src/main.tfx', config });
  assert.ok(fixed.includes('let missing = 0;'));
  const session = fxEngine.createSession(files);
  const update = session.update([{ path: 'src/extra.tfx', text: 'let extra = 1;\n' }]);
  assert.equal(update.affected, true);
  assert.ok(session.snapshot().length > files.length);
  assert.ok(session.files.some((file) => file.includes('extra.tfx')));
});

test('engine builds a valid archive and decompiles it', async () => {
  const result = await fxEngine.build(files);
  assert.ok(result.archive.length > 0);
  assert.ok(result.assets.size >= 1);
  assert.ok(result.project.targets.some((target) => target.name === 'Cat'));
  const decompiled = await fxEngine.decompile(result.archive);
  assert.ok(decompiled.includes('sprite "Cat"'));
});

test('engine runs one exact selected test and a headless run', async () => {
  const report = await fxEngine.test(files, {
    testSelection: [{ file: 'test/score.test.tfx', name: 'score works' }],
    ...runtimeOptions,
  });
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.equal(report.counts?.tests, 1);
  assert.equal(report.files.length, 1);
  assert.equal(report.files[0]?.tests[0]?.name, 'score works');
  assert.equal(report.files[0]?.tests[0]?.status, 'passed');

  const runReport = await fxEngine.run(files, runtimeOptions);
  assert.equal(runReport.ok, true);
  assert.equal(runReport.exitCode, 0);
  assert.deepEqual(runReport.prints, ['fixture run']);
});

test('engine reports config errors with source locations', () => {
  const diagnostics = fxEngine.validateConfig('project:\n  name: [\n', 'fx.yaml');
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.code, 'FX000');
  assert.equal(diagnostics[0]?.line, 3);
  assert.equal(diagnostics[0]?.column, 1);
  const parsed = fxEngine.parseConfig('project:\n  name: Demo\n');
  assert.equal(parsed.project.name, 'Demo');
});
