/** Test discovery, IDs, result mapping, and failure locations. */
import type { ProjectAnalysis } from '@triflarejs/fx-core';
import { matchesGlob } from './glob.ts';
import { diagnosticRange } from './locations.ts';
import { findBlocks } from './symbols.ts';
import type { Range, TestOutcomeData, TestReportData, TestStatus } from './types.ts';

export interface DiscoveredTest {
  id: string;
  file: string;
  name: string;
  line: number;
  column: number;
  range: Range;
}

export interface TestFileGroup {
  file: string;
  tests: DiscoveredTest[];
}

export function testItemId(projectRoot: string, file: string, line: number, column: number, name: string): string {
  return `fx:${projectRoot}:${file}:${line}:${column}:${name}`;
}

export function discoverTestsFromAnalysis(
  analysis: ProjectAnalysis,
  projectRoot: string,
  testPattern: string,
): TestFileGroup[] {
  const groups = new Map<string, DiscoveredTest[]>();
  for (const symbol of analysis.symbols) {
    if (symbol.kind !== 'test') continue;
    if (!matchesGlob(symbol.file, testPattern)) continue;
    const line = symbol.line ?? 1;
    const column = symbol.column ?? 1;
    const range = diagnosticRange({ line, column, endLine: symbol.endLine ?? line, endColumn: symbol.endColumn });
    const test: DiscoveredTest = {
      id: testItemId(projectRoot, symbol.file, line, column, symbol.name),
      file: symbol.file,
      name: symbol.name,
      line,
      column,
      range,
    };
    const list = groups.get(symbol.file) ?? [];
    if (!list.some((item) => item.id === test.id)) list.push(test);
    groups.set(symbol.file, list);
  }
  return [...groups.entries()]
    .map(([file, tests]) => ({
      file,
      tests: tests.sort((left, right) =>
        left.line === right.line ? left.column - right.column : left.line - right.line,
      ),
    }))
    .sort((left, right) => left.file.localeCompare(right.file));
}

