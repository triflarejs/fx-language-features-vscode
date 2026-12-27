/** Project discovery, virtual file snapshots, config metadata, caches, and checks. */
import * as vscode from 'vscode';
import type { FileSet, ProjectAnalysis, ProjectSession } from '@triflarejs/fx-core';
import { fxEngine } from '../engine/engine.ts';
import { mapConfigDiagnostic, mapCoreDiagnostic } from '../shared/diagnostics.ts';
import { runPatternFromConfig, testPatternFromConfig } from '../shared/glob.ts';
import {
  normalizePath,
  basenamePath,
  dirnamePath,
  isConfigFilename,
  isIgnoredEntry,
  isInsidePath,
  relativePath,
} from '../shared/paths.ts';
import { fxVersionState, type FxVersionState } from '../shared/semver.ts';
import { normalizeAnalysis } from '../shared/symbols.ts';
import { decodeText, encodeText, type ConfigDiagnosticData, type DiagnosticData } from '../shared/types.ts';
import type { FxDiagnostics } from './diagnostics.ts';
import type { FxLog } from './logging.ts';
import type { FxPlatform } from '../platform/types.ts';

export type ConfigParsed = ReturnType<typeof fxEngine.parseConfig>;
export type CheckResultData = Awaited<ReturnType<typeof fxEngine.check>>;
export type BuildResultData = Awaited<ReturnType<typeof fxEngine.build>>;
export type ProjectSessionType = ProjectSession;

export interface SecurityInfo {
  network: boolean;
  filesystem: boolean;
  extensions: 'sandboxed' | 'unsandboxed';
}

export interface LoadedConfigInfo {
  file: string | null;
  text: string;
  raw: Record<string, unknown>;
  projectName: string;
  unsandboxed: string[];
  security: SecurityInfo;
  version: FxVersionState;
  diagnostics: DiagnosticData[];
  configDiagnostics: ConfigDiagnosticData[];
  error: string | null;
}

export interface ProjectFileEntry {
  bytes: Uint8Array;
}

export interface LastBuildInfo {
  path: string;
  uri: vscode.Uri;
  bytes: Uint8Array;
  timestamp: number;
}

export interface ProjectState {
  id: string;
  kind: 'project' | 'standalone';
  rootUri: vscode.Uri;
  rootKey: string;
  folderUri: vscode.Uri | null;
  folderName: string;
  name: string;
  configFile: string | null;
  configUri: vscode.Uri | null;
  standaloneFile: string | null;
  standaloneUri: vscode.Uri | null;
  files: Map<string, ProjectFileEntry>;
  version: number;
  config: LoadedConfigInfo;
  testPattern: string;
  runPattern: string;
  analysis: ProjectAnalysis | null;
  analysisError: string | null;
  analysisVersion: number;
  analysisPromise: { version: number; promise: Promise<ProjectAnalysis | null> } | null;
  checkResult: CheckResultData | null;
  checkGeneration: number;
  checkRunning: boolean;
  diagnostics: DiagnosticData[];
  diagnosticsVersion: number;
  lastCheckAt: number | null;
  lastCheckDurationMs: number | null;
  lastBuild: LastBuildInfo | null;
  session: ProjectSessionType | null;
  sessionKey: string | null;
}

interface ProjectSpec {
  kind: 'project' | 'standalone';
  rootUri: vscode.Uri;
  folderUri: vscode.Uri | null;
  folderName: string;
  configFile: string | null;
  standaloneFile: string | null;
  standaloneUri: vscode.Uri | null;
}

const DEFAULT_SECURITY: SecurityInfo = { network: false, filesystem: false, extensions: 'sandboxed' };
const DEFAULT_CONFIG_FILE = 'fx.yaml';
const TEXT_OVERLAY_EXTENSIONS = new Set(['.tfx', '.js', '.json', '.lock', '.yaml', '.yml', '.txt', '.md']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRootConfigPath(rel: string): boolean {
  return rel === 'fx.yaml' || rel === 'fx.yml';
}

function isIgnoredRelativePath(rel: string): boolean {
  const parts = normalizePath(rel).split('/').filter(Boolean);
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? '';
    const isDirectory = index < parts.length - 1;
    if (isIgnoredEntry(part, isDirectory)) return true;
  }
  return false;
}

