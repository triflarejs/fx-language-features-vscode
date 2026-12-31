/** Test Explorer integration and headless run execution over the Fx Core runtime. */
import * as vscode from 'vscode';
import type { ExecutionOptions, FileSet } from '@triflarejs/fx-core';
import { tokenizeWithComments } from '@triflarejs/fx-core/language';
import { fxEngine } from '../engine/engine.ts';
import { matchesGlob } from '../shared/glob.ts';
import { normalizePath } from '../shared/paths.ts';
import { createRunTracker, shouldIgnoreResult, type RunTracker } from '../shared/runner-state.ts';
import {
  discoverTestsFromAnalysis,
  mapTestOutcome,
  reportTests,
  type DiscoveredTest,
  type MappedTestOutcome,
} from '../shared/test-results.ts';
import type { RunReportData, TestOutcomeData, TestReportData } from '../shared/types.ts';
import type { FxPlatform } from '../platform/types.ts';
import type { FxLog } from './logging.ts';
import type { ProjectService, ProjectState } from './project-service.ts';

interface TestEntry {
  project: ProjectState;
  test: DiscoveredTest;
  item: vscode.TestItem;
}

interface ProjectTests {
  project: ProjectState;
  root: vscode.TestItem;
  files: Map<string, vscode.TestItem>;
  entries: TestEntry[];
  byKey: Map<string, TestEntry[]>;
  signature: string;
}

interface TestRunContext {
  project: ProjectState;
  run: vscode.TestRun;
  entries: TestEntry[];
  byKey: Map<string, TestEntry[]>;
  handled: Set<string>;
  started: Set<string>;
}

export interface TestExecutionSummary {
  ran: number;
  failed: number;
  errors: number;
  cancelled: boolean;
}

export interface TestRunOutcomeObservation {
  id: string;
  label: string;
  status: 'passed' | 'failed' | 'errored' | 'skipped';
  message?: string;
}

export interface TestRunObservation {
  outcomes: TestRunOutcomeObservation[];
  output: string[];
  ended: boolean;
}

export interface HeadlessRunObservation {
  ok: boolean;
  exitCode: number | null;
  prints: string[];
  warnings: string[];
  errors: string[];
  error: string;
}

function toRange(range: {
  start: { line: number; character: number };
  end: { line: number; character: number };
}): vscode.Range {
  return new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character);
}

