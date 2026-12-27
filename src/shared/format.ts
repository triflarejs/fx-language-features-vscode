/** Formatting helpers shared by the VS Code provider and project commands. */
import { formatSource } from '@triflarejs/fx-core';

export function detectEol(text: string): string {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf ? '\r\n' : '\n';
}

export function normalizeEol(text: string, eol: string): string {
  const normalized = text.replace(/\r\n?/g, '\n');
  return eol === '\n' ? normalized : normalized.replace(/\n/g, eol);
}

/** Format Fx source and keep the document's line ending style. */
export function formatDocumentText(text: string): string {
  const eol = detectEol(text);
  const formatted = formatSource(text);
  return normalizeEol(formatted, eol);
}
