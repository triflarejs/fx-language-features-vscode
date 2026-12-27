/** Browser (VS Code Web) platform: extension-resource URLs for the worker and VM. */
import * as vscode from 'vscode';
import type { FxPlatform } from './types.ts';

export function createBrowserPlatform(context: vscode.ExtensionContext): FxPlatform {
  const workerUrl = vscode.Uri.joinPath(context.extensionUri, 'dist', 'web', 'fx-runtime-worker.js').toString(true);
  const vmBundleUrl = vscode.Uri.joinPath(context.extensionUri, 'dist', 'web', 'vendor', 'scratch-vm.js').toString(
    true,
  );
  return {
    kind: 'web',
    supportsPrompts: typeof SharedArrayBuffer === 'function',
    executionOptions: () => ({ workerUrl, vmBundleUrl }),
  };
}