function isTextOverlayPath(rel: string): boolean {
  if (isRootConfigPath(rel) || rel === '.gitignore') return true;
  const base = basenamePath(rel);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return false;
  return TEXT_OVERLAY_EXTENSIONS.has(base.slice(dot).toLowerCase());
}

function sameResource(left: vscode.Uri, right: vscode.Uri): boolean {
  return left.scheme === right.scheme && left.authority === right.authority && left.path === right.path;
}

function defaultConfig(project: ProjectState): LoadedConfigInfo {
  return {
    file: null,
    text: '',
    raw: {},
    projectName: project.folderName,
    unsandboxed: [],
    security: { ...DEFAULT_SECURITY },
    version: { requested: null, verified: true, message: null },
    diagnostics: [],
    configDiagnostics: [],
    error: null,
  };
}

function vendorUnsandboxed(raw: Record<string, unknown>): string[] {
  const vendor = raw.vendor;
  if (!isRecord(vendor)) return [];
  const names: string[] = [];
  for (const [name, value] of Object.entries(vendor)) {
    if (isRecord(value) && value.unsandboxed === true) names.push(name);
  }
  return names;
}

export class ProjectService implements vscode.Disposable {
  private readonly platform: FxPlatform;
  private readonly log: FxLog;
  private readonly diagnostics: FxDiagnostics;
  private readonly projects = new Map<string, ProjectState>();
  private readonly pendingProjects = new Map<string, Promise<ProjectState>>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly watchers: vscode.FileSystemWatcher[] = [];
  private readonly emitter = new vscode.EventEmitter<ProjectState>();
  readonly onDidChange = this.emitter.event;
  private disposed = false;

  constructor(platform: FxPlatform, log: FxLog, diagnostics: FxDiagnostics) {
    this.platform = platform;
    this.log = log;
    this.diagnostics = diagnostics;
  }

