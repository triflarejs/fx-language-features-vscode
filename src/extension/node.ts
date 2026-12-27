/** Desktop and remote extension entry. */
import type * as vscode from 'vscode';
import { createNodePlatform } from '../platform/node.ts';
import { activateExtension, type FxExtensionApi } from './extension.ts';

export async function activate(context: vscode.ExtensionContext): Promise<FxExtensionApi> {
  return activateExtension(context, createNodePlatform(context));
}

export function deactivate(): void {
  // Extension helpers clean up through context.subscriptions.
}
