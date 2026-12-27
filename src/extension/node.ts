/** Desktop and remote extension entry. */
import type * as vscode from 'vscode';
import { createNodePlatform } from '../platform/node.ts';
import { activateExtension } from './extension.ts';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  await activateExtension(context, createNodePlatform(context));
}

export function deactivate(): void {
  // Extension helpers clean up through context.subscriptions.
}