  register(): void {
    this.setupWatchers();
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length === 0) return;
        void this.handleDocumentChanged(event.document);
      }),
      vscode.workspace.onDidSaveTextDocument((document) => {
        void this.handleDocumentSaved(document);
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        void this.handleDocumentClosed(document);
      }),
      vscode.workspace.onDidChangeWorkspaceFolders((event) => {
        for (const removed of event.removed) {
          for (const project of [...this.projects.values()]) {
            if (this.projectOwnedByFolder(project, removed.uri)) this.removeProject(project);
          }
        }
        this.resetWatchers();
      }),
    );
  }

  private setupWatchers(): void {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
      watcher.onDidChange((uri) => void this.handleWatcherEvent(uri, 'change'));
      watcher.onDidCreate((uri) => void this.handleWatcherEvent(uri, 'create'));
      watcher.onDidDelete((uri) => void this.handleWatcherEvent(uri, 'delete'));
      this.watchers.push(watcher);
    }
  }

  private resetWatchers(): void {
    for (const watcher of this.watchers) watcher.dispose();
    this.watchers.length = 0;
    this.setupWatchers();
  }

  getProjects(): ProjectState[] {
    return [...this.projects.values()];
  }

  getProjectForRoot(rootUri: vscode.Uri): ProjectState | null {
    return this.projects.get(rootUri.toString()) ?? null;
  }

  getProjectContaining(uri: vscode.Uri): ProjectState | null {
    let best: ProjectState | null = null;
    for (const project of this.projects.values()) {
      if (project.kind === 'standalone') {
        if (project.standaloneUri && sameResource(project.standaloneUri, uri)) return project;
        continue;
      }
      if (project.rootUri.scheme !== uri.scheme || project.rootUri.authority !== uri.authority) continue;
      if (!isInsidePath(project.rootUri.path, uri.path)) continue;
      if (best === null || project.rootUri.path.length > best.rootUri.path.length) best = project;
    }
    return best;
  }

  async findProjectForDocument(uri: vscode.Uri): Promise<ProjectState | null> {
    if (uri.scheme === 'untitled' || uri.scheme === 'output' || uri.scheme === 'debug') return null;
    for (const project of this.projects.values()) {
      if (project.kind === 'standalone' && project.standaloneUri && sameResource(project.standaloneUri, uri)) {
        return project;
      }
    }
    const folders = (vscode.workspace.workspaceFolders ?? [])
      .filter((folder) => {
        if (folder.uri.scheme !== uri.scheme || folder.uri.authority !== uri.authority) return false;
        return relativePath(folder.uri.path, uri.path) !== null;
      })
      .sort((left, right) => right.uri.path.length - left.uri.path.length);
    for (const folder of folders) {
      const rel = relativePath(folder.uri.path, uri.path);
      if (rel === null) continue;
      let dirRel = dirnamePath(rel === '' ? '.' : rel);
      if (dirRel === '.') dirRel = '';
      for (;;) {
        for (const name of ['fx.yaml', 'fx.yml']) {
          const configRel = dirRel === '' ? name : `${dirRel}/${name}`;
          const rootUri = dirRel === '' ? folder.uri : this.uriFor(folder.uri, dirRel);
          const existing = this.projects.get(rootUri.toString());
          if (existing && existing.configFile === name && existing.files.has(name)) {
            return existing;
          }
          const candidate = this.uriFor(folder.uri, configRel);
          if (await this.fileExists(candidate)) {
            return this.getOrCreateProject({
              kind: 'project',
              rootUri,
              folderUri: folder.uri,
              folderName: dirRel === '' ? folder.name : basenamePath(rootUri.path) || folder.name,
              configFile: name,
              standaloneFile: null,
              standaloneUri: null,
            });
          }
        }
        if (dirRel === '') break;
        const parent = dirnamePath(dirRel);
        dirRel = parent === '.' ? '' : parent;
      }
      const existingRoot = this.projects.get(folder.uri.toString());
      if (existingRoot) return existingRoot;
      return this.getOrCreateProject({
        kind: 'project',
        rootUri: folder.uri,
        folderUri: folder.uri,
        folderName: folder.name,
        configFile: null,
        standaloneFile: null,
        standaloneUri: null,
      });
    }
    if (uri.scheme === 'file' || uri.scheme === 'vscode-vfs' || uri.scheme === 'vscode-remote') {
      const parentPath = dirnamePath(uri.path);
      const rootUri = uri.with({ path: parentPath === '.' ? '/' : parentPath });
      const fileName = basenamePath(uri.path);
      if (fileName === '') return null;
      return this.getOrCreateProject({
        kind: 'standalone',
        rootUri,
        folderUri: null,
        folderName: fileName,
        configFile: isConfigFilename(fileName) ? fileName : null,
        standaloneFile: fileName,
        standaloneUri: uri,
      });
    }
    return null;
  }

  async getActiveProject(): Promise<ProjectState | null> {
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    if (activeUri) {
      const project = await this.findProjectForDocument(activeUri);
      if (project) return project;
    }
    for (const project of this.projects.values()) {
      if (project.kind === 'project' && project.configFile) return project;
    }
    for (const project of this.projects.values()) {
      if (project.kind === 'project') return project;
    }
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const project = await this.findProjectForDocument(folder.uri);
      if (project) return project;
    }
    return null;
  }

  private uriFor(base: vscode.Uri, rel: string): vscode.Uri {
    const normalized = normalizePath(rel).replace(/^\/+/u, '');
    if (normalized === '' || normalized === '.') return base.with({ path: normalizePath(base.path) });
    return vscode.Uri.joinPath(base, ...normalized.split('/'));
  }

  private async fileExists(uri: vscode.Uri): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }

  private async getOrCreateProject(spec: ProjectSpec): Promise<ProjectState> {
    const id =
      spec.kind === 'standalone' && spec.standaloneUri
        ? `standalone:${spec.standaloneUri.toString()}`
        : spec.rootUri.toString();
    const existing = this.projects.get(id);
    if (existing) return existing;
    const pending = this.pendingProjects.get(id);
    if (pending) return pending;
    const promise = this.initializeProject(id, spec).finally(() => {
      this.pendingProjects.delete(id);
    });
    this.pendingProjects.set(id, promise);
    return promise;
  }

  private async initializeProject(id: string, spec: ProjectSpec): Promise<ProjectState> {
    const project: ProjectState = {
      id,
      kind: spec.kind,
      rootUri: spec.rootUri,
      rootKey: spec.rootUri.toString(),
      folderUri: spec.folderUri,
      folderName: spec.folderName,
      name: spec.folderName,
      configFile: spec.configFile,
      configUri: spec.configFile ? this.uriFor(spec.rootUri, spec.configFile) : null,
      standaloneFile: spec.standaloneFile,
      standaloneUri: spec.standaloneUri,
      files: new Map(),
      version: 1,
      config: {
        file: null,
        text: '',
        raw: {},
        projectName: spec.folderName,
        unsandboxed: [],
        security: { ...DEFAULT_SECURITY },
        version: { requested: null, verified: true, message: null },
        diagnostics: [],
        configDiagnostics: [],
        error: null,
      },
      testPattern: testPatternFromConfig(null),
      runPattern: runPatternFromConfig(null),
      analysis: null,
      analysisError: null,
      analysisVersion: 0,
      analysisPromise: null,
      checkResult: null,
      checkGeneration: 0,
      checkRunning: false,
      diagnostics: [],
      diagnosticsVersion: 0,
      lastCheckAt: null,
      lastCheckDurationMs: null,
      lastBuild: null,
      session: null,
      sessionKey: null,
    };
    project.config = defaultConfig(project);
    await this.loadFullSnapshot(project);
    this.syncConfig(project);
    this.projects.set(id, project);
    this.emitter.fire(project);
    this.scheduleRefresh(project, 25);
    return project;
  }

  private async loadFullSnapshot(project: ProjectState): Promise<void> {
    project.files.clear();
    if (project.kind === 'standalone') {
      const uri = project.standaloneUri;
      const rel = project.standaloneFile ?? 'main.tfx';
      if (uri) {
        try {
          const bytes = await this.readBytesWithOverlay(uri, rel);
          project.files.set(rel, { bytes });
        } catch (error) {
          this.log.error('Fx', `read:${uri.toString()}`, `Could not read ${uri.toString()}`, error);
        }
      }
    } else {
      await this.walkDirectory(project, project.rootUri, '');
    }
    this.refreshConfigFileSelection(project);
  }

  private refreshConfigFileSelection(project: ProjectState): void {
    if (project.kind === 'standalone') {
      const file = project.standaloneFile;
      if (file && isConfigFilename(file) && project.files.has(file)) {
        project.configFile = file;
        project.configUri = project.standaloneUri;
      } else {
        project.configFile = null;
        project.configUri = null;
      }
      return;
    }
    let configFile = project.configFile;
    if (configFile && !project.files.has(configFile)) configFile = null;
    if (!configFile) {
      if (project.files.has('fx.yaml')) configFile = 'fx.yaml';
      else if (project.files.has('fx.yml')) configFile = 'fx.yml';
    }
    project.configFile = configFile;
    project.configUri = configFile ? this.uriFor(project.rootUri, configFile) : null;
  }

  private async walkDirectory(project: ProjectState, dirUri: vscode.Uri, relDir: string): Promise<void> {
    let entries: Array<[string, vscode.FileType]>;
    try {
      entries = await vscode.workspace.fs.readDirectory(dirUri);
    } catch (error) {
      if (relDir !== '')
        this.log.error('Fx', `walk:${dirUri.toString()}`, `Could not list ${dirUri.toString()}`, error);
      return;
    }
    const directories: Array<{ uri: vscode.Uri; rel: string }> = [];
    const reads: Array<Promise<void>> = [];
    for (const [name, type] of entries) {
      const isDirectory = (type & vscode.FileType.Directory) !== 0;
      const isSymlink = (type & vscode.FileType.SymbolicLink) !== 0;
      if (isIgnoredEntry(name, isDirectory)) continue;
      const rel = relDir === '' ? name : `${relDir}/${name}`;
      const childUri = vscode.Uri.joinPath(dirUri, name);
      if (isDirectory) {
        if (!isSymlink) directories.push({ uri: childUri, rel });
        continue;
      }
      reads.push(
        (async () => {
          try {
            const bytes = await this.readBytesWithOverlay(childUri, rel);
            project.files.set(rel, { bytes });
          } catch (error) {
            this.log.error('Fx', `read:${childUri.toString()}`, `Could not read ${childUri.toString()}`, error);
          }
        })(),
      );
    }
    await Promise.all(reads);
    for (const directory of directories) {
      await this.walkDirectory(project, directory.uri, directory.rel);
    }
  }

  private openDocumentForUri(uri: vscode.Uri): vscode.TextDocument | null {
    const key = uri.toString();
    for (const document of vscode.workspace.textDocuments) {
      if (document.uri.toString() === key) return document;
    }
    return null;
  }

  private async readBytesWithOverlay(uri: vscode.Uri, rel: string): Promise<Uint8Array> {
    if (isTextOverlayPath(rel) || isConfigFilename(basenamePath(rel))) {
      const document = this.openDocumentForUri(uri);
      if (document) return encodeText(document.getText());
    }
    return vscode.workspace.fs.readFile(uri);
  }

  /** Re-read config metadata and patterns from the current file snapshot. */
  syncConfig(project: ProjectState): void {
    this.refreshConfigFileSelection(project);
    const previous = project.config;
    const configFile = project.configFile;
    let info: LoadedConfigInfo;
    if (!configFile) {
      info = defaultConfig(project);
    } else {
      const entry = project.files.get(configFile);
      if (!entry) {
        info = defaultConfig(project);
      } else {
        const text = decodeText(entry.bytes);
        let configDiagnostics: ConfigDiagnosticData[] = [];
        try {
          configDiagnostics = fxEngine.validateConfig(text, configFile);
        } catch (error) {
          this.log.error('Fx', `config-validate:${project.id}`, 'Could not validate Fx config', error);
        }
        const diagnostics = configDiagnostics.map((diagnostic) =>
          mapConfigDiagnostic({ ...diagnostic, file: configFile }, configFile),
        );
        let parsed: ConfigParsed | null = null;
        let error: string | null = null;
        try {
          parsed = fxEngine.parseConfig(text);
        } catch (parseError) {
          error = parseError instanceof Error ? parseError.message : String(parseError);
        }
        const raw: Record<string, unknown> = parsed && isRecord(parsed.raw) ? parsed.raw : {};
        const parsedProject = parsed ? (parsed.project as Record<string, unknown>) : {};
        const rawProjectName = typeof parsedProject.name === 'string' ? parsedProject.name.trim() : '';
        const projectUnsandboxedRaw = Array.isArray(parsedProject.unsandboxed)
          ? (parsedProject.unsandboxed as unknown[]).filter((item): item is string => typeof item === 'string')
          : [];
        const unsandboxed = [...new Set([...projectUnsandboxedRaw, ...vendorUnsandboxed(raw)])];
        const parsedSecurity: Record<string, unknown> = parsed && isRecord(parsed.security) ? parsed.security : {};
        const security: SecurityInfo = {
          network: parsedSecurity.network === true,
          filesystem: parsedSecurity.filesystem === true,
          extensions:
            parsedSecurity.extensions === 'unsandboxed' || unsandboxed.length > 0 ? 'unsandboxed' : 'sandboxed',
        };
        const folderFallback = project.folderName || basenamePath(project.rootUri.path) || 'Fx Project';
        info = {
          file: configFile,
          text,
          raw,
          projectName: rawProjectName || folderFallback,
          unsandboxed,
          security,
          version: fxVersionState(raw),
          diagnostics,
          configDiagnostics,
          error,
        };
      }
    }
    project.config = info;
    project.name = info.projectName || project.folderName || 'Fx Project';
    project.testPattern = testPatternFromConfig(parsedFx(info));
    project.runPattern = runPatternFromConfig(parsedFx(info));
    const configChanged =
      previous.file !== info.file ||
      previous.text !== info.text ||
      previous.error !== info.error ||
      JSON.stringify(previous.security) !== JSON.stringify(info.security);
    if (configChanged) {
      project.session = null;
      project.sessionKey = null;
    }
  }

  private serializedConfigKey(project: ProjectState): string {
    return `${project.rootUri.toString()}\n${project.configFile ?? ''}\n${project.config.text}\n${JSON.stringify(project.config.security)}`;
  }

  private ensureSession(project: ProjectState): ProjectSessionType {
    this.syncConfig(project);
    const key = this.serializedConfigKey(project);
    const snapshot = this.snapshot(project);
    if (project.session && project.sessionKey === key) {
      try {
        project.session.replace(snapshot);
        return project.session;
      } catch (error) {
        this.log.error('Fx', `session-replace:${project.id}`, 'Project session update failed; rebuilding.', error);
        project.session = null;
      }
    }
    const session = fxEngine.createSession(snapshot, { useConfigFile: true });
    project.session = session;
    project.sessionKey = key;
    return session;
  }

  snapshot(project: ProjectState): FileSet {
    const files: Array<{ path: string; bytes: Uint8Array }> = [];
    for (const [path, entry] of project.files) {
      files.push({ path, bytes: entry.bytes });
    }
    return files;
  }

  fileText(project: ProjectState, rel: string | null | undefined): string | null {
    if (!rel) return null;
    const entry = project.files.get(rel);
    if (!entry) return null;
    return decodeText(entry.bytes);
  }

  allFileTexts(project: ProjectState): Map<string, string> {
    const texts = new Map<string, string>();
    for (const [path, entry] of project.files) {
      if (path.endsWith('.tfx') || isRootConfigPath(path)) texts.set(path, decodeText(entry.bytes));
    }
    return texts;
  }

  async ensureAnalysis(project: ProjectState, fresh = false): Promise<ProjectAnalysis | null> {
    if (!fresh) {
      if (project.analysis !== null) return project.analysis;
      if (project.analysisPromise) return project.analysisPromise.promise;
      return this.startAnalysis(project, project.version);
    }
    for (;;) {
      const version = project.version;
      if (project.analysis !== null && project.analysisVersion === version) return project.analysis;
      if (project.analysisPromise && project.analysisPromise.version === version) {
        const result = await project.analysisPromise.promise;
        if (project.version === version) return result;
        continue;
      }
      await this.startAnalysis(project, version);
      if (project.version === version) return project.analysis;
    }
  }

  private startAnalysis(project: ProjectState, version: number): Promise<ProjectAnalysis | null> {
    if (project.analysisPromise && project.analysisPromise.version === version) {
      return project.analysisPromise.promise;
    }
    const snapshot = this.snapshot(project);
    const fileTexts = new Map<string, string>();
    for (const [path, entry] of project.files) {
      if (path.endsWith('.tfx')) fileTexts.set(path, decodeText(entry.bytes));
    }
    const promise = Promise.resolve().then((): ProjectAnalysis | null => {
      try {
        const raw = fxEngine.analyze(snapshot, { useConfigFile: true });
        const normalized = normalizeAnalysis(raw, fileTexts);
        if (project.version === version) {
          project.analysis = normalized;
          project.analysisError = null;
          project.analysisVersion = version;
        }
        return normalized;
      } catch (error) {
        if (project.version === version) {
          project.analysis = null;
          project.analysisError = error instanceof Error ? error.message : String(error);
          project.analysisVersion = version;
        }
        this.log.error(
          'Fx',
          `analysis:${project.id}:${project.version}`,
          `Could not analyze project ${project.name}`,
          error,
        );
        return null;
      } finally {
        if (project.analysisPromise?.version === version) {
          project.analysisPromise = null;
        }
      }
    });
    project.analysisPromise = { version, promise };
    return promise;
  }

  private scheduleRefresh(project: ProjectState, delay: number): void {
    if (this.disposed) return;
    const existing = this.timers.get(project.id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(
      () => {
        this.timers.delete(project.id);
        void this.refreshProject(project, { explicit: false });
      },
      Math.max(0, delay),
    );
    this.timers.set(project.id, timer);
  }

  private cancelTimer(projectId: string): void {
    const existing = this.timers.get(projectId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(projectId);
    }
  }

  /** Refresh config, project analysis, and diagnostics. */
  async refreshProject(
    project: ProjectState,
    options: { explicit: boolean } = { explicit: false },
  ): Promise<CheckResultData | null> {
    this.cancelTimer(project.id);
    this.syncConfig(project);
    await this.ensureAnalysis(project, true);
    return this.checkProject(project, options);
  }

  async checkProject(
    project: ProjectState,
    options: { explicit: boolean } = { explicit: false },
  ): Promise<CheckResultData | null> {
    const session = this.ensureSession(project);
    const version = project.version;
    const generation = ++project.checkGeneration;
    project.checkRunning = true;
    const started = performance.now();
    let result: CheckResultData;
    try {
      result = await session.check();
    } catch (error) {
      if (project.checkGeneration === generation) project.checkRunning = false;
      this.log.error('Fx', `check:${project.id}:${version}`, `Fx check failed for ${project.name}`, error);
      if (options.explicit) {
        void vscode.window
          .showWarningMessage('Fx check failed. See the Fx Output channel for details.', 'Show Output')
          .then((choice) => {
            if (choice === 'Show Output') this.log.show('Fx');
          });
      }
      return null;
    }
    if (project.checkGeneration !== generation || project.version !== version) {
      if (project.checkGeneration === generation) project.checkRunning = false;
      return null;
    }
    project.checkRunning = false;
    const duration = Math.round(performance.now() - started);
    const mapped: DiagnosticData[] = [];
    const keys = new Set<string>();
    const addDiagnostic = (diagnostic: DiagnosticData) => {
      const key = `${diagnostic.file ?? ''}|${diagnostic.range.start.line}|${diagnostic.range.start.character}|${diagnostic.code ?? ''}|${diagnostic.message}`;
      if (keys.has(key)) return;
      keys.add(key);
      mapped.push(diagnostic);
    };
    for (const diagnostic of project.config.diagnostics) addDiagnostic(diagnostic);
    const texts = this.allFileTexts(project);
    for (const rawDiagnostic of result.diagnostics) {
      const diagnosticFile = typeof rawDiagnostic.file === 'string' ? rawDiagnostic.file : undefined;
      const documentText = diagnosticFile ? texts.get(diagnosticFile) : undefined;
      const mapOptions: { configFile: string; documentText?: string } = {
        configFile: project.configFile ?? DEFAULT_CONFIG_FILE,
      };
      if (documentText !== undefined) mapOptions.documentText = documentText;
      const diagnostic = mapCoreDiagnostic(rawDiagnostic, mapOptions);
      if (diagnostic) {
        addDiagnostic(diagnostic);
      } else {
        this.log.info('Fx', `Check: ${String(rawDiagnostic.message ?? 'Fx problem')}`);
      }
    }
    project.checkResult = result;
    project.diagnostics = mapped;
    project.diagnosticsVersion += 1;
    project.lastCheckAt = Date.now();
    project.lastCheckDurationMs = duration;
    this.diagnostics.applyProject(project.id, project.rootUri, mapped, project.configFile ?? result.files[0] ?? null);
    this.emitter.fire(project);
    return result;
  }

  async buildProject(project: ProjectState): Promise<BuildResultData> {
    const session = this.ensureSession(project);
    return session.build();
  }

  recordBuild(project: ProjectState, info: LastBuildInfo): void {
    project.lastBuild = info;
    this.emitter.fire(project);
  }

  /** Force a full disk rescan for the Refresh Project command. */
  async reloadProject(project: ProjectState): Promise<CheckResultData | null> {
    this.cancelTimer(project.id);
    const versionBefore = project.version;
    project.analysis = null;
    project.analysisVersion = 0;
    project.analysisPromise = null;
    project.session = null;
    project.sessionKey = null;
    await this.loadFullSnapshot(project);
    project.version = Math.max(project.version, versionBefore + 1);
    this.syncConfig(project);
    return this.refreshProject(project, { explicit: false });
  }

  private async handleDocumentChanged(document: vscode.TextDocument): Promise<void> {
    if (document.isClosed) return;
    const uri = document.uri;
    if (uri.scheme === 'untitled' || uri.scheme === 'output' || uri.scheme === 'debug') return;
    const relBase = basenamePath(uri.path);
    if (!isTextOverlayPath(relBase) && !isConfigFilename(relBase)) return;
    const project = await this.findProjectForDocument(uri);
    if (!project) return;
    const rel = relativePath(project.rootUri.path, uri.path);
    if (rel === null || rel === '') return;
    if (isIgnoredRelativePath(rel)) return;
    project.files.set(rel, { bytes: encodeText(document.getText()) });
    project.version += 1;
    const rootConfig = isRootConfigPath(rel);
    if (rootConfig) {
      project.session = null;
      this.syncConfig(project);
      this.scheduleRefresh(project, 150);
    } else {
      const delay = vscode.workspace.getConfiguration('fx').get<number>('diagnostics.debounceMs', 400);
      this.scheduleRefresh(project, Math.min(5000, Math.max(0, delay)));
    }
  }

  private async handleDocumentSaved(document: vscode.TextDocument): Promise<void> {
    const uri = document.uri;
    if (uri.scheme === 'untitled') return;
    const project = await this.findProjectForDocument(uri);
    if (!project) return;
    const rel = relativePath(project.rootUri.path, uri.path);
    if (rel === null || rel === '') return;
    if (isIgnoredRelativePath(rel)) return;
    if (isTextOverlayPath(rel) || isConfigFilename(basenamePath(rel))) {
      project.files.set(rel, { bytes: encodeText(document.getText()) });
      project.version += 1;
    }
    if (isRootConfigPath(rel)) {
      project.session = null;
      this.syncConfig(project);
    }
    this.cancelTimer(project.id);
    await this.refreshProject(project, { explicit: false });
  }

  private async handleDocumentClosed(document: vscode.TextDocument): Promise<void> {
    const uri = document.uri;
    const project = this.getProjectContaining(uri);
    if (!project) return;
    if (project.kind === 'standalone') {
      this.removeProject(project);
      return;
    }
    const rel = relativePath(project.rootUri.path, uri.path);
    if (rel === null || rel === '') return;
    if (!isTextOverlayPath(rel) && !isConfigFilename(basenamePath(rel))) return;
    const fileUri = this.uriFor(project.rootUri, rel);
    try {
      const stat = await vscode.workspace.fs.stat(fileUri);
      if ((stat.type & vscode.FileType.Directory) !== 0) return;
      const bytes = await vscode.workspace.fs.readFile(fileUri);
      project.files.set(rel, { bytes });
    } catch {
      project.files.delete(rel);
    }
    project.version += 1;
    if (isRootConfigPath(rel)) {
      project.session = null;
      this.syncConfig(project);
    }
    this.scheduleRefresh(project, 100);
  }

  private projectOwnedByFolder(project: ProjectState, folderUri: vscode.Uri): boolean {
    if (project.kind !== 'project' || !project.folderUri) return false;
    return sameResource(project.folderUri, folderUri);
  }

  private removeProject(project: ProjectState): void {
    this.cancelTimer(project.id);
    if (!this.projects.delete(project.id)) return;
    this.diagnostics.applyProject(project.id, project.rootUri, [], project.configFile);
    this.emitter.fire(project);
  }

  private findProjectForWatcher(uri: vscode.Uri): ProjectState | null {
    let best: ProjectState | null = null;
    for (const project of this.projects.values()) {
      if (project.kind !== 'project') continue;
      if (project.rootUri.scheme !== uri.scheme || project.rootUri.authority !== uri.authority) continue;
      if (!isInsidePath(project.rootUri.path, uri.path)) continue;
      if (best === null || project.rootUri.path.length > best.rootUri.path.length) best = project;
    }
    return best;
  }

  private async handleWatcherEvent(uri: vscode.Uri, kind: 'create' | 'change' | 'delete'): Promise<void> {
    const project = this.findProjectForWatcher(uri);
    if (!project) return;
    const rel = relativePath(project.rootUri.path, uri.path);
    if (rel === null || rel === '') return;
    if (isIgnoredRelativePath(rel)) return;
    if (kind === 'delete') {
      let removed = false;
      if (project.files.delete(rel)) removed = true;
      const prefix = `${rel}/`;
      for (const path of [...project.files.keys()]) {
        if (path.startsWith(prefix)) {
          project.files.delete(path);
          removed = true;
        }
      }
      if (!removed) return;
      project.version += 1;
      if (isRootConfigPath(rel)) {
        project.configFile = null;
        project.configUri = null;
        project.session = null;
      }
    } else {
      try {
        const bytes = await this.readBytesWithOverlay(uri, rel);
        project.files.set(rel, { bytes });
      } catch {
        return;
      }
      project.version += 1;
      if (isRootConfigPath(rel)) {
        project.configFile = rel;
        project.configUri = uri;
        project.session = null;
        this.syncConfig(project);
      }
    }
    this.scheduleRefresh(project, isRootConfigPath(rel) ? 75 : 350);
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const watcher of this.watchers) watcher.dispose();
    this.watchers.length = 0;
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
    this.emitter.dispose();
  }
}

function patternSetting(value: unknown): { pattern?: unknown } | false | null | undefined {
  if (value === false || value === null) return value;
  if (isRecord(value)) return value;
  return undefined;
}

function parsedFx(info: LoadedConfigInfo): {
  tests?: { pattern?: unknown } | false | null;
  run?: { pattern?: unknown } | false | null;
} | null {
  if (!isRecord(info.raw.fx)) return null;
  const result: {
    tests?: { pattern?: unknown } | false | null;
    run?: { pattern?: unknown } | false | null;
  } = {};
  const tests = patternSetting(info.raw.fx.tests);
  const run = patternSetting(info.raw.fx.run);
  if (tests !== undefined) result.tests = tests;
  if (run !== undefined) result.run = run;
  return result;
}
