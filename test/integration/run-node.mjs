/** Node integration check: built child, VM bundle, WebAssembly asset, and Web bundle safety. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as runCoreTest, run as runCoreRun } from '@triflarejs/fx-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dist = path.join(root, 'dist');
const fixtureRoot = path.join(root, 'test/fixtures/project');

function requireFile(relativePath, minBytes = 1) {
  const full = path.join(root, relativePath);
  assert.ok(fs.existsSync(full), `Missing build asset: ${relativePath}`);
  const stat = fs.statSync(full);
  assert.ok(stat.size >= minBytes, `Build asset is too small: ${relativePath} (${stat.size} bytes)`);
  return full;
}

function loadFixture() {
  const files = [];
  const walk = (dir, prefix = '') => {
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

function checkWebBundle() {
  const extension = requireFile('dist/web/extension.js', 1000);
  const worker = requireFile('dist/web/fx-runtime-worker.js', 1000);
  requireFile('dist/web/emscripten-module.wasm', 100_000);
  requireFile('dist/web/vendor/scratch-vm.js', 1_000_000);
  requireFile('dist/web/vendor/iframe-extension-worker.js', 1000);
  for (const file of [extension, worker]) {
    const text = fs.readFileSync(file, 'utf8');
    const builtins = [
      ...text.matchAll(
        /(?:from|import|require\()\s*['"](node:[^'"]+|fs|path|child_process|worker_threads|os|url)['"]/g,
      ),
    ]
      .map((match) => match[1])
      .filter((name) => name !== undefined);
    assert.deepEqual(builtins, [], `${path.relative(root, file)} contains Node built-in imports`);
  }
}

async function main() {
  if (!fs.existsSync(dist)) {
    throw new Error('dist/ is missing. Run "npm run build" first.');
  }
  const childEntry = requireFile('dist/node/child.js', 1000);
  const wasm = requireFile('dist/node/emscripten-module.wasm', 100_000);
  const vmBundlePath = requireFile('dist/node/vendor/pm-vm-dist/dist/scratch-vm.js', 1_000_000);
  const extensionEntry = requireFile('dist/node/extension.js', 1000);
  assert.ok(fs.statSync(wasm).size > 0);
  assert.ok(fs.statSync(childEntry).size > 0);
  assert.ok(fs.statSync(extensionEntry).size > 0);
  assert.ok(fs.existsSync(path.join(root, 'dist/node/vendor/pm-vm-dist/dist/iframe-extension-worker.js')));
  checkWebBundle();

  const files = loadFixture();
  const runtimeOptions = {
    child: { entry: childEntry, fsRead: [path.join(root, 'dist'), root] },
    vmBundle: new Uint8Array(fs.readFileSync(vmBundlePath)),
    vmBundlePath,
  };

  const report = await runCoreTest(files, {
    ...runtimeOptions,
    testSelection: [{ file: 'test/score.test.tfx', name: 'score works' }],
  });
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.equal(report.files.length, 1, 'Exact selection must run one file');
  assert.equal(report.files[0]?.tests.length, 1, 'Exact selection must run one test');
  assert.equal(report.files[0]?.tests[0]?.name, 'score works');
  assert.equal(report.files[0]?.tests[0]?.status, 'passed');

  const allReport = await runCoreTest(files, runtimeOptions);
  assert.equal(allReport.ok, true, JSON.stringify(allReport.diagnostics));
  assert.equal(allReport.files[0]?.tests.length, 2, 'All tests should include both fixture tests');

  const runReport = await runCoreRun(files, {
    ...runtimeOptions,
    entry: 'run/main.run.tfx',
  });
  assert.equal(runReport.ok, true, JSON.stringify(runReport.diagnostics));
  assert.equal(runReport.exitCode, 0);
  assert.deepEqual(runReport.prints, ['fixture run']);

  console.log('Node integration passed: built child, VM bundle, WebAssembly asset, and Web bundle checks.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
