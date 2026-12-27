/** FxEngine: one pure adapter over Fx Core calls. No VS Code imports. */
import {
  analyzeProject,
  buildProject,
  checkProject,
  createProjectSession,
  decompileProjectFiles,
  fixSource,
  formatSource,
  lintSource,
  parseConfigText,
  run as runFx,
  test as testFx,
  validateConfigText,
  type ConfigDiagnostic,
  type ExecutionOptions,
  type FileSet,
  type ProjectAnalysis,
  type ProjectOperationOptions,
  type ProjectSession,
} from '@triflarejs/fx-core';
import type { LintDiagnostic, RunReportData, TestReportData } from '../shared/types.ts';

export interface DecompileOptions {
  assetPrefix?: string;
  fetch?: typeof fetch;
  fetchImpl?: typeof fetch;
  security?: { network?: boolean; filesystem?: boolean; extensions?: 'sandboxed' | 'unsandboxed' };
}

export class FxEngine {
  createSession(files: FileSet, options: ProjectOperationOptions = {}): ProjectSession {
    return createProjectSession(files, options);
  }

  analyze(files: FileSet, options: ProjectOperationOptions = {}): ProjectAnalysis {
    return analyzeProject(files, options);
  }

  async check(files: FileSet, options: ProjectOperationOptions = {}) {
    return checkProject(files, options);
  }

  async build(files: FileSet, options: ProjectOperationOptions = {}) {
    return buildProject(files, options);
  }

  format(text: string): string {
    return formatSource(text);
  }

  lint(text: string, options: Parameters<typeof lintSource>[1] = {}): LintDiagnostic[] {
    return lintSource(text, options) as LintDiagnostic[];
  }

  fix(text: string, options: Parameters<typeof fixSource>[1] = {}): string {
    return fixSource(text, options);
  }

  parseConfig(text: string) {
    return parseConfigText(text);
  }

  validateConfig(text: string, file?: string): ConfigDiagnostic[] {
    return validateConfigText(text, file ? { file } : {});
  }

  async decompile(bytes: Uint8Array, options: DecompileOptions = {}): Promise<string> {
    return decompileProjectFiles(bytes, options);
  }

  async test(files: FileSet, options: ExecutionOptions = {}): Promise<TestReportData> {
    return (await testFx(files, options)) as TestReportData;
  }

  async run(files: FileSet, options: ExecutionOptions = {}): Promise<RunReportData> {
    return (await runFx(files, options)) as RunReportData;
  }
}

export const fxEngine = new FxEngine();
