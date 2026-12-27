/** Command palette, menus, build/package/decompile/preview actions, and Insert Block. */
import * as vscode from 'vscode';
import { catalogEntry, catalogPickItems, callSnippet } from '../shared/catalog.ts';
import { minimalTextEdits } from '../shared/edits.ts';
import { formatDocumentText } from '../shared/format.ts';
import { matchesGlob } from '../shared/glob.ts';
import { decodeText, encodeText, type TextEditData } from '../shared/types.ts';
import { basenamePath, isConfigFilename, normalizePath, relativePath, stripExtension } from '../shared/paths.ts';
import { packageHtml, packageZipBytes } from '../shared/package-templates.ts';
import { defaultBuildPath, defaultPackagePath, projectSlug } from '../shared/slug.ts';
import { fxEngine } from '../engine/engine.ts';
import type { BuildResultData, ProjectState, ProjectService } from './project-service.ts';
import type { FxLog } from './logging.ts';
import type { FxRunner } from './runner.ts';
import type { FxPlatform, CliPreviewSession } from '../platform/types.ts';

interface WrittenOutput {
  uri: vscode.Uri;
  display: string;
  usedDialog: boolean;
}

export interface PreviewState {
  projectId: string;
  projectName: string;
  url: string;
  port: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fileUri(rootUri: vscode.Uri, rel: string): vscode.Uri {
  const normalized = normalizePath(rel).replace(/^\/+/u, '');
  if (normalized === '' || normalized === '.') return rootUri;
  return vscode.Uri.joinPath(rootUri, ...normalized.split('/'));
}

function uriFromArg(arg: unknown): vscode.Uri | null {
  if (arg instanceof vscode.Uri) return arg;
  if (isRecord(arg)) {
    if (arg.resourceUri instanceof vscode.Uri) return arg.resourceUri;
    if (arg.uri instanceof vscode.Uri) return arg.uri;
  }
  return null;
}

function toRange(range: {
  start: { line: number; character: number };
  end: { line: number; character: number };
}): vscode.Range {
  return new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character);
}

function rawProjectName(project: ProjectState): string | undefined {
  const rawProject = project.config.raw.project;
  if (!isRecord(rawProject)) return undefined;
  const name = rawProject.name;
  return typeof name === 'string' && name.trim() !== '' ? name : undefined;
}

function slugFor(project: ProjectState): string {
  return projectSlug(rawProjectName(project), project.folderName);
}

async function saveWithDialog(
  project: ProjectState,
  relPath: string,
  bytes: Uint8Array,
  filters: Record<string, string[]>,
  title: string,
): Promise<WrittenOutput | null> {
  const defaultUri = fileUri(project.rootUri, relPath);
  const chosen = await vscode.window.showSaveDialog({
    defaultUri,
    filters,
    saveLabel: 'Save',
    title,
  });
  if (!chosen) return null;
  await vscode.workspace.fs.writeFile(chosen, bytes);
  const display = vscode.workspace.getWorkspaceFolder(chosen)
    ? vscode.workspace.asRelativePath(chosen, false)
    : chosen.path;
  return { uri: chosen, display, usedDialog: true };
}

async function writeOutput(
  project: ProjectState,
  relPath: string,
  bytes: Uint8Array,
  filters: Record<string, string[]>,
  title: string,
  log: FxLog,
  key: string,
): Promise<WrittenOutput | null> {
  if (project.kind === 'standalone') {
    return saveWithDialog(project, basenamePath(relPath), bytes, filters, title);
  }
  const target = fileUri(project.rootUri, relPath);
  try {
    const segments = normalizePath(relPath).split('/');
    segments.pop();
    if (segments.length > 0) {
      const parent = fileUri(project.rootUri, segments.join('/'));
      await vscode.workspace.fs.createDirectory(parent);
    }
    await vscode.workspace.fs.writeFile(target, bytes);
    return { uri: target, display: relPath, usedDialog: false };
  } catch (error) {
    log.error('Fx Build', key, `Could not write ${relPath}; opening Save As.`, error);
    try {
      return await saveWithDialog(project, relPath, bytes, filters, title);
    } catch (dialogError) {
      log.error('Fx Build', `${key}:dialog`, 'Save As failed.', dialogError);
      return null;
    }
  }
}

