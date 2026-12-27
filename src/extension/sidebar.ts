/** Fx project sidebar tree. */
import * as vscode from 'vscode';
import { matchesGlob } from '../shared/glob.ts';
import { BUNDLED_CORE_VERSION, VERIFIED_FX_TEXT } from '../shared/semver.ts';
import { formatDuration } from '../shared/slug.ts';
import { normalizePath } from '../shared/paths.ts';
import type { ProjectState, ProjectService } from './project-service.ts';
import type { FxRunner } from './runner.ts';
import type { FxCommands } from './commands.ts';
import type { FxLog } from './logging.ts';

interface FxTreeItem extends vscode.TreeItem {
  childItems?: FxTreeItem[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return fallback;
}

function fileUri(rootUri: vscode.Uri, rel: string): vscode.Uri {
  const normalized = normalizePath(rel).replace(/^\/+/u, '');
  if (normalized === '' || normalized === '.') return rootUri;
  return vscode.Uri.joinPath(rootUri, ...normalized.split('/'));
}

function item(label: string, collapsible: vscode.TreeItemCollapsibleState, icon: string): FxTreeItem {
  const treeItem = new vscode.TreeItem(label, collapsible) as FxTreeItem;
  treeItem.iconPath = new vscode.ThemeIcon(icon);
  return treeItem;
}

export class FxSidebar implements vscode.TreeDataProvider<FxTreeItem>, vscode.Disposable {
  private readonly service: ProjectService;
  private readonly runner: FxRunner;
  private readonly commands: FxCommands;
  private readonly log: FxLog;
  private readonly emitter = new vscode.EventEmitter<FxTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(service: ProjectService, runner: FxRunner, commands: FxCommands, log: FxLog) {
    this.service = service;
    this.runner = runner;
    this.commands = commands;
    this.log = log;
    this.disposables.push(
      this.service.onDidChange(() => this.refresh()),
      this.runner.onDidChange(() => this.refresh()),
      this.commands.onDidChangePreview(() => this.refresh()),
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
    );
  }

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: FxTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: FxTreeItem): Promise<FxTreeItem[]> {
    if (element) return element.childItems ?? [];
    try {
      const project = await this.service.getActiveProject();
      if (!project) return [];
      return this.buildRoot(project);
    } catch (error) {
      this.log.error('Fx', 'sidebar', 'Could not refresh the Fx project view', error);
      return [];
    }
  }

