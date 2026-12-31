/** Plain data types shared by the pure modules and the VS Code layer. */

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface TextEditData {
  range: Range;
  newText: string;
}

export interface DiagnosticData {
  file?: string;
  range: Range;
  severity: 'error' | 'warning' | 'info';
  message: string;
  code?: string;
  ruleId?: string;
  source: 'fx';
  suggestion?: string;
  key?: string;
}

export interface SymbolLocationData {
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export interface ProjectFileData {
  path: string;
  bytes: Uint8Array;
}

export interface CoreDiagnostic {
  severity?: string;
  code?: string;
  ruleId?: string;
  message?: string;
  file?: string | null;
  line?: number;
  column?: number;
  length?: number;
  suggestion?: string;
  key?: string;
  [key: string]: unknown;
}

export interface LintDiagnostic extends CoreDiagnostic {
  ruleId: string;
  line: number;
  column: number;
  length?: number;
  explanation?: string;
  fixable?: boolean;
}

export interface ConfigDiagnosticData {
  severity: 'warning' | 'error';
  code: string;
  ruleId?: string;
  message: string;
  file: string;
  line: number;
  column: number;
  key?: string;
  suggestion?: string;
}

export type TestStatus = 'passed' | 'failed' | 'error' | 'pending' | 'running' | 'skipped';

export interface FailureLocation {
  file?: string;
  line?: number;
  column?: number;
}

export interface TestOutcomeData {
  file: string;
  name: string;
  status: TestStatus;
  durationMs: number;
  error?: {
    name?: string;
    message?: string;
    expected?: unknown;
    received?: unknown;
    file?: string;
    line?: number;
    column?: number;
    fxSource?: { file?: string; line?: number; column?: number } | null;
    source?: { file?: string; line?: number; column?: number } | null;
  };
  prints?: string[];
  prompts?: unknown[];
  ticks?: number;
  seed?: number;
  generatorVersion?: string;
  generated?: unknown[];
  generatedCount?: number;
}

export interface TestReportData {
  ok: boolean;
  exitCode?: number;
  counts?: Record<string, number>;
  files: Array<{ file: string; status?: string; tests: TestOutcomeData[] }>;
  tests?: TestOutcomeData[];
  diagnostics?: Array<{ file?: string | null; message?: string; [key: string]: unknown }>;
  durationMs?: number;
  version?: string;
  seed?: number;
  generatorVersion?: string;
  startTime?: string;
}

export interface RunEventData {
  event?: string;
  type?: string;
  text?: string;
  [key: string]: unknown;
}

export interface RunReportData {
  ok: boolean;
  exitCode?: number;
  prints?: string[];
  output?: string[];
  errors?: string[];
  warnings?: string[];
  error?: { name?: string; message?: string; file?: string; line?: number; column?: number; fxSource?: unknown };
  files?: Array<{ file: string; entry?: string; status?: string; error?: unknown }>;
  durationMs?: number;
  [key: string]: unknown;
}

export const utf8Encoder = new TextEncoder();
export const utf8Decoder = new TextDecoder();

export function encodeText(text: string): Uint8Array {
  return utf8Encoder.encode(text);
}

export function decodeText(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}
