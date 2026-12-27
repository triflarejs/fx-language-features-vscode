/** Shared extension activation for the browser and Node entries. */
import * as vscode from 'vscode';
import type { FxPlatform } from '../platform/types.ts';
import { FxCommands } from './commands.ts';
import { FxDiagnostics } from './diagnostics.ts';
import { FxLog } from './logging.ts';
import { ProjectService } from './project-service.ts';
import { registerProviders } from './providers.ts';
import { FxRunner, type HeadlessRunObservation, type TestRunObservation } from './runner.ts';
import { FxSidebar } from './sidebar.ts';
import { FxStatusBar } from './status-bar.ts';

export interface FxExtensionApi {
  getLastTestRun(): TestRunObservation | null;
  getLastHeadlessRun(): HeadlessRunObservation | null;
}

export async function activateExtension(
  context: vscode.ExtensionContext,
  platform: FxPlatform,
): Promise<FxExtensionApi> {
  const log = new FxLog();
  context.subscriptions.push(log);

  const diagnostics = new FxDiagnostics();
  context.subscriptions.push(diagnostics);

  const service = new ProjectService(platform, log, diagnostics);
  service.register();
  context.subscriptions.push(service);

  registerProviders(context, log, service);

  const runner = new FxRunner(service, platform, log);
  context.subscriptions.push(runner);

  const commands = new FxCommands(service, runner, platform, log);
  commands.register(context);

  const sidebar = new FxSidebar(service, runner, commands, log);
  context.subscriptions.push(sidebar);
  const treeView = vscode.window.createTreeView('fx.project', {
    treeDataProvider: sidebar,
    showCollapseAll: true,
  });
  context.subscriptions.push(treeView);

  const statusBar = new FxStatusBar(service, runner, log);
  context.subscriptions.push(statusBar);

  log.info('Fx', `Activated Triflare Fx extension (${platform.kind}).`);
  try {
    const project = await service.getActiveProject();
    if (project) {
      void (async () => {
        try {
          await service.refreshProject(project, { explicit: false });
          await runner.refreshProjectTests(project, true);
        } catch (error) {
          log.error('Fx', 'activation:refresh', 'Could not refresh the active Fx project', error);
        }
      })();
    }
  } catch (error) {
    log.error('Fx', 'activation:discover', 'Could not discover an Fx project', error);
  }
  return {
    getLastTestRun: () => runner.getLastTestRun(),
    getLastHeadlessRun: () => runner.getLastHeadlessRun(),
  };
}