  private buildRoot(project: ProjectState): FxTreeItem[] {
    const items: FxTreeItem[] = [];
    const analysis = project.analysis;
    const errorCount = project.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
    const warningCount = project.diagnostics.filter((diagnostic) => diagnostic.severity === 'warning').length;

    const projectItem = item(project.name, vscode.TreeItemCollapsibleState.None, 'symbol-namespace');
    projectItem.description = project.configFile ?? (project.kind === 'standalone' ? 'Single file' : 'No fx.yaml');
    projectItem.tooltip =
      `Root: ${project.rootUri.path}\nConfig: ${project.configFile ?? 'none (defaults)'}\n` +
      `Fx Core ${BUNDLED_CORE_VERSION} (verified for ${VERIFIED_FX_TEXT})` +
      (project.config.version.message ? `\n${project.config.version.message}` : '');
    items.push(projectItem);

    const statusItem = item(
      project.checkRunning
        ? 'Checking...'
        : project.lastCheckAt === null
          ? 'Not checked yet'
          : `${errorCount} error${errorCount === 1 ? '' : 's'}, ${warningCount} warning${warningCount === 1 ? '' : 's'}`,
      vscode.TreeItemCollapsibleState.None,
      errorCount > 0 ? 'error' : warningCount > 0 ? 'warning' : project.lastCheckAt === null ? 'sync' : 'check',
    );
    statusItem.description =
      project.lastCheckAt !== null && project.lastCheckDurationMs !== null
        ? formatDuration(project.lastCheckDurationMs)
        : project.checkRunning
          ? ''
          : 'Run check';
    statusItem.command = { command: 'fx.check', title: 'Check Project' };
    statusItem.tooltip = 'Run Fx check and update Problems.';
    items.push(statusItem);

    if (project.configUri) {
      const configItem = item(project.configFile ?? 'fx.yaml', vscode.TreeItemCollapsibleState.None, 'settings-gear');
      configItem.description = 'Project config';
      configItem.contextValue = 'fx.config';
      configItem.command = { command: 'fx.openConfig', title: 'Open Config', arguments: [project.configUri] };
      configItem.tooltip = project.config.version.requested
        ? `fx.version: ${project.config.version.requested}`
        : 'No fx.version is pinned.';
      items.push(configItem);
    } else {
      const configItem = item('No fx.yaml', vscode.TreeItemCollapsibleState.None, 'circle-slash');
      configItem.description = 'Using defaults';
      configItem.tooltip = 'Create fx.yaml to set project settings.';
      items.push(configItem);
    }

    const sourceCount = [...project.files.keys()].filter((file) => file.endsWith('.tfx')).length;
    const sourcesItem = item('Sources', vscode.TreeItemCollapsibleState.None, 'files');
    sourcesItem.description = `${sourceCount} .tfx file${sourceCount === 1 ? '' : 's'}`;
    items.push(sourcesItem);

    const targetNames = [
      ...new Set([
        ...(analysis?.symbols
          .filter((symbol) => symbol.kind === 'sprite' || symbol.kind === 'stage')
          .map((symbol) => (symbol.kind === 'stage' ? 'Stage' : symbol.name)) ?? []),
      ]),
    ];
    if (targetNames.length === 0) targetNames.push('Stage');
    const targetsItem = item('Targets', vscode.TreeItemCollapsibleState.Collapsed, 'symbol-color');
    targetsItem.description = `${targetNames.length}`;
    targetsItem.childItems = targetNames.map((name) => {
      const child = item(name, vscode.TreeItemCollapsibleState.None, name === 'Stage' ? 'layers' : 'symbol-misc');
      child.tooltip = name === 'Stage' ? 'Stage target' : `Sprite target: ${name}`;
      return child;
    });
    items.push(targetsItem);

    const testGroups = new Map<string, string[]>();
    for (const symbol of analysis?.symbols ?? []) {
      if (symbol.kind !== 'test') continue;
      const list = testGroups.get(symbol.file) ?? [];
      list.push(symbol.name);
      testGroups.set(symbol.file, list);
    }
    if (testGroups.size === 0) {
      for (const file of project.checkResult?.tests ?? []) testGroups.set(file, []);
    }
    const testCount = [...testGroups.values()].reduce((count, names) => count + names.length, 0);
    const testsItem = item('Tests', vscode.TreeItemCollapsibleState.Collapsed, 'beaker');
    testsItem.description =
      testCount > 0 ? `${testCount} in ${testGroups.size} file${testGroups.size === 1 ? '' : 's'}` : 'None';
    testsItem.childItems = [...testGroups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, names]) => {
        const child = item(file, vscode.TreeItemCollapsibleState.None, 'file-code');
        if (names.length > 0) child.description = names.join(', ');
        child.tooltip = names.length > 0 ? `${file}\n${names.join('\n')}` : file;
        child.command = {
          command: 'vscode.open',
          title: 'Open test file',
          arguments: [fileUri(project.rootUri, file)],
        };
        return child;
      });
    items.push(testsItem);

    const runFiles = [...project.files.keys()]
      .filter((file) => file.endsWith('.tfx') && matchesGlob(file, project.runPattern))
      .sort((left, right) => left.localeCompare(right));
    const runsItem = item('Runs', vscode.TreeItemCollapsibleState.Collapsed, 'play');
    runsItem.description = `${runFiles.length}`;
    runsItem.childItems = runFiles.map((file) => {
      const child = item(file, vscode.TreeItemCollapsibleState.None, 'debug-start');
      child.command = { command: 'fx.run', title: 'Run', arguments: [fileUri(project.rootUri, file)] };
      child.tooltip = `Run ${file}`;
      return child;
    });
    items.push(runsItem);

    const extensionsRaw = project.checkResult?.extensions;
    const extensions = Array.isArray(extensionsRaw) ? extensionsRaw.filter(isRecord) : [];
    const extensionsItem = item('Extensions', vscode.TreeItemCollapsibleState.Collapsed, 'extensions');
    extensionsItem.description = `${extensions.length}`;
    extensionsItem.childItems = extensions.map((extension) => {
      const id = stringField(extension.id ?? extension.name, 'extension');
      const unsandboxed =
        extension.requiresUnsandboxed === true || extension.sandboxMode === 'unsandboxed' || extension.trusted === true;
      const child = item(id, vscode.TreeItemCollapsibleState.None, unsandboxed ? 'warning' : 'plug');
      const parts: string[] = [];
      if (typeof extension.sandboxMode === 'string') parts.push(`${extension.sandboxMode}`);
      if (extension.remote === true) parts.push('remote');
      if (unsandboxed) parts.push('needs confirmation');
      child.description = parts.join(' • ');
      child.tooltip = `Extension: ${stringField(extension.name, id)}\nSandbox: ${stringField(extension.sandboxMode, 'default')}`;
      return child;
    });
    items.push(extensionsItem);

    const buildItem = item('Last build', vscode.TreeItemCollapsibleState.None, 'archive');
    if (project.lastBuild) {
      buildItem.description = project.lastBuild.path;
      buildItem.contextValue = 'fx.archive';
      buildItem.command = { command: 'fx.openArchive', title: 'Open Archive', arguments: [project.rootUri] };
      buildItem.tooltip = `Last successful build: ${project.lastBuild.path}`;
    } else {
      buildItem.description = 'None';
      buildItem.tooltip = 'Run Fx: Build Project to create an archive.';
    }
    items.push(buildItem);

    const preview = this.commands.getPreviewInfo();
    if (preview && preview.projectId === project.id) {
      const previewItem = item('Preview server', vscode.TreeItemCollapsibleState.None, 'globe');
      previewItem.description = `127.0.0.1:${preview.port}`;
      previewItem.tooltip = `Preview server running at ${preview.url}`;
      items.push(previewItem);
    }

    if (!vscode.workspace.isTrusted) {
      const trustItem = item('Workspace not trusted', vscode.TreeItemCollapsibleState.None, 'shield');
      trustItem.description = 'Elevated tests and runs ask first';
      trustItem.tooltip =
        'Editing, check, and safe build still work. Unsandboxed extensions, network, and filesystem access need confirmation for each test or run.';
      items.push(trustItem);
    }

    if (!project.config.version.verified && project.config.version.message) {
      const versionItem = item(
        `Fx ${project.config.version.requested ?? ''} not verified`,
        vscode.TreeItemCollapsibleState.None,
        'warning',
      );
      versionItem.description = `Bundled core ${BUNDLED_CORE_VERSION}`;
      versionItem.tooltip = project.config.version.message;
      items.push(versionItem);
    }
    return items;
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
    this.emitter.dispose();
  }
}
