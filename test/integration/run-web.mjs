/** Browser integration check: Web Worker runtime, VM bundle, QuickJS WebAssembly, and Worker protocol. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtureRoot = path.join(root, 'test/fixtures/project');

function loadFixture() {
  const files = [];
  const walk = (dir, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, relative);
      else files.push({ path: relative, base64: fs.readFileSync(full).toString('base64') });
    }
  };
  walk(fixtureRoot);
  return files;
}

async function loadPlaywright() {
  try {
    const local = await import('playwright');
    if (local.chromium) return local;
  } catch {
    // Try the global installation next.
  }
  try {
    const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    const globalEntry = path.join(globalRoot, 'playwright', 'index.mjs');
    if (fs.existsSync(globalEntry)) {
      const global = await import(pathToFileURL(globalEntry).href);
      if (global.chromium) return global;
    }
  } catch {
    // Fall through to the clear error below.
  }
  throw new Error('Playwright is required for the Web integration check. Install playwright and its Chromium browser.');
}

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.tfx': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

async function bundleWebHarness(tmpDir) {
  const pageEntry = path.join(tmpDir, 'harness-entry.js');
  fs.writeFileSync(pageEntry, `import { test, run } from '@triflarejs/fx-core';\nwindow.fxHarness = { test, run };\n`);
  await build({
    entryPoints: [pageEntry],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['es2022'],
    conditions: ['browser', 'import', 'module', 'default'],
    mainFields: ['browser', 'module', 'main'],
    nodePaths: [path.join(root, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
    legalComments: 'none',
    outfile: path.join(tmpDir, 'harness.js'),
  });

  const workerEntry = path.join(tmpDir, 'worker-entry.js');
  fs.writeFileSync(
    workerEntry,
    `import { analyzeProject } from '@triflarejs/fx-core';\nself.onmessage = (event) => {\n  try {\n    const files = event.data.map((file) => ({\n      path: file.path,\n      bytes: Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0)),\n    }));\n    const analysis = analyzeProject(files);\n    self.postMessage({ ok: true, symbols: analysis.symbols.length });\n  } catch (error) {\n    self.postMessage({ ok: false, message: String(error && error.message ? error.message : error) });\n  }\n};\n`,
  );
  await build({
    entryPoints: [workerEntry],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['es2022'],
    conditions: ['browser', 'import', 'module', 'default'],
    mainFields: ['browser', 'module', 'main'],
    nodePaths: [path.join(root, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
    legalComments: 'none',
    outfile: path.join(tmpDir, 'quickjs-worker.js'),
  });
}

function isWithin(base, target) {
  const relative = path.relative(base, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function startServer(tmpDir) {
  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(requestUrl.pathname);
    const file =
      pathname === '/' || pathname === '/index.html'
        ? null
        : pathname === '/harness.js'
          ? path.join(tmpDir, 'harness.js')
          : pathname === '/dist/web/fx-quickjs-test-worker.js'
            ? path.join(tmpDir, 'quickjs-worker.js')
            : path.resolve(root, `.${pathname}`);
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (pathname === '/') {
      response.writeHead(200, { 'Content-Type': MIME['.html'] });
      response.end(
        '<!doctype html><html><head><meta charset="utf-8"><title>Fx Web Integration</title></head><body><script type="module" src="/harness.js"></script></body></html>',
      );
      return;
    }
    if (file === null || (!isWithin(root, file) && !isWithin(tmpDir, file))) {
      response.writeHead(404);
      response.end('Not found');
      return;
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404);
      response.end('Not found');
      return;
    }
    response.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: address.port });
    });
  });
}

async function main() {
  const required = [
    'dist/web/extension.js',
    'dist/web/fx-runtime-worker.js',
    'dist/web/emscripten-module.wasm',
    'dist/web/vendor/scratch-vm.js',
    'dist/web/vendor/iframe-extension-worker.js',
  ];
  for (const relative of required) {
    assert.ok(fs.existsSync(path.join(root, relative)), `Missing build asset: ${relative}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-web-integration-'));
  let browser;
  let server;
  try {
    await bundleWebHarness(tmpDir);
    const playwright = await loadPlaywright();
    const started = await startServer(tmpDir);
    server = started.server;
    const baseUrl = `http://127.0.0.1:${started.port}`;
    browser = await playwright.chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(message.text());
    });
    await page.goto(`${baseUrl}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.fxHarness), undefined, { timeout: 15000 });

    const files = loadFixture();
    const report = await page.evaluate(
      async ({ inputFiles, workerUrl, vmBundleUrl }) => {
        const decode = (base64) => {
          const binary = atob(base64);
          const bytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
          return bytes;
        };
        const projectFiles = inputFiles.map((file) => ({ path: file.path, bytes: decode(file.base64) }));
        return window.fxHarness.test(projectFiles, {
          workerUrl,
          vmBundleUrl,
          testSelection: [{ file: 'test/score.test.tfx', name: 'score works' }],
        });
      },
      {
        inputFiles: files,
        workerUrl: `${baseUrl}/dist/web/fx-runtime-worker.js`,
        vmBundleUrl: `${baseUrl}/dist/web/vendor/scratch-vm.js`,
      },
    );
    assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
    assert.equal(report.files.length, 1, 'Exact selection must run one file');
    assert.equal(report.files[0]?.tests.length, 1, 'Exact selection must run one test');
    assert.equal(report.files[0]?.tests[0]?.name, 'score works');
    assert.equal(report.files[0]?.tests[0]?.status, 'passed');

    const runReport = await page.evaluate(
      async ({ inputFiles, workerUrl, vmBundleUrl }) => {
        const decode = (base64) => {
          const binary = atob(base64);
          const bytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
          return bytes;
        };
        const projectFiles = inputFiles.map((file) => ({ path: file.path, bytes: decode(file.base64) }));
        return window.fxHarness.run(projectFiles, {
          workerUrl,
          vmBundleUrl,
          entry: 'run/main.run.tfx',
        });
      },
      {
        inputFiles: files,
        workerUrl: `${baseUrl}/dist/web/fx-runtime-worker.js`,
        vmBundleUrl: `${baseUrl}/dist/web/vendor/scratch-vm.js`,
      },
    );
    assert.equal(runReport.ok, true, JSON.stringify(runReport.diagnostics));
    assert.equal(runReport.exitCode, 0);
    assert.deepEqual(runReport.prints, ['fixture run']);

    const quickJsResult = await page.evaluate(
      ({ inputFiles, workerUrl }) =>
        new Promise((resolve, reject) => {
          const worker = new Worker(workerUrl, { type: 'module' });
          const timer = setTimeout(() => {
            worker.terminate();
            reject(new Error('QuickJS worker timed out'));
          }, 15000);
          worker.onmessage = (event) => {
            clearTimeout(timer);
            worker.terminate();
            resolve(event.data);
          };
          worker.onerror = (event) => {
            clearTimeout(timer);
            worker.terminate();
            reject(new Error(event.message || 'QuickJS worker failed'));
          };
          worker.postMessage(inputFiles);
        }),
      {
        inputFiles: files,
        workerUrl: `${baseUrl}/dist/web/fx-quickjs-test-worker.js`,
      },
    );
    assert.equal(quickJsResult.ok, true, JSON.stringify(quickJsResult));
    assert.ok(quickJsResult.symbols > 0, 'QuickJS worker should analyze the fixture project');
    assert.deepEqual(pageErrors, [], `Browser errors: ${pageErrors.join(' | ')}`);
    console.log('Web integration passed: worker runtime, VM bundle, QuickJS WebAssembly, and conformance checks.');
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
