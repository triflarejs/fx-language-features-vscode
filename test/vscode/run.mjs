/** Run the real VS Code integration suite against an installed VS Code (or test-electron download). */
import { runTests } from '@vscode/test-electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const executable = process.env.VSCODE_EXECUTABLE_PATH || '/usr/share/code/code';
const suite = process.env.FX_VSCODE_SUITE || path.join(root, 'test/vscode/suite.cjs');
const keep = process.env.FX_VSCODE_KEEP === '1';

async function main() {
  if (!fs.existsSync(executable)) {
    throw new Error(
      `VS Code executable not found at ${executable}. Set VSCODE_EXECUTABLE_PATH to your VS Code binary.`,
    );
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-vscode-'));
  const projectDir = path.join(tempRoot, 'project');
  fs.cpSync(path.join(root, 'test/fixtures/project'), projectDir, { recursive: true });
  const args = [
    projectDir,
    '--disable-extensions',
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-gpu',
    '--no-sandbox',
    `--user-data-dir=${path.join(tempRoot, 'user')}`,
    `--extensions-dir=${path.join(tempRoot, 'extensions')}`,
  ];
  if (process.env.FX_VSCODE_DEBUG) args.push('--remote-debugging-port=9333');
  try {
    await runTests({
      vscodeExecutablePath: executable,
      extensionDevelopmentPath: root,
      extensionTestsPath: suite,
      extensionTestsEnv: {
        FX_PROJECT_DIR: projectDir,
        FX_EXTENSION_ROOT: root,
      },
      launchArgs: args,
    });
  } finally {
    if (keep) console.log(`Kept fixture copy at ${projectDir}`);
    else fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
