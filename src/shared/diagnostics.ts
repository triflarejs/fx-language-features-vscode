/** Map core diagnostics to plain data with VS Code-ready ranges. */
import { diagnosticRange } from './locations.ts';
import { normalizePath } from './paths.ts';
import type { ConfigDiagnosticData, CoreDiagnostic, DiagnosticData } from './types.ts';

const CONFIG_CODES: ReadonlySet<string> = new Set(['FX000', 'FX710', 'FX711', 'FX712']);

export function normalizeDiagnosticFile(file: string | null | undefined): string | undefined {
  if (typeof file !== 'string') return undefined;
  const trimmed = file.trim();
  if (trimmed === '' || trimmed === '<input>') return undefined;
  return normalizePath(trimmed).replace(/^\/+/, '');
}

export interface MapDiagnosticOptions {
  configFile?: string;
  documentText?: string;
}

/**
 * Convert a project diagnostic to plain data.
 * Returns null when there is no usable line, so the caller can show it in Output.
 */
export function mapCoreDiagnostic(
  diagnostic: CoreDiagnostic,
  options: MapDiagnosticOptions = {},
): DiagnosticData | null {
  if (typeof diagnostic.line !== 'number' || !Number.isFinite(diagnostic.line)) return null;
  const rawFile = normalizeDiagnosticFile(diagnostic.file);
  let file = rawFile;
  if (file === undefined) {
    const code = typeof diagnostic.code === 'string' ? diagnostic.code : '';
    const configLike =
      diagnostic.key !== undefined ||
      diagnostic.suggestion !== undefined ||
      CONFIG_CODES.has(code) ||
      diagnostic.ruleId === 'FX710' ||
      diagnostic.ruleId === 'FX711' ||
      diagnostic.ruleId === 'FX712';
    if (configLike && options.configFile !== undefined) file = options.configFile;
    else return null;
  }
  const range = diagnosticRange(
    {
      line: diagnostic.line,
      column: typeof diagnostic.column === 'number' ? diagnostic.column : 1,
      length: typeof diagnostic.length === 'number' ? diagnostic.length : undefined,
      endLine: typeof diagnostic.endLine === 'number' ? diagnostic.endLine : undefined,
      endColumn: typeof diagnostic.endColumn === 'number' ? diagnostic.endColumn : undefined,
    },
    options.documentText,
  );
  const code = typeof diagnostic.code === 'string' ? diagnostic.code : undefined;
  const ruleId =
    typeof diagnostic.ruleId === 'string' ? diagnostic.ruleId : code && /^FX\d+$/u.test(code) ? code : undefined;
  const severity = diagnostic.severity === 'warning' ? 'warning' : 'error';
  const result: DiagnosticData = {
    file,
    range,
    severity,
    message: String(diagnostic.message ?? 'Fx problem'),
    source: 'fx',
  };
  if (code !== undefined) result.code = code;
  if (ruleId !== undefined) result.ruleId = ruleId;
  if (typeof diagnostic.suggestion === 'string') result.suggestion = diagnostic.suggestion;
  if (typeof diagnostic.key === 'string') result.key = diagnostic.key;
  return result;
}

export function mapConfigDiagnostic(diagnostic: ConfigDiagnosticData, file: string): DiagnosticData {
  const range = diagnosticRange({
    line: diagnostic.line,
    column: diagnostic.column,
    length: typeof diagnostic.key === 'string' && diagnostic.key.length > 0 ? diagnostic.key.length : undefined,
  });
  const result: DiagnosticData = {
    file: normalizeDiagnosticFile(diagnostic.file) ?? normalizeDiagnosticFile(file) ?? 'fx.yaml',
    range,
    severity: diagnostic.severity === 'warning' ? 'warning' : 'error',
    message: diagnostic.message,
    code: diagnostic.code,
    ruleId: diagnostic.ruleId ?? diagnostic.code,
    source: 'fx',
  };
  if (diagnostic.suggestion !== undefined) result.suggestion = diagnostic.suggestion;
  if (diagnostic.key !== undefined) result.key = diagnostic.key;
  return result;
}

export function ruleDocumentationUrl(ruleId: string): string {
  return `https://triflarejs.github.io/fx/reference/lint-rules/#${ruleId.toLowerCase()}`;
}

export function blockDocumentationUrl(name: string): string {
  const category = name.split('.')[0] ?? '';
  return `https://triflarejs.github.io/fx/blocks/${category.toLowerCase()}`;
}

export function configDocumentationUrl(): string {
  return 'https://triflarejs.github.io/fx/configuration/fx-yaml';
}