function updateSnapshotText(project: ProjectState, rel: string, text: string): void {
  project.files.set(rel, { bytes: encodeText(text) });
  project.version += 1;
  project.analysis = null;
  project.analysisVersion = 0;
  project.analysisPromise = null;
  project.session = null;
  project.sessionKey = null;
}

export class FxCommands implements vscode.Disposable {
  private readonly service: ProjectService;
  private readonly runner: FxRunner;
  private readonly platform: FxPlatform;
  private readonly log: FxLog;
  private previewSession: CliPreviewSession | null = null;
  private previewInfo: PreviewState | null = null;
  private previewGeneration = 0;
  private disposed = false;
  private readonly previewEmitter = new vscode.EventEmitter<PreviewState | null>();
  readonly onDidChangePreview = this.previewEmitter.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(service: ProjectService, runner: FxRunner, platform: FxPlatform, log: FxLog) {
    this.service = service;
    this.runner = runner;
    this.platform = platform;
    this.log = log;
  }

  register(context: vscode.ExtensionContext): void {
    const register = (command: string, handler: (...args: unknown[]) => unknown): void => {
      this.disposables.push(
        vscode.commands.registerCommand(command, async (...args: unknown[]) => {
          try {
            return await handler(...args);
          } catch (error) {
            this.log.error('Fx', `command:${command}`, `Fx command ${command} failed`, error);
            const choice = await vscode.window.showWarningMessage(
              `Fx command failed: ${error instanceof Error ? error.message : String(error)}`,
              'Show Output',
            );
            if (choice === 'Show Output') this.log.show('Fx');
            return undefined;
          }
        }),
      );
    };

    register('fx.check', (arg) => this.check(arg));
    register('fx.lint', (arg) => this.lint(arg));
    register('fx.lint.fixAll', (arg) => this.fixAllLint(arg));
    register('fx.formatProject', (arg) => this.formatProject(arg));
    register('fx.build', (arg) => this.buildCommand(arg));
    register('fx.test.run', (arg) => this.testRun(arg));
    register('fx.test.runFile', (arg, info) => this.testRunFile(arg, info));
    register('fx.run', (arg) => this.runCommand(arg));
    register('fx.stop', () => {
      this.runner.stopActive();
    });
    register('fx.package', (arg) => this.packageCommand(arg));
    register('fx.decompile', (arg) => this.decompile(arg));
    register('fx.preview', (arg) => this.preview(arg));
    register('fx.insertBlock', () => this.insertBlock());
    register('fx.openConfig', (arg) => this.openConfig(arg));
    register('fx.openArchive', (arg) => this.openArchive(arg));
    register('fx.refreshProject', (arg) => this.refresh(arg));
    context.subscriptions.push(this);
  }

  getPreviewInfo(): PreviewState | null {
    return this.previewInfo;
  }

  private async projectFor(arg?: unknown): Promise<ProjectState | null> {
    const uri = uriFromArg(arg);
    if (uri) {
      const exact = this.service.getProjectForRoot(uri);
      if (exact) return exact;
      const project = await this.service.findProjectForDocument(uri);
      if (project) return project;
    }
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    if (activeUri) {
      const project = await this.service.findProjectForDocument(activeUri);
      if (project) return project;
    }
    return this.service.getActiveProject();
  }

  private async requireProject(arg?: unknown): Promise<ProjectState | null> {
    const project = await this.projectFor(arg);
    if (!project) {
      void vscode.window.showWarningMessage('Open an Fx project or a .tfx file first.');
      return null;
    }
    return project;
  }

  private async check(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    const result = await this.service.refreshProject(project, { explicit: true });
    if (!result) return;
    const errors = project.diagnostics.filter((item) => item.severity === 'error').length;
    const warnings = project.diagnostics.filter((item) => item.severity === 'warning').length;
    this.log.info(
      'Fx',
      `Check ${project.name}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'} (${project.lastCheckDurationMs ?? 0}ms).`,
    );
    if (errors > 0) {
      const choice = await vscode.window.showWarningMessage(
        `Fx check found ${errors} error${errors === 1 ? '' : 's'} in ${project.name}.`,
        'Show Problems',
      );
      if (choice === 'Show Problems') {
        void vscode.commands.executeCommand('workbench.actions.view.problems');
      }
    }
  }