export interface RunEntryInfo {
  file: string;
  name: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export function runEntryForFile(
  analysis: ProjectAnalysis,
  file: string,
  runPattern: string,
  fileText?: string,
): RunEntryInfo | null {
  if (!matchesGlob(file, runPattern)) return null;
  const symbol = analysis.symbols.find(
    (item) => item.kind === 'function' && item.name === 'main' && item.file === file,
  );
  if (symbol && typeof symbol.line === 'number' && typeof symbol.column === 'number') {
    return {
      file,
      name: symbol.name,
      line: symbol.line,
      column: symbol.column,
      endLine: symbol.endLine ?? symbol.line,
      endColumn: symbol.endColumn ?? symbol.column + symbol.name.length,
    };
  }
  if (!fileText) return null;
  const block = findBlocks(fileText, file).find((item) => item.kind === 'function' && item.name === 'main');
  if (!block) return null;
  return {
    file,
    name: 'main',
    line: block.nameLine,
    column: block.nameColumn,
    endLine: block.nameLine,
    endColumn: block.nameColumn + 4,
  };
}

export function mapTestStatus(status: unknown): TestStatus {
  if (
    status === 'passed' ||
    status === 'failed' ||
    status === 'error' ||
    status === 'pending' ||
    status === 'running' ||
    status === 'skipped'
  ) {
    return status;
  }
  return 'error';
}

export interface FailureLocationData {
  file?: string;
  range?: Range;
}

/** Pick a 0-based range from the runtime's source mapping or error location. */
export function failureLocation(outcome: TestOutcomeData): FailureLocationData {
  const error = outcome.error;
  if (!error) return {};
  const fxSource = error.fxSource;
  if (fxSource && typeof fxSource.line === 'number' && fxSource.line > 0) {
    return {
      ...(fxSource.file ? { file: fxSource.file } : {}),
      range: diagnosticRange({
        line: fxSource.line,
        column: typeof fxSource.column === 'number' ? fxSource.column : 1,
      }),
    };
  }
  if (typeof error.line === 'number' && error.line > 0) {
    return {
      ...(error.file ? { file: error.file } : { file: outcome.file }),
      range: diagnosticRange({
        line: error.line,
        column: typeof error.column === 'number' ? error.column : 1,
      }),
    };
  }
  return {};
}

export function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface FailureMessageData {
  message: string;
  expected?: string;
  received?: string;
  generated?: string;
  seed?: number;
  location: string | null;
}

export function formatTestFailure(outcome: TestOutcomeData): FailureMessageData {
  const error = outcome.error;
  const lines: string[] = [];
  const base = error?.message ?? `${outcome.name} ${outcome.status}`;
  lines.push(base);
  const result: FailureMessageData = { message: lines.join('\n'), location: null };
  if (error && (error.expected !== undefined || error.received !== undefined)) {
    result.expected = formatValue(error.expected);
    result.received = formatValue(error.received);
    lines.push(`Expected: ${result.expected}`);
    lines.push(`Received: ${result.received}`);
  }
  const generated = Array.isArray(outcome.generated) ? outcome.generated : [];
  const generatedCount = typeof outcome.generatedCount === 'number' ? outcome.generatedCount : generated.length;
  if (generated.length > 0 || generatedCount > 0) {
    result.generated = generated.map(formatValue).join(', ');
    const countLabel = generatedCount > generated.length ? ` (last ${generated.length} of ${generatedCount})` : '';
    lines.push(`Generated values${countLabel}: ${result.generated}`);
  }
  if (typeof outcome.seed === 'number' && Number.isFinite(outcome.seed)) {
    result.seed = outcome.seed;
    const version = outcome.generatorVersion ? ` (${outcome.generatorVersion})` : '';
    lines.push(`Replay this test with seed ${outcome.seed}${version}.`);
  }
  const location = failureLocation(outcome);
  if (location.range) {
    const line = location.range.start.line + 1;
    const column = location.range.start.character + 1;
    const file = location.file ?? outcome.file;
    result.location = `${file}:${line}:${column}`;
    lines.push(`at ${result.location}`);
  }
  result.message = lines.join('\n');
  return result;
}

export function crlfLines(lines: readonly string[]): string {
  return lines.map((line) => `${line.replace(/\r?\n/g, ' ')}\r\n`).join('');
}

export interface MappedTestOutcome {
  file: string;
  name: string;
  status: TestStatus;
  durationMs: number;
  message: string;
  output: string;
  location: FailureLocationData;
  seed?: number;
  generatorVersion?: string;
  generated?: unknown[];
  generatedCount?: number;
}

export function mapTestOutcome(outcome: TestOutcomeData): MappedTestOutcome {
  const status = mapTestStatus(outcome.status);
  const failure = status === 'failed' || status === 'error' ? formatTestFailure(outcome) : null;
  const outputLines = outcome.prints ?? [];
  const mapped: MappedTestOutcome = {
    file: outcome.file,
    name: outcome.name,
    status,
    durationMs: typeof outcome.durationMs === 'number' ? outcome.durationMs : 0,
    message: failure?.message ?? '',
    output: crlfLines(outputLines),
    location: failureLocation(outcome),
  };
  if (typeof outcome.seed === 'number') mapped.seed = outcome.seed;
  if (typeof outcome.generatorVersion === 'string') mapped.generatorVersion = outcome.generatorVersion;
  if (Array.isArray(outcome.generated)) mapped.generated = outcome.generated;
  if (typeof outcome.generatedCount === 'number') mapped.generatedCount = outcome.generatedCount;
  return mapped;
}

export function reportTests(report: TestReportData | null | undefined): TestOutcomeData[] {
  if (!report) return [];
  const fromFiles: TestOutcomeData[] = [];
  for (const file of report.files ?? []) {
    for (const test of file.tests ?? []) {
      fromFiles.push({ ...test, file: file.file });
    }
  }
  if (fromFiles.length > 0) return fromFiles;
  return (report.tests ?? []).filter((test) => typeof test.file === 'string' && test.file !== '');
}
