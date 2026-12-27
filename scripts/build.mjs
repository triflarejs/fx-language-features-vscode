import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConfigSchema } from '../src/shared/config-metadata.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const require = createRequire(import.meta.url);
const coreRoot = path.dirname(require.resolve('@triflarejs/fx-core/package.json'));

function copyFile(from, to) {
  if (!existsSync(from)) throw new Error(`Missing build asset: ${from}`);
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(from, to);
}

function writeSchema() {
  const target = path.join(root, 'schemas', 'fx.schema.json');
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(buildConfigSchema(), null, 2)}\n`);
}

function nodeBuiltinImportsInMeta(metafile, outfile) {
  const output = metafile.outputs[outfile];
  if (!output) return [];
  return output.imports
    .filter((item) => item.external)
    .map((item) => item.path)
    .filter((item) => item !== 'vscode' && !item.startsWith('.') && !item.startsWith('/'));
}

function assertNoNodeBuiltins(file, label) {
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  const matches = [
    ...text.matchAll(
      /(?:from|import|require\()\s*['"](node:[^'"]+|fs|path|child_process|worker_threads|os|url|crypto)['"]/g,
    ),
  ]
    .map((match) => match[0])
    .filter((line) => !line.includes('node_modules'));
  if (matches.length > 0) {
    throw new Error(`${label} contains Node built-in imports: ${[...new Set(matches)].join(', ')}`);
  }
}

async function main() {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  writeSchema();

  const shared = {
    bundle: true,
    logLevel: 'info',
    sourcemap: false,
    minify: false,
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
  };
  const browserOptions = {
    ...shared,
    platform: 'browser',
    format: 'esm',
    target: ['es2022'],
    conditions: ['browser', 'import', 'module', 'default'],
    mainFields: ['browser', 'module', 'main'],
    loader: { '.wasm': 'file' },
  };
  const nodeOptions = {
    ...shared,
    platform: 'node',
    format: 'esm',
    target: ['node20'],
    conditions: ['node', 'import', 'module', 'default'],
    mainFields: ['module', 'main'],
    banner: {
      js: "import { createRequire as __fxCreateRequire } from 'node:module'; const require = __fxCreateRequire(import.meta.url);",
    },
  };

  const webExtension = await build({
    ...browserOptions,
    entryPoints: [path.join(root, 'src', 'extension', 'web.ts')],
    outfile: path.join(dist, 'web', 'extension.js'),
    external: ['vscode'],
    metafile: true,
  });
  const webImports = nodeBuiltinImportsInMeta(webExtension.metafile, path.join(dist, 'web', 'extension.js'));
  if (webImports.length > 0) {
    throw new Error(`Web extension has unexpected external imports: ${webImports.join(', ')}`);
  }
  assertNoNodeBuiltins(path.join(dist, 'web', 'extension.js'), 'Web extension');

  const webWorker = await build({
    ...browserOptions,
    entryPoints: [path.join(coreRoot, 'dist', 'runtime', 'web', 'worker.js')],
    outfile: path.join(dist, 'web', 'fx-runtime-worker.js'),
    metafile: true,
  });
  const workerImports = nodeBuiltinImportsInMeta(webWorker.metafile, path.join(dist, 'web', 'fx-runtime-worker.js'));
  if (workerImports.length > 0) {
    throw new Error(`Web worker has unexpected external imports: ${workerImports.join(', ')}`);
  }
  assertNoNodeBuiltins(path.join(dist, 'web', 'fx-runtime-worker.js'), 'Web worker');

  await build({
    ...nodeOptions,
    entryPoints: [path.join(root, 'src', 'extension', 'node.ts')],
    outfile: path.join(dist, 'node', 'extension.js'),
    external: ['vscode'],
  });
  await build({
    ...nodeOptions,
    entryPoints: [path.join(root, 'src', 'platform', 'node-child.ts')],
    outfile: path.join(dist, 'node', 'child.js'),
  });

  copyFile(
    path.join(coreRoot, 'vendor', 'browser', 'scratch-vm.js'),
    path.join(dist, 'web', 'vendor', 'scratch-vm.js'),
  );
  copyFile(
    path.join(coreRoot, 'vendor', 'browser', 'iframe-extension-worker.js'),
    path.join(dist, 'web', 'vendor', 'iframe-extension-worker.js'),
  );
  // The vendored VM starts extension workers relative to the worker script
  // URL, so the chunk tree also belongs next to the bundled runtime worker.
  cpSync(path.join(coreRoot, 'vendor', 'browser', 'js'), path.join(dist, 'web', 'js'), {
    recursive: true,
  });
  cpSync(path.join(coreRoot, 'vendor', 'browser', 'js'), path.join(dist, 'web', 'vendor', 'js'), {
    recursive: true,
  });
  let quickJsWasm = path.join(
    root,
    'node_modules',
    '@jitl',
    'quickjs-wasmfile-release-sync',
    'dist',
    'emscripten-module.wasm',
  );
  try {
    const quickJsPackage = require.resolve('@jitl/quickjs-wasmfile-release-sync/package.json');
    quickJsWasm = path.join(path.dirname(quickJsPackage), 'dist', 'emscripten-module.wasm');
  } catch {
    // Keep the hoisted node_modules fallback above.
  }
  copyFile(quickJsWasm, path.join(dist, 'web', 'emscripten-module.wasm'));
  copyFile(quickJsWasm, path.join(dist, 'node', 'emscripten-module.wasm'));
  copyFile(
    path.join(coreRoot, 'vendor', 'pm-vm-dist', 'dist', 'scratch-vm.js'),
    path.join(dist, 'node', 'vendor', 'pm-vm-dist', 'dist', 'scratch-vm.js'),
  );
  copyFile(
    path.join(coreRoot, 'vendor', 'pm-vm-dist', 'dist', 'iframe-extension-worker.js'),
    path.join(dist, 'node', 'vendor', 'pm-vm-dist', 'dist', 'iframe-extension-worker.js'),
  );
  const nodeVmWorkerDir = path.join(coreRoot, 'vendor', 'pm-vm-dist', 'dist', 'js');
  if (existsSync(nodeVmWorkerDir)) {
    cpSync(nodeVmWorkerDir, path.join(dist, 'node', 'vendor', 'pm-vm-dist', 'dist', 'js'), {
      recursive: true,
    });
  }

  for (const folder of ['web', 'node']) {
    const outputFolder = path.join(dist, folder);
    console.log(`Built ${folder} output in ${path.relative(root, outputFolder)}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