  private async lint(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    const result = await this.service.refreshProject(project, { explicit: true });
    if (!result) return;
    let findings = 0;
    for (const diagnostic of project.diagnostics) {
      const code = diagnostic.ruleId ?? diagnostic.code ?? '';
      if (!/^FX\d+$/u.test(code)) continue;
      findings += 1;
      const line = diagnostic.range.start.line + 1;
      const column = diagnostic.range.start.character + 1;
      this.log.info(
        'Fx',
        `${diagnostic.file ?? '(project)'}:${line}:${column} ${code} ${diagnostic.severity}: ${diagnostic.message}`,
      );
    }
    this.log.info('Fx', `Lint ${project.name}: ${findings} finding${findings === 1 ? '' : 's'}.`);
    if (findings > 0) {
      const choice = await vscode.window.showWarningMessage(
        `Fx lint found ${findings} finding${findings === 1 ? '' : 's'} in ${project.name}.`,
        'Show Problems',
      );
      if (choice === 'Show Problems') {
        void vscode.commands.executeCommand('workbench.actions.view.problems');
      }
    }
  }

  private async fixAllLint(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    this.service.syncConfig(project);
    const edits: Array<{ file: string; text: string; newText: string }> = [];
    for (const [file, entry] of project.files) {
      if (!file.endsWith('.tfx')) continue;
      const text = decodeText(entry.bytes);
      let fixed: string;
      try {
        const options: { config?: unknown; path: string } = { path: file };
        if (Object.keys(project.config.raw).length > 0) options.config = project.config.raw;
        fixed = fxEngine.fix(text, options);
      } catch (error) {
        this.log.error('Fx', `fix:${project.id}:${file}`, `Could not fix ${file}`, error);
        continue;
      }
      if (fixed !== text) edits.push({ file, text, newText: fixed });
    }
    if (edits.length === 0) {
      this.log.info('Fx', `No fixable lint issues in ${project.name}.`);
      return;
    }
    if (edits.length > 1) {
      const choice = await vscode.window.showWarningMessage(
        `Fix lint issues in ${edits.length} files?`,
        { modal: true, detail: edits.map((edit) => edit.file).join('\n') },
        'Fix All',
      );
      if (choice !== 'Fix All') return;
    }
    const dirtyBefore = new Set(
      vscode.workspace.textDocuments.filter((document) => document.isDirty).map((document) => document.uri.toString()),
    );
    const workspaceEdit = new vscode.WorkspaceEdit();
    const touched = new Map<string, vscode.Uri>();
    for (const edit of edits) {
      const uri = fileUri(project.rootUri, edit.file);
      touched.set(uri.toString(), uri);
      const changes: TextEditData[] = minimalTextEdits(edit.text, edit.newText);
      for (const change of changes) {
        workspaceEdit.replace(uri, toRange(change.range), change.newText);
      }
    }
    const applied = await vscode.workspace.applyEdit(workspaceEdit);
    if (!applied) {
      void vscode.window.showWarningMessage('Could not apply Fx lint fixes.');
      return;
    }
    await this.saveTouchedDocuments(touched, dirtyBefore, 'lint fixes');
    for (const edit of edits) {
      const uri = fileUri(project.rootUri, edit.file);
      const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
      updateSnapshotText(project, edit.file, document ? document.getText() : edit.newText);
    }
    this.log.info('Fx', `Fixed lint issues in ${edits.length} file${edits.length === 1 ? '' : 's'}.`);
    await this.service.refreshProject(project, { explicit: false });
  }