function fileUri(rootUri: vscode.Uri, file: string): vscode.Uri {
  const normalized = normalizePath(file).replace(/^\/+/u, '');
  if (normalized === '' || normalized === '.') return rootUri;
  return vscode.Uri.joinPath(rootUri, ...normalized.split('/'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return fallback;
}

function keyFor(file: string, name: string): string {
  return `${normalizePath(file)}\u0000${name}`;
}

function outcomeFromEvent(event: Record<string, unknown>): TestOutcomeData | null {
  if (typeof event.name !== 'string' || typeof event.file !== 'string' || typeof event.status !== 'string') {
    return null;
  }
  const outcome: TestOutcomeData = {
    file: event.file,
    name: event.name,
    status: event.status as TestOutcomeData['status'],
    durationMs: typeof event.durationMs === 'number' ? event.durationMs : 0,
  };
  if (isRecord(event.error)) {
    outcome.error = event.error as NonNullable<TestOutcomeData['error']>;
  }
  if (Array.isArray(event.prints)) outcome.prints = event.prints.map((line) => String(line));
  if (typeof event.ticks === 'number') outcome.ticks = event.ticks;
  if (typeof event.seed === 'number') outcome.seed = event.seed;
  if (typeof event.generatorVersion === 'string') outcome.generatorVersion = event.generatorVersion;
  if (Array.isArray(event.generated)) outcome.generated = Array.from(event.generated as unknown[]);
  if (typeof event.generatedCount === 'number') outcome.generatedCount = event.generatedCount;
  return outcome;
}

function failureMessage(outcome: TestOutcomeData, project: ProjectState): vscode.TestMessage {
  const mapped = mapTestOutcome(outcome);
  const message = new vscode.TestMessage(mapped.message);
  const file = mapped.location.file ?? outcome.file;
  if (mapped.location.range) {
    message.location = new vscode.Location(fileUri(project.rootUri, file), toRange(mapped.location.range));
  }
  return message;
}

function failureText(outcome: TestOutcomeData): string {
  const mapped = mapTestOutcome(outcome);
  return mapped.message;
}

export class FxRunner implements vscode.Disposable {
  private readonly service: ProjectService;
  private readonly platform: FxPlatform;
  private readonly log: FxLog;
  private readonly controller = vscode.tests.createTestController('fx', 'Triflare Fx');
  private readonly projectTests = new Map<string, ProjectTests>();
  private readonly tracker: RunTracker = createRunTracker();
  private readonly serviceListener: vscode.Disposable;
  private readonly profile: vscode.TestRunProfile;
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private activeAbort: AbortController | null = null;
  private activeToken = 0;
  private disposed = false;
  private lastTestRun: TestRunObservation | null = null;
  private lastHeadlessRun: HeadlessRunObservation | null = null;

  constructor(service: ProjectService, platform: FxPlatform, log: FxLog) {
    this.service = service;
    this.platform = platform;
    this.log = log;
    this.controller.refreshHandler = async (token) => {
      await this.refreshAll(token);
    };
    this.controller.resolveHandler = async (item) => {
      if (!item) {
        await this.refreshAll();
        return;
      }
      const project = this.findProjectForItem(item);
      if (project) await this.refreshProjectTests(project, false);
    };
    this.profile = this.controller.createRunProfile(
      'Run',
      vscode.TestRunProfileKind.Run,
      (request, token) => this.executeTestRequest(request, token).then(() => undefined),
      true,
    );
    this.serviceListener = this.service.onDidChange((project) => {
      if (this.disposed) return;
      if (!this.service.getProjects().includes(project)) {
        this.removeProjectTests(project.id);
        return;
      }
      void this.refreshProjectTests(project, false);
    });
  }

  getLastTestRun(): TestRunObservation | null {
    if (!this.lastTestRun) return null;
    return {
      outcomes: this.lastTestRun.outcomes.map((outcome) => ({ ...outcome })),
      output: [...this.lastTestRun.output],
      ended: this.lastTestRun.ended,
    };
  }

  getLastHeadlessRun(): HeadlessRunObservation | null {
    if (!this.lastHeadlessRun) return null;
    return {
      ...this.lastHeadlessRun,
      prints: [...this.lastHeadlessRun.prints],
      warnings: [...this.lastHeadlessRun.warnings],
      errors: [...this.lastHeadlessRun.errors],
    };
  }

  private removeProjectTests(projectId: string): void {
    const tests = this.projectTests.get(projectId);
    if (!tests) return;
    this.projectTests.delete(projectId);
    this.controller.items.delete(tests.root.id);
  }

  get activeInfo(): { kind: string; label: string } | null {
    const active = this.tracker.active;
    return active ? { kind: active.kind, label: active.label } : null;
  }

  private findProjectForItem(item: vscode.TestItem): ProjectState | null {
    for (const tests of this.projectTests.values()) {
      if (tests.root.id === item.id) return tests.project;
      for (const entry of tests.entries) {
        if (entry.item.id === item.id) return tests.project;
      }
      for (const file of tests.files.values()) {
        if (file.id === item.id) return tests.project;
      }
    }
    return null;
  }

  async refreshAll(token?: vscode.CancellationToken): Promise<void> {
    const projects = this.service.getProjects();
    for (const project of projects) {
      if (token?.isCancellationRequested) return;
      await this.refreshProjectTests(project, true);
    }
    if (projects.length === 0) {
      const active = await this.service.getActiveProject();
      if (active) await this.refreshProjectTests(active, true);
    }
  }

  async refreshProjectTests(project: ProjectState, fresh: boolean): Promise<void> {
    if (this.disposed) return;
    this.service.syncConfig(project);
    const analysis = await this.service.ensureAnalysis(project, fresh);
    const groups = analysis ? discoverTestsFromAnalysis(analysis, project.rootUri.toString(), project.testPattern) : [];
    const existing = this.projectTests.get(project.id);
    const signature = JSON.stringify(
      groups.map((group) => [group.file, group.tests.map((test) => [test.id, test.name, test.line, test.column])]),
    );
    if (existing && existing.signature === signature && existing.project === project) {
      existing.root.label = project.name;
      return;
    }
    const root =
      existing?.root ?? this.controller.createTestItem(`fx:root:${project.id}`, project.name, project.rootUri);
    root.label = project.name;
    root.description = project.configFile ?? '';
    const files = new Map<string, vscode.TestItem>();
    const entries: TestEntry[] = [];
    const byKey = new Map<string, TestEntry[]>();
    const fileItems: vscode.TestItem[] = [];
    for (const group of groups) {
      const fileItem = this.controller.createTestItem(
        `fx:file:${project.id}:${group.file}`,
        group.file,
        fileUri(project.rootUri, group.file),
      );
      const testItems: vscode.TestItem[] = [];
      for (const test of group.tests) {
        const testItem = this.controller.createTestItem(test.id, test.name, fileUri(project.rootUri, test.file));
        testItem.range = toRange(test.range);
        const entry: TestEntry = { project, test, item: testItem };
        entries.push(entry);
        const list = byKey.get(keyFor(test.file, test.name)) ?? [];
        list.push(entry);
        byKey.set(keyFor(test.file, test.name), list);
        testItems.push(testItem);
      }
      fileItem.children.replace(testItems);
      files.set(group.file, fileItem);
      fileItems.push(fileItem);
    }
    root.children.replace(fileItems);
    this.projectTests.set(project.id, { project, root, files, entries, byKey, signature });
    if (!existing) this.controller.items.add(root);
  }

  async runAllTests(project: ProjectState): Promise<TestExecutionSummary> {
    await this.refreshProjectTests(project, true);
    const tests = this.projectTests.get(project.id);
    if (!tests || tests.entries.length === 0) {
      void vscode.window.showWarningMessage('No Fx tests were found for this project.');
      return { ran: 0, failed: 0, errors: 0, cancelled: false };
    }
    const request = new vscode.TestRunRequest([tests.root]);
    const tokenSource = new vscode.CancellationTokenSource();
    try {
      return await this.executeTestRequest(request, tokenSource.token);
    } finally {
      tokenSource.dispose();
    }
  }

  async runFileTests(
    project: ProjectState,
    file: string,
    selectedTest?: { name: string; line?: number; column?: number },
  ): Promise<TestExecutionSummary> {
    await this.refreshProjectTests(project, true);
    const tests = this.projectTests.get(project.id);
    if (!tests) {
      void vscode.window.showWarningMessage('No Fx tests were found for this file.');
      return { ran: 0, failed: 0, errors: 0, cancelled: false };
    }
    let include: vscode.TestItem[];
    if (selectedTest) {
      const list = tests.byKey.get(keyFor(file, selectedTest.name)) ?? [];
      const match =
        list.find(
          (entry) =>
            (selectedTest.line === undefined || entry.test.line === selectedTest.line) &&
            (selectedTest.column === undefined || entry.test.column === selectedTest.column),
        ) ?? list[0];
      if (!match) {
        void vscode.window.showWarningMessage(`No test named "${selectedTest.name}" was found in ${file}.`);
        return { ran: 0, failed: 0, errors: 0, cancelled: false };
      }
      include = [match.item];
    } else {
      const fileItem = tests.files.get(normalizePath(file));
      if (!fileItem) {
        void vscode.window.showWarningMessage(`No Fx tests were found in ${file}.`);
        return { ran: 0, failed: 0, errors: 0, cancelled: false };
      }
      include = [fileItem];
    }
    const request = new vscode.TestRunRequest(include);
    const tokenSource = new vscode.CancellationTokenSource();
    try {
      return await this.executeTestRequest(request, tokenSource.token);
    } finally {
      tokenSource.dispose();
    }
  }

  private collectEntries(item: vscode.TestItem, entries: TestEntry[]): TestEntry[] {
    const direct = this.projectTests.get(this.findProjectForItem(item)?.id ?? '');
    if (direct) {
      const own = direct.entries.find((entry) => entry.item.id === item.id);
      if (own) {
        entries.push(own);
        return entries;
      }
      if (item.children.size === 0) return entries;
    }
    item.children.forEach((child) => {
      this.collectEntries(child, entries);
    });
    return entries;
  }

  private async executeTestRequest(
    request: vscode.TestRunRequest,
    token: vscode.CancellationToken,
  ): Promise<TestExecutionSummary> {
    await this.refreshAll(token);
    const observation: TestRunObservation = { outcomes: [], output: [], ended: false };
    this.lastTestRun = observation;
    const run = this.observeTestRun(this.controller.createTestRun(request, 'Fx Tests'), observation);
    const summary: TestExecutionSummary = { ran: 0, failed: 0, errors: 0, cancelled: false };
    try {
      const includeEntries: TestEntry[] = [];
      if (request.include === undefined) {
        for (const tests of this.projectTests.values()) includeEntries.push(...tests.entries);
      } else {
        for (const item of request.include) this.collectEntries(item, includeEntries);
      }
      const excludedIds = new Set<string>();
      for (const item of request.exclude ?? []) {
        for (const entry of this.collectEntries(item, [])) excludedIds.add(entry.item.id);
      }
      const uniqueEntries = new Map<string, TestEntry>();
      for (const entry of includeEntries) {
        if (excludedIds.has(entry.item.id)) continue;
        uniqueEntries.set(entry.item.id, entry);
      }
      const selected = [...uniqueEntries.values()].sort((left, right) => {
        const leftKey = keyFor(left.test.file, left.test.name);
        const rightKey = keyFor(right.test.file, right.test.name);
        if (leftKey !== rightKey) return leftKey.localeCompare(rightKey);
        return left.test.line - right.test.line;
      });
      if (selected.length === 0) {
        run.appendOutput('No Fx tests were selected.\r\n');
        this.log.info('Fx Test', 'No Fx tests were selected.');
        return summary;
      }
      const byProject = new Map<string, TestEntry[]>();
      for (const entry of selected) {
        const list = byProject.get(entry.project.id) ?? [];
        list.push(entry);
        byProject.set(entry.project.id, list);
      }
      for (const group of byProject.values()) {
        if (token.isCancellationRequested) {
          summary.cancelled = true;
          for (const entry of group) run.skipped(entry.item);
          break;
        }
        const project = group[0]?.project;
        if (!project) continue;
        this.service.syncConfig(project);
        const snapshot = this.service.snapshot(project);
        const security = { ...project.config.security };
        const allowed = await this.confirmElevated(project, 'test');
        if (!allowed) {
          run.appendOutput(`Skipped ${project.name}: permission was not granted.\r\n`);
          for (const entry of group) run.skipped(entry.item);
          continue;
        }
        const result = await this.runProjectTests(run, project, group, token, snapshot, security);
        summary.ran += result.ran;
        summary.failed += result.failed;
        summary.errors += result.errors;
        if (result.cancelled) {
          summary.cancelled = true;
          break;
        }
      }
      return summary;
    } finally {
      run.end();
    }
  }

  private observeTestRun(run: vscode.TestRun, observation: TestRunObservation): vscode.TestRun {
    const statusMethods: Record<string, TestRunOutcomeObservation['status']> = {
      passed: 'passed',
      failed: 'failed',
      errored: 'errored',
      skipped: 'skipped',
    };
    const record = (status: TestRunOutcomeObservation['status'], args: unknown[]): void => {
      const item = args[0] as vscode.TestItem | undefined;
      if (!item || typeof item !== 'object') return;
      let message: string | undefined;
      const messageArg = status === 'failed' || status === 'errored' ? args[1] : undefined;
      if (typeof messageArg === 'string') message = messageArg;
      else if (isRecord(messageArg) && typeof messageArg.message === 'string') message = messageArg.message;
      const outcome: TestRunOutcomeObservation = {
        id: String(item.id),
        label: String(item.label),
        status,
      };
      if (message !== undefined) outcome.message = message;
      observation.outcomes.push(outcome);
    };
    return new Proxy(run, {
      get: (target, property) => {
        const value = Reflect.get(target, property, target) as unknown;
        if (typeof property === 'string' && typeof value === 'function') {
          const invoke = value as (...args: unknown[]) => unknown;
          if (property === 'end') {
            return (...args: unknown[]) => {
              observation.ended = true;
              return invoke.apply(target, args);
            };
          }
          if (property === 'appendOutput') {
            return (...args: unknown[]) => {
              if (typeof args[0] === 'string') observation.output.push(args[0]);
              return invoke.apply(target, args);
            };
          }
          const status = statusMethods[property];
          if (status) {
            return (...args: unknown[]) => {
              record(status, args);
              return invoke.apply(target, args);
            };
          }
          return invoke.bind(target);
        }
        return value;
      },
    });
  }

  private async runProjectTests(
    run: vscode.TestRun,
    project: ProjectState,
    group: TestEntry[],
    token: vscode.CancellationToken,
    snapshot: FileSet,
    security: ProjectState['config']['security'],
  ): Promise<TestExecutionSummary> {
    const summary: TestExecutionSummary = { ran: 0, failed: 0, errors: 0, cancelled: false };
    if (this.activeAbort) this.activeAbort.abort();
    const abort = new AbortController();
    this.activeAbort = abort;
    const active = this.tracker.start('test', project.name);
    this.activeToken = active.token;
    this.emitter.fire();
    let aborted = false;
    const cancelListener = token.onCancellationRequested(() => {
      aborted = true;
      abort.abort();
    });
    const context: TestRunContext = {
      project,
      run,
      entries: group,
      byKey: new Map(),
      handled: new Set(),
      started: new Set(),
    };
    for (const entry of group) {
      const key = keyFor(entry.test.file, entry.test.name);
      const list = context.byKey.get(key) ?? [];
      list.push(entry);
      context.byKey.set(key, list);
    }
    const selections = [
      ...new Map(
        group.map((entry) => [
          keyFor(entry.test.file, entry.test.name),
          { name: entry.test.name, file: entry.test.file },
        ]),
      ).values(),
    ];
    const started = performance.now();
    this.log.info(
      'Fx Test',
      `Testing ${project.name}: ${selections.length} selected test${selections.length === 1 ? '' : 's'}`,
    );
    let report: TestReportData;
    try {
      let platformOptions: Partial<ExecutionOptions>;
      try {
        platformOptions = this.platform.executionOptions();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log.error('Fx Test', 'platform:test', `Could not start the Fx test runtime: ${message}`, error);
        run.appendOutput(`Could not start the Fx test runtime: ${message}\r\n`);
        for (const entry of group) {
          if (!context.handled.has(entry.item.id)) {
            run.errored(entry.item, new vscode.TestMessage(message));
            context.handled.add(entry.item.id);
            summary.errors += 1;
          }
        }
        return summary;
      }
      const options: ExecutionOptions = {
        ...platformOptions,
        testSelection: selections,
        signal: abort.signal,
        security,
        prompt: async (message) => {
          const answer = await vscode.window.showInputBox({
            prompt: String(message),
            ignoreFocusOut: true,
          });
          return answer ?? '';
        },
        onEvent: (event: unknown) => {
          if (!isRecord(event)) return;
          this.handleTestEvent(context, event);
        },
      };
      report = await fxEngine.test(snapshot, options);
      let ignored = shouldIgnoreResult(this.tracker.generation, active.token, aborted);
      if (ignored || token.isCancellationRequested) {
        ignored = true;
        summary.cancelled = true;
        for (const entry of group) {
          if (!context.handled.has(entry.item.id)) {
            run.skipped(entry.item);
            context.handled.add(entry.item.id);
          }
        }
        run.appendOutput('Test run cancelled.\r\n');
        this.log.info('Fx Test', 'Test run cancelled.');
      } else {
        this.applyTestReport(context, report, summary);
      }
    } catch (error) {
      if (aborted || token.isCancellationRequested) {
        summary.cancelled = true;
        for (const entry of group) {
          if (!context.handled.has(entry.item.id)) {
            run.skipped(entry.item);
            context.handled.add(entry.item.id);
          }
        }
        run.appendOutput('Test run cancelled.\r\n');
        this.log.info('Fx Test', 'Test run cancelled.');
      } else {
        const message = error instanceof Error ? error.message : String(error);
        this.log.error('Fx Test', `test:${project.id}`, `Fx test run failed for ${project.name}`, error);
        run.appendOutput(`Fx test run failed: ${message}\r\n`);
        for (const entry of group) {
          if (!context.handled.has(entry.item.id)) {
            run.errored(entry.item, new vscode.TestMessage(message));
            context.handled.add(entry.item.id);
            summary.errors += 1;
          }
        }
      }
    } finally {
      cancelListener.dispose();
      const elapsed = Math.round(performance.now() - started);
      const current = this.tracker.isActive(active.token);
      if (current) {
        this.tracker.finish(active.token, 'test');
        if (this.activeToken === active.token) {
          this.activeAbort = null;
          this.emitter.fire();
        }
      }
      const passed = Math.max(0, summary.ran - summary.failed - summary.errors);
      this.log.info(
        'Fx Test',
        `Test run finished in ${elapsed}ms: ${passed} passed, ${summary.failed} failed, ${summary.errors} errors${summary.cancelled ? ' (cancelled)' : ''}.`,
      );
    }
    return summary;
  }

  private handleTestEvent(context: TestRunContext, event: Record<string, unknown>): void {
    const type = typeof event.event === 'string' ? event.event : '';
    if (type === 'test-start') {
      const file = typeof event.file === 'string' ? event.file : '';
      const name = typeof event.name === 'string' ? event.name : '';
      const entry = this.claimTestEntry(context, file, name);
      if (entry && !context.started.has(entry.item.id)) {
        context.run.started(entry.item);
        context.started.add(entry.item.id);
      }
      return;
    }
    if (type === 'test-result') {
      const outcome = outcomeFromEvent(event);
      if (!outcome) return;
      this.applyOutcome(context, outcome, null);
      return;
    }
    if (type === 'diagnostic') {
      const message = stringValue(event.message, 'Fx test diagnostic');
      const file = typeof event.file === 'string' && event.file !== '' ? `${event.file}: ` : '';
      const line = `${file}${message}`;
      this.log.info('Fx Test', `Diagnostic: ${line}`);
      context.run.appendOutput(`${line}\r\n`);
      return;
    }
    if (type === 'output') {
      const text = stringValue(event.text);
      if (text === '') return;
      const output = `${text.replace(/\r?\n/gu, ' ')}\r\n`;
      this.log.line('Fx Test', text);
      context.run.appendOutput(output);
    }
  }

  private claimTestEntry(context: TestRunContext, file: string, name: string): TestEntry | null {
    const list = context.byKey.get(keyFor(file, name)) ?? [];
    for (const entry of list) {
      if (!context.handled.has(entry.item.id)) return entry;
    }
    return null;
  }

  private applyOutcome(context: TestRunContext, outcome: TestOutcomeData, summary: TestExecutionSummary | null): void {
    const entry = this.claimTestEntry(context, outcome.file, outcome.name);
    if (!entry || context.handled.has(entry.item.id)) return;
    context.handled.add(entry.item.id);
    const mapped: MappedTestOutcome = mapTestOutcome(outcome);
    if (outcome.prints && outcome.prints.length > 0) {
      for (const line of outcome.prints) this.log.line('Fx Test', line);
    }
    if (mapped.output !== '') {
      context.run.appendOutput(mapped.output, undefined, entry.item);
    }
    const duration = mapped.durationMs;
    if (!context.started.has(entry.item.id)) {
      context.run.started(entry.item);
      context.started.add(entry.item.id);
    }
    if (mapped.status === 'passed') {
      context.run.passed(entry.item, duration);
      if (summary) summary.ran += 1;
    } else if (mapped.status === 'failed') {
      context.run.failed(entry.item, failureMessage(outcome, context.project), duration);
      if (summary) summary.failed += 1;
      this.log.info('Fx Test', `FAIL ${outcome.file}: ${outcome.name}\n${failureText(outcome)}`);
    } else if (mapped.status === 'error') {
      context.run.errored(entry.item, failureMessage(outcome, context.project), duration);
      if (summary) summary.errors += 1;
      this.log.info('Fx Test', `ERROR ${outcome.file}: ${outcome.name}\n${failureText(outcome)}`);
    } else if (mapped.status === 'pending' || mapped.status === 'skipped') {
      context.run.skipped(entry.item);
    } else {
      context.run.skipped(entry.item);
    }
  }

  private applyTestReport(context: TestRunContext, report: TestReportData, summary: TestExecutionSummary): void {
    const diagnostics = Array.isArray(report.diagnostics)
      ? report.diagnostics.map((item) => String(item.message ?? '')).filter((item) => item !== '')
      : [];
    for (const message of diagnostics) {
      this.log.info('Fx Test', `Diagnostic: ${message}`);
      context.run.appendOutput(`${message}\r\n`);
    }
    const outcomes = reportTests(report);
    for (const outcome of outcomes) {
      this.applyOutcome(context, outcome, null);
    }
    const counts = report.counts ?? {};
    const countValue = (key: string): number => (typeof counts[key] === 'number' ? Number(counts[key]) : 0);
    summary.ran = countValue('passed') + countValue('failed') + countValue('errors');
    summary.failed = countValue('failed');
    summary.errors = countValue('errors');
    const setupMessage =
      diagnostics.join('\n') || (!report.ok ? `Fx test run failed (exit code ${report.exitCode ?? 1}).` : '');
    for (const entry of context.entries) {
      if (context.handled.has(entry.item.id)) continue;
      context.handled.add(entry.item.id);
      if (setupMessage !== '') {
        context.run.errored(entry.item, new vscode.TestMessage(setupMessage));
        summary.errors += 1;
      } else {
        context.run.skipped(entry.item);
      }
    }
    if (!report.ok && outcomes.length === 0) {
      context.run.appendOutput(`${setupMessage || 'Fx test run failed.'}\r\n`);
    }
  }

  async runHeadless(project: ProjectState, requestedRunFile?: string): Promise<RunReportData | null> {
    this.lastHeadlessRun = null;
    this.service.syncConfig(project);
    let runFile = requestedRunFile;
    if (runFile && !project.files.has(runFile)) runFile = undefined;
    if (!runFile) {
      const candidates = [...project.files.keys()]
        .filter((file) => file.endsWith('.tfx') && matchesGlob(file, project.runPattern))
        .sort((left, right) => left.localeCompare(right));
      if (candidates.length === 0) {
        void vscode.window.showWarningMessage(`No run files match ${project.runPattern} in ${project.name}.`);
        return null;
      }
      if (candidates.length === 1) {
        runFile = candidates[0];
      } else {
        const picked = await vscode.window.showQuickPick(
          candidates.map((file) => ({ label: file })),
          { placeHolder: 'Select the run entry point' },
        );
        if (!picked) return null;
        runFile = picked.label;
      }
    }
    if (this.platform.kind === 'web' && !this.platform.supportsPrompts && this.projectUsesPrompt(project)) {
      const message =
        'This project uses run.prompt, but this browser does not provide SharedArrayBuffer. Run needs shared memory to deliver input answers; open the folder in desktop VS Code or a browser with shared memory support.';
      void vscode.window.showWarningMessage(message);
      this.log.info('Fx Run', message);
      return null;
    }
    this.service.syncConfig(project);
    const snapshot = this.service.snapshot(project);
    const security = { ...project.config.security };
    const allowed = await this.confirmElevated(project, 'run');
    if (!allowed) {
      this.log.info('Fx Run', `Run cancelled: permission was not granted for ${project.name}.`);
      return null;
    }
    if (this.activeAbort) this.activeAbort.abort();
    const abort = new AbortController();
    this.activeAbort = abort;
    const active = this.tracker.start('run', project.name);
    this.activeToken = active.token;
    this.emitter.fire();
    const streamed: Record<string, number> = { print: 0, warn: 0, prompt: 0 };
    const startedAt = performance.now();
    this.log.info('Fx Run', `Running ${project.name}${runFile ? ` (${runFile})` : ''}`);
    try {
      let platformOptions: Partial<ExecutionOptions>;
      try {
        platformOptions = this.platform.executionOptions();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log.error('Fx Run', 'platform:run', `Could not start the Fx run runtime: ${message}`, error);
        void vscode.window.showWarningMessage(`Fx run could not start: ${message}`, 'Show Output').then((choice) => {
          if (choice === 'Show Output') this.log.show('Fx Run');
        });
        return null;
      }
      const options: ExecutionOptions = {
        ...platformOptions,
        ...(runFile ? { entry: runFile } : {}),
        signal: abort.signal,
        security,
        prompt: async (message) => {
          const answer = await vscode.window.showInputBox({
            prompt: String(message),
            ignoreFocusOut: true,
          });
          return answer ?? '';
        },
        onEvent: (event: unknown) => {
          if (!isRecord(event)) return;
          if (event.event === 'output') {
            const type = typeof event.type === 'string' ? event.type : 'print';
            const text = stringValue(event.text);
            if (type === 'print') this.log.line('Fx Run', text);
            else if (type === 'warn') this.log.line('Fx Run', `Warning: ${text}`);
            else if (type === 'prompt') this.log.line('Fx Run', `Prompt: ${text}`);
            if (type !== 'error') streamed[type] = (streamed[type] ?? 0) + 1;
          }
        },
      };
      const report = await fxEngine.run(snapshot, options);
      if (abort.signal.aborted || !this.tracker.isActive(active.token)) {
        this.log.info('Fx Run', 'Run cancelled.');
        return null;
      }
      const prints = Array.isArray(report.prints) ? report.prints : [];
      for (let index = streamed.print ?? 0; index < prints.length; index += 1) {
        this.log.line('Fx Run', prints[index] ?? '');
      }
      const warnings = Array.isArray(report.warnings) ? report.warnings : [];
      for (let index = streamed.warn ?? 0; index < warnings.length; index += 1) {
        this.log.line('Fx Run', `Warning: ${warnings[index] ?? ''}`);
      }
      const errors = Array.isArray(report.errors) ? report.errors : [];
      const primaryError = report.error?.message ? String(report.error.message) : '';
      this.lastHeadlessRun = {
        ok: report.ok === true,
        exitCode: typeof report.exitCode === 'number' ? report.exitCode : null,
        prints: [...prints],
        warnings: [...warnings],
        errors: [...errors],
        error: primaryError,
      };
      for (const entry of errors) {
        const text = String(entry ?? '');
        if (text === '' || (primaryError !== '' && (text === primaryError || primaryError.includes(text)))) continue;
        this.log.line('Fx Run', `Error: ${text}`);
      }
      if (primaryError !== '') {
        this.log.line('Fx Run', `Error: ${primaryError}`);
      }
      const elapsed = Math.round(performance.now() - startedAt);
      this.log.info(
        'Fx Run',
        `Run finished in ${elapsed}ms (${report.ok ? 'ok' : 'failed'}, exit code ${report.exitCode ?? (report.ok ? 0 : 1)}).`,
      );
      if (!report.ok) {
        const detail = report.error?.message ?? errors[0] ?? `exit code ${report.exitCode ?? 1}`;
        void vscode.window.showWarningMessage(`Fx run failed: ${detail}`, 'Show Output').then((choice) => {
          if (choice === 'Show Output') this.log.show('Fx Run');
        });
      }
      return report;
    } catch (error) {
      if (abort.signal.aborted) {
        this.log.info('Fx Run', 'Run cancelled.');
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.log.error('Fx Run', `run:${project.id}`, `Fx run failed for ${project.name}`, error);
      void vscode.window.showWarningMessage(`Fx run failed: ${message}`, 'Show Output').then((choice) => {
        if (choice === 'Show Output') this.log.show('Fx Run');
      });
      return null;
    } finally {
      if (this.tracker.isActive(active.token)) this.tracker.finish(active.token, 'run');
      if (this.activeToken === active.token) {
        this.activeAbort = null;
        this.emitter.fire();
      }
    }
  }

  private projectUsesPrompt(project: ProjectState): boolean {
    for (const [file, entry] of project.files) {
      if (!file.endsWith('.tfx')) continue;
      const text = new TextDecoder().decode(entry.bytes);
      let tokens: ReturnType<typeof tokenizeWithComments>['tokens'];
      try {
        tokens = tokenizeWithComments(text, file).tokens;
      } catch {
        continue;
      }
      for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (!token || token.type !== 'ident' || token.value !== 'run') continue;
        if (tokens[index + 1]?.value !== '.') continue;
        if (tokens[index + 2]?.type !== 'ident' || tokens[index + 2]?.value !== 'prompt') continue;
        if (tokens[index + 3]?.value === '(') return true;
      }
    }
    return false;
  }

  private async confirmElevated(project: ProjectState, kind: 'test' | 'run'): Promise<boolean> {
    const reasons: string[] = [];
    if (project.config.security.network) reasons.push('network access');
    if (project.config.security.filesystem) reasons.push('filesystem access');
    if (project.config.security.extensions === 'unsandboxed' || project.config.unsandboxed.length > 0) {
      reasons.push('unsandboxed project extensions');
    }
    if (reasons.length === 0) return true;
    const trusted = vscode.workspace.isTrusted;
    const detail =
      `Project: ${project.name}\n` +
      `This ${kind} will allow: ${reasons.join(', ')}.\n` +
      `The permission applies to this ${kind} only and is not saved.` +
      (trusted ? '' : '\nThis workspace is not trusted.');
    const choice = await vscode.window.showWarningMessage(
      `Allow ${project.name} to use ${reasons.join(', ')} for this ${kind}?`,
      { modal: true, detail },
      'Allow for this run',
    );
    const allowed = choice === 'Allow for this run';
    this.log.info(
      'Fx',
      `${allowed ? 'Allowed' : 'Denied'} elevated ${kind} access for ${project.name}: ${reasons.join(', ')}.`,
    );
    return allowed;
  }

  /** Stop the active test or headless run and ignore its late results. */
  stopActive(): void {
    const active = this.tracker.active;
    if (!active) return;
    this.tracker.cancel();
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.log.info('Fx Run', `Stopped ${active.kind === 'run' ? 'run' : 'test run'} for ${active.label}.`);
    this.emitter.fire();
  }

  dispose(): void {
    this.disposed = true;
    this.stopActive();
    this.serviceListener.dispose();
    this.controller.dispose();
    this.emitter.dispose();
  }
}
