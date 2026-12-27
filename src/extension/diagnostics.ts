/** VS Code Problems collections and mapping from shared diagnostic data. */
import * as vscode from 'vscode';
import { mapCoreDiagnostic, ruleDocumentationUrl } from '../shared/diagnostics.ts';
import { normalizePath } from '../shared/paths.ts';
import type { DiagnosticData, Range } from '../shared/types.ts';

function toVscodeRange(range: Range): vscode.Range {
  return new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character);
}

function toVscodeSeverity(severity: DiagnosticData['severity']): vscode.DiagnosticSeverity {
  if (severity === 'warning') return vscode.DiagnosticSeverity.Warning;
  if (severity === 'info') return vscode.DiagnosticSeverity.Information;
  return vscode.DiagnosticSeverity.Error;
}

function uriForFile(rootUri: vscode.Uri, file: string): vscode.Uri {
  const normalized = normalizePath(file).replace(/^\/+/u, '');
  if (normalized === '' || normalized === '.') return rootUri;
  return vscode.Uri.joinPath(rootUri, ...normalized.split('/'));
}

export function toVscodeDiagnostic(data: DiagnosticData): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(toVscodeRange(data.range), data.message, toVscodeSeverity(data.severity));
  diagnostic.source = data.source;
  const code = data.ruleId ?? data.code;
  if (code) {
    if (/^FX\d+$/u.test(code)) {
      diagnostic.code = { value: code, target: vscode.Uri.parse(ruleDocumentationUrl(code)) };
    } else {
      diagnostic.code = code;
    }
  }
  return diagnostic;
}

export function mapConfigDiagnosticsForText(
  text: string,
  file: string,
  diagnostics: Array<{
    severity?: string;
    code?: string;
    ruleId?: string;
    message?: string;
    line?: number;
    column?: number;
    key?: string;
    suggestion?: string;
    file?: string;
  }>,
): DiagnosticData[] {
  const result: DiagnosticData[] = [];
  for (const diagnostic of diagnostics) {
    const mapped = mapCoreDiagnostic(diagnostic, {
      configFile: file,
      documentText: text,
    });
    if (mapped) result.push(mapped);
  }
  return result;
}

export class FxDiagnostics implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('fx');
  private readonly tracked = new Map<string, Set<string>>();
  private readonly syntaxUris = new Set<string>();

  /** Replace all diagnostics that belong to one project. */
  applyProject(
    projectId: string,
    rootUri: vscode.Uri,
    diagnostics: DiagnosticData[],
    fallbackFile?: string | null,
  ): void {
    const grouped = new Map<string, DiagnosticData[]>();
    for (const diagnostic of diagnostics) {
      const file = diagnostic.file ?? fallbackFile ?? undefined;
      if (!file) continue;
      const list = grouped.get(file) ?? [];
      list.push(diagnostic);
      grouped.set(file, list);
    }
    const previous = this.tracked.get(projectId) ?? new Set<string>();
    const next = new Set<string>();
    for (const [file, list] of grouped) {
      const uri = uriForFile(rootUri, file);
      const key = uri.toString();
      next.add(key);
      this.syntaxUris.delete(key);
      this.collection.set(uri, list.map(toVscodeDiagnostic));
    }
    for (const old of previous) {
      if (!next.has(old)) this.collection.delete(vscode.Uri.parse(old));
    }
    this.tracked.set(projectId, next);
  }

  /** Quick single-file syntax diagnostics for standalone buffers. */
  setSyntax(uri: vscode.Uri, diagnostics: DiagnosticData[]): void {
    const key = uri.toString();
    if (diagnostics.length === 0) {
      this.syntaxUris.delete(key);
      this.collection.delete(uri);
      return;
    }
    this.syntaxUris.add(key);
    this.collection.set(uri, diagnostics.map(toVscodeDiagnostic));
  }

  clearSyntax(uri: vscode.Uri): void {
    const key = uri.toString();
    if (!this.syntaxUris.delete(key)) return;
    this.collection.delete(uri);
  }

  clear(): void {
    this.collection.clear();
    this.tracked.clear();
    this.syntaxUris.clear();
  }

  dispose(): void {
    this.collection.dispose();
  }
}