  private async formatProject(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    this.service.syncConfig(project);
    const changes: Array<{ file: string; text: string; newText: string }> = [];
    const failures: Array<{ file: string; message: string }> = [];
    for (const [file, entry] of project.files) {
      if (!file.endsWith('.tfx')) continue;
      const text = decodeText(entry.bytes);
      try {
        const formatted = formatDocumentText(text);
        if (formatted !== text) changes.push({ file, text, newText: formatted });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push({ file, message });
        this.log.info('Fx', `Format: ${file}: ${message}`);
      }
    }
    if (changes.length > 0) {
      const dirtyBefore = new Set(
        vscode.workspace.textDocuments
          .filter((document) => document.isDirty)
          .map((document) => document.uri.toString()),
      );
      const workspaceEdit = new vscode.WorkspaceEdit();
      const touched = new Map<string, vscode.Uri>();
      for (const change of changes) {
        const uri = fileUri(project.rootUri, change.file);
        touched.set(uri.toString(), uri);
        for (const item of minimalTextEdits(change.text, change.newText)) {
          workspaceEdit.replace(uri, toRange(item.range), item.newText);
        }
      }
      const applied = await vscode.workspace.applyEdit(workspaceEdit);
      if (!applied) {
        void vscode.window.showWarningMessage('Could not apply Fx format edits.');
        return;
      }
      await this.saveTouchedDocuments(touched, dirtyBefore, 'format edits');
      for (const change of changes) {
        const uri = fileUri(project.rootUri, change.file);
        const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
        updateSnapshotText(project, change.file, document ? document.getText() : change.newText);
      }
      this.log.info('Fx', `Formatted ${changes.length} file${changes.length === 1 ? '' : 's'} in ${project.name}.`);
      await this.service.refreshProject(project, { explicit: false });
    } else {
      this.log.info('Fx', `No formatting changes in ${project.name}.`);
    }
    if (failures.length > 0) {
      const choice = await vscode.window.showWarningMessage(
        `Fx format could not parse ${failures.length} file${failures.length === 1 ? '' : 's'}.`,
        'Show Output',
      );
      if (choice === 'Show Output') this.log.show('Fx');
    }
  }

  private async saveTouchedDocuments(
    touched: Map<string, vscode.Uri>,
    dirtyBefore: Set<string>,
    label: string,
  ): Promise<void> {
    const failed: string[] = [];
    for (const [key, uri] of touched) {
      if (dirtyBefore.has(key)) continue;
      try {
        const document = await vscode.workspace.openTextDocument(uri);
        if (document.isDirty && !(await document.save())) failed.push(vscode.workspace.asRelativePath(uri, false));
      } catch (error) {
        this.log.error('Fx', `save:${key}`, `Could not save ${uri.toString()} after ${label}.`, error);
        failed.push(vscode.workspace.asRelativePath(uri, false));
      }
    }
    if (failed.length > 0) {
      void vscode.window.showWarningMessage(
        `Could not save ${failed.length} file${failed.length === 1 ? '' : 's'} after Fx ${label}.`,
      );
    }
  }

