/** VS Code Web extension entry. */
import type * as vscode from 'vscode';
import { createBrowserPlatform } from '../platform/browser.ts';
import { activateExtension } from './extension.ts';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  await activateExtension(context, createBrowserPlatform(context));
}

export function deactivate(): void {
  // Extension helpers clean up through context.subscriptions.
}
