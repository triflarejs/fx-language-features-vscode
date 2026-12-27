/** Status bar item with project diagnostics, tooltip, and action quick pick. */
import * as vscode from 'vscode';
import { BUNDLED_CORE_VERSION, VERIFIED_FX_TEXT } from '../shared/semver.ts';
import type { ProjectService } from './project-service.ts';
import type { FxRunner } from './runner.ts';
import type { FxLog } from './logging.ts';

interface QuickAction extends vscode.QuickPickItem {
  command: string;
}

export class FxStatusBar implements vscode.Disposable {
  private readonly service: ProjectService;
  private readonly runner: FxRunner;
  private readonly log: FxLog;
  private readonly statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  private readonly disposables: vscode.Disposable[] = [];

  constructor(service: ProjectService, runner: FxRunner, log: FxLog) {
    this.service = service;
    this.runner = runner;
    this.log = log;
    this.statusBarItem.command = 'fx.statusMenu';
    this.disposables.push(
      vscode.commands.registerCommand('fx.statusMenu', async () => {
        await this.showMenu();
      }),
      this.service.onDidChange(() => void this.refresh()),
      this.runner.onDidChange(() => void this.refresh()),
      vscode.window.onDidChangeActiveTextEditor(() => void this.refresh()),
      this.statusBarItem,
    );
    void this.refresh();
  }

  async refresh(): Promise<void> {
    try {
      const project = await this.service.getActiveProject();
      const active = this.runner.activeInfo;
      if (active) {
        this.statusBarItem.text = `$(sync~spin) Fx: ${active.label}`;
        this.statusBarItem.tooltip = `Fx ${active.kind} running: ${active.label}`;
        this.statusBarItem.show();
        return;
      }
      if (!project) {
        this.statusBarItem.text = 'Fx';
        this.statusBarItem.tooltip = 'No Fx project is open.';
        this.statusBarItem.show();
        return;
      }
      const errors = project.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
      const warnings = project.diagnostics.filter((diagnostic) => diagnostic.severity === 'warning').length;
      const parts: string[] = [];
      if (errors > 0) parts.push(`$(error) ${errors}`);
      if (warnings > 0) parts.push(`$(warning) ${warnings}`);
      if (parts.length === 0) parts.push(project.checkRunning ? '$(sync~spin)' : '$(check)');
      this.statusBarItem.text = `${parts.join(' ')} Fx`;
      const tooltip = new vscode.MarkdownString();
      tooltip.appendMarkdown(`**${project.name}**\n\n`);
      tooltip.appendMarkdown(`Root: \`${project.rootUri.path}\`\n\n`);
      tooltip.appendMarkdown(`Config: \`${project.configFile ?? 'none (defaults)'}\`\n\n`);
      tooltip.appendMarkdown(`Fx Core: ${BUNDLED_CORE_VERSION} (verified for ${VERIFIED_FX_TEXT})\n\n`);
      if (project.config.version.requested) {
        tooltip.appendMarkdown(
          `Project fx.version: ${project.config.version.requested}${project.config.version.verified ? ' (verified)' : ' (not verified)'}\n\n`,
        );
      }
      if (project.config.version.message) tooltip.appendMarkdown(`${project.config.version.message}\n\n`);
      tooltip.appendMarkdown(
        `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`,
      );
      this.statusBarItem.tooltip = tooltip;
      this.statusBarItem.show();
    } catch (error) {
      this.log.error('Fx', 'statusBar', 'Could not update the Fx status bar item', error);
    }
  }

  private async showMenu(): Promise<void> {
    const actions: QuickAction[] = [
      { label: 'Check Project', description: 'Run Fx check and update Problems', command: 'fx.check' },
      { label: 'Build Project', description: 'Write build/<slug>.pmp', command: 'fx.build' },
      { label: 'Run Tests', description: 'Run all Fx tests', command: 'fx.test.run' },
      { label: 'Run Headless Run', description: 'Run the project entry point', command: 'fx.run' },
      { label: 'Package Project', description: 'Write zip or HTML package', command: 'fx.package' },
      { label: 'Open in PenguinMod Editor', description: 'Build and open the editor handoff', command: 'fx.preview' },
    ];
    if (this.runner.activeInfo) {
      actions.unshift({ label: 'Stop Run', description: 'Cancel the active Fx test or run', command: 'fx.stop' });
    }
    actions.push({ label: 'Show Fx Output', description: 'Open the Fx output channel', command: 'fx.showOutput' });
    const picked = await vscode.window.showQuickPick(actions, { placeHolder: 'Fx actions' });
    if (!picked) return;
    if (picked.command === 'fx.showOutput') {
      this.log.show('Fx');
      return;
    }
    await vscode.commands.executeCommand(picked.command);
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
  }
}