  private async buildArtifact(
    project: ProjectState,
    logLabel: string,
  ): Promise<{
    result: BuildResultData;
    archiveUri: vscode.Uri;
    archiveDisplay: string;
    slug: string;
    bytes: Uint8Array;
  } | null> {
    const started = performance.now();
    let result: BuildResultData;
    try {
      result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Building ${project.name}...` },
        () => this.service.buildProject(project),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.error('Fx Build', `build:${project.id}`, `Fx build failed for ${project.name}: ${message}`, error);
      const choice = await vscode.window.showWarningMessage(`Fx build failed: ${message}`, 'Show Output');
      if (choice === 'Show Output') this.log.show('Fx Build');
      return null;
    }
    const slug = slugFor(project);
    const relPath = defaultBuildPath(slug);
    const bytes = result.archive;
    const written = await writeOutput(
      project,
      relPath,
      bytes,
      { pmp: ['pmp'] },
      'Save Fx project archive',
      this.log,
      `write:${project.id}`,
    );
    if (!written) {
      this.log.info('Fx Build', 'Build was cancelled: no output file was chosen.');
      return null;
    }
    const elapsed = Math.round(performance.now() - started);
    this.service.recordBuild(project, {
      path: written.display,
      uri: written.uri,
      bytes,
      timestamp: Date.now(),
    });
    const assetCount = result.assets.size;
    const fileCount = result.files.length;
    this.log.info(
      'Fx Build',
      `${logLabel}: wrote ${written.display} (${bytes.length} bytes, ${elapsed}ms, ${assetCount} asset${assetCount === 1 ? '' : 's'}, ${fileCount} file${fileCount === 1 ? '' : 's'}).`,
    );
    if (result.warnings.length > 0) {
      for (const warning of result.warnings) this.log.warn('Fx Build', String(warning));
    }
    void vscode.window.setStatusBarMessage(`Fx build wrote ${written.display}`, 5000);
    return { result, archiveUri: written.uri, archiveDisplay: written.display, slug, bytes };
  }

  private async buildCommand(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    this.service.syncConfig(project);
    await this.buildArtifact(project, 'Build');
  }

  private async packageCommand(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    this.service.syncConfig(project);
    const target = await vscode.window.showQuickPick(
      [
        { label: 'zip', description: 'Archive .pmp and README.txt in a zip file' },
        { label: 'html', description: 'HTML page with a download link for the archive' },
        { label: 'none', description: 'Only write the .pmp archive' },
      ],
      { placeHolder: 'Package format' },
    );
    if (!target) return;
    const mode = target.label as 'zip' | 'html' | 'none';
    const built = await this.buildArtifact(project, `Package ${mode}`);
    if (!built) return;
    if (mode === 'none') {
      this.log.info('Fx Build', `Package: only ${built.archiveDisplay} was written.`);
      return;
    }
    let bytes: Uint8Array;
    let relPath: string;
    let filters: Record<string, string[]>;
    if (mode === 'zip') {
      bytes = await packageZipBytes(built.bytes, built.slug);
      relPath = defaultPackagePath(built.slug, 'zip');
      filters = { zip: ['zip'] };
    } else {
      bytes = encodeText(packageHtml(built.bytes, built.slug));
      relPath = defaultPackagePath(built.slug, 'html');
      filters = { html: ['html'] };
    }
    const written = await writeOutput(
      project,
      relPath,
      bytes,
      filters,
      `Save Fx package (${mode})`,
      this.log,
      `package:${project.id}`,
    );
    if (!written) {
      this.log.info('Fx Build', 'Package was cancelled: no output file was chosen.');
      return;
    }
    this.log.info('Fx Build', `Package: wrote ${written.display} (${bytes.length} bytes).`);
    void vscode.window.setStatusBarMessage(`Fx package wrote ${written.display}`, 5000);
  }

  private async decompile(arg?: unknown): Promise<void> {
    let input = uriFromArg(arg);
    if (!input) {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'Fx or Scratch archive': ['pmp', 'sb3'] },
        openLabel: 'Decompile',
        title: 'Choose an Fx or Scratch archive',
      });
      input = picked?.[0] ?? null;
    }
    if (!input) return;
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(input);
    } catch (error) {
      this.log.error('Fx', 'decompile:read', 'Could not read archive.', error);
      void vscode.window.showWarningMessage('Could not read the selected archive.');
      return;
    }
    let source: string;
    try {
      source = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Decompiling Fx archive...' },
        () => fxEngine.decompile(bytes),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.error('Fx', 'decompile:run', `Could not decompile archive: ${message}`, error);
      const choice = await vscode.window.showWarningMessage(`Fx decompile failed: ${message}`, 'Show Output');
      if (choice === 'Show Output') this.log.show('Fx');
      return;
    }
    const folder = vscode.Uri.joinPath(input, '..');
    const stem = stripExtension(basenamePath(input.path)) || 'project';
    let outputUri: vscode.Uri | null = null;
    const besideUri = vscode.Uri.joinPath(folder, `${stem}.tfx`);
    let besideExists = true;
    try {
      await vscode.workspace.fs.stat(besideUri);
    } catch {
      besideExists = false;
    }
    if (!besideExists) {
      try {
        await vscode.workspace.fs.writeFile(besideUri, encodeText(source));
        outputUri = besideUri;
      } catch {
        // Fall through to the Save dialog.
      }
    }
    if (!outputUri) {
      const chosen = await vscode.window.showSaveDialog({
        defaultUri: besideUri,
        filters: { 'Fx source': ['tfx'] },
        saveLabel: 'Save',
        title: 'Save decompiled Fx source',
      });
      if (!chosen) return;
      try {
        await vscode.workspace.fs.writeFile(chosen, encodeText(source));
        outputUri = chosen;
      } catch (error) {
        this.log.error('Fx', 'decompile:write', 'Could not write decompiled source.', error);
        void vscode.window.showWarningMessage('Could not write the decompiled Fx source.');
        return;
      }
    }
    if (!outputUri) return;
    const display = vscode.workspace.getWorkspaceFolder(outputUri)
      ? vscode.workspace.asRelativePath(outputUri, false)
      : outputUri.path;
    this.log.info('Fx', `Decompile: wrote ${display}.`);
    const warning = `Decompiled to ${display}. Asset paths still point at archive names and need editing.`;
    const choice = await vscode.window.showWarningMessage(warning, 'Open File');
    if (choice === 'Open File') {
      const document = await vscode.workspace.openTextDocument(outputUri);
      await vscode.window.showTextDocument(document);
    }
  }

  private async stopPreview(): Promise<void> {
    this.previewGeneration += 1;
    const session = this.previewSession;
    this.previewSession = null;
    this.previewInfo = null;
    this.previewEmitter.fire(null);
    if (session) {
      try {
        await session.stop();
      } catch (error) {
        this.log.error('Fx', 'preview:stop', 'Could not stop the Fx preview server.', error);
      }
    }
  }

  private async preview(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    this.service.syncConfig(project);
    const useCliSetting = vscode.workspace.getConfiguration('fx').get<boolean>('preview.useCli', false);
    if (useCliSetting && this.platform.kind === 'node' && vscode.workspace.isTrusted && this.platform.startCliPreview) {
      await this.stopPreview();
      if (this.disposed) return;
      const generation = ++this.previewGeneration;
      const cwd = project.rootUri.fsPath;
      if (cwd && cwd !== '') {
        const session = await this.platform.startCliPreview({
          cwd,
          onLog: (line) => this.log.line('Fx Build', line),
        });
        if (this.disposed || this.previewGeneration !== generation) {
          if (session) {
            try {
              await session.stop();
            } catch (error) {
              this.log.error('Fx', 'preview:stop', 'Could not stop a superseded Fx preview server.', error);
            }
          }
          return;
        }
        if (session) {
          this.previewSession = session;
          this.previewInfo = { projectId: project.id, projectName: project.name, url: session.url, port: session.port };
          this.previewEmitter.fire(this.previewInfo);
          this.log.info('Fx Build', `Preview server started on port ${session.port}: ${session.url}`);
          this.openInBrowser(session.url);
          return;
        }
        this.log.info('Fx Build', 'fx CLI preview failed; falling back to save and open the editor.');
      }
    } else if (useCliSetting && !vscode.workspace.isTrusted) {
      this.log.info('Fx Build', 'CLI preview is disabled in an untrusted workspace; using the save-and-open flow.');
    }
    const built = await this.buildArtifact(project, 'Preview build');
    if (!built) return;
    const editorUrl = 'https://penguinmod.com/editor';
    this.openInBrowser(editorUrl);
    void vscode.window.showInformationMessage(
      `Built ${built.archiveDisplay}. Open ${editorUrl} and load this file manually. It was not uploaded.`,
    );
  }

  private openInBrowser(url: string): void {
    void vscode.env.openExternal(vscode.Uri.parse(url)).then(
      (opened) => {
        if (!opened) this.log.line('Fx Build', `Could not open ${url} in the default browser.`);
      },
      (error) => {
        this.log.error('Fx Build', 'preview:open', `Could not open ${url}.`, error);
      },
    );
  }

  private async insertBlock(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'tfx') {
      void vscode.window.showWarningMessage('Open an Fx file before inserting a block.');
      return;
    }
    const items = catalogPickItems().map((item) => ({
      label: item.label,
      detail: `${item.detail} • ${item.label
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[._]+/g, ' ')
        .toLowerCase()}`,
      description: item.description,
      name: item.name,
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Search Fx blocks by call name, category, or kind',
      matchOnDetail: true,
      matchOnDescription: true,
    });
    if (!picked) return;
    const entry = catalogEntry(picked.name);
    const snippet = callSnippet(picked.name, entry, { statement: entry?.kind === 'command' });
    await editor.insertSnippet(new vscode.SnippetString(snippet));
  }

  private async openConfig(arg?: unknown): Promise<void> {
    const uri = uriFromArg(arg);
    if (uri && isConfigFilename(basenamePath(uri.path))) {
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document);
      return;
    }
    const project = await this.requireProject(arg);
    if (!project) return;
    if (!project.configUri) {
      void vscode.window.showWarningMessage(`Project ${project.name} has no fx.yaml configuration file.`);
      return;
    }
    const document = await vscode.workspace.openTextDocument(project.configUri);
    await vscode.window.showTextDocument(document);
  }

  private async openArchive(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    if (!project.lastBuild) {
      void vscode.window.showWarningMessage(
        `No build archive is available for ${project.name}. Run Fx: Build Project first.`,
      );
      return;
    }
    try {
      await vscode.commands.executeCommand('vscode.open', project.lastBuild.uri);
    } catch (error) {
      this.log.error('Fx', 'openArchive', 'Could not open the built archive.', error);
      void vscode.window.showWarningMessage(`Built archive: ${project.lastBuild.path}`);
    }
  }

  private async refresh(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    await this.service.reloadProject(project);
    await this.runner.refreshProjectTests(project, true);
  }

  private async runCommand(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    this.service.syncConfig(project);
    const uri = uriFromArg(arg) ?? vscode.window.activeTextEditor?.document.uri;
    let runFile: string | undefined;
    if (uri) {
      const rel = relativePath(project.rootUri.path, uri.path);
      if (rel && matchesGlob(rel, project.runPattern) && project.files.has(rel)) runFile = rel;
    }
    await this.runner.runHeadless(project, runFile);
  }

  private async testRun(arg?: unknown): Promise<void> {
    const project = await this.requireProject(arg);
    if (!project) return;
    this.service.syncConfig(project);
    const summary = await this.runner.runAllTests(project);
    await this.notifyTestSummary(summary);
  }

  private async testRunFile(arg?: unknown, info?: unknown): Promise<void> {
    const uri = uriFromArg(arg) ?? vscode.window.activeTextEditor?.document.uri;
    if (!uri) {
      void vscode.window.showWarningMessage('Open a test file first.');
      return;
    }
    const project = await this.requireProject(uri);
    if (!project) return;
    this.service.syncConfig(project);
    const rel = relativePath(project.rootUri.path, uri.path);
    if (!rel) {
      void vscode.window.showWarningMessage('This file is not inside an Fx project.');
      return;
    }
    let selected: { name: string; line?: number; column?: number } | undefined;
    if (isRecord(info) && isRecord(info.test) && typeof info.test.name === 'string') {
      selected = { name: info.test.name };
      if (typeof info.test.line === 'number') selected.line = info.test.line;
      if (typeof info.test.column === 'number') selected.column = info.test.column;
    }
    const file =
      selected && isRecord(info) && isRecord(info.test) && typeof info.test.file === 'string' ? info.test.file : rel;
    const summary = await this.runner.runFileTests(project, file, selected);
    await this.notifyTestSummary(summary);
  }

  private async notifyTestSummary(summary: {
    ran: number;
    failed: number;
    errors: number;
    cancelled: boolean;
  }): Promise<void> {
    if (summary.cancelled) return;
    if (summary.failed > 0 || summary.errors > 0) {
      const passed = Math.max(0, summary.ran - summary.failed - summary.errors);
      const choice = await vscode.window.showWarningMessage(
        `Fx tests: ${passed} passed, ${summary.failed} failed, ${summary.errors} errors.`,
        'Show Output',
      );
      if (choice === 'Show Output') this.log.show('Fx Test');
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
    await this.stopPreview();
    this.previewEmitter.dispose();
  }
}
