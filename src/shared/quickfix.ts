/** Quick fix data for lint findings and config diagnostics. */
import { fixSource, LINT_META_RULE_IDS, LINT_RULES } from '@triflarejs/fx-core';
import { configSuggestionEdit, disableRuleEdit, minimalTextEdits } from './edits.ts';
import type { ConfigDiagnosticData, CoreDiagnostic, DiagnosticData, TextEditData } from './types.ts';

export interface QuickFixData {
  title: string;
  edits: TextEditData[];
  preferred?: boolean;
}

export function isMetaRule(ruleId: string): boolean {
  return LINT_META_RULE_IDS.includes(ruleId);
}

export function isFixableRule(ruleId: string): boolean {
  const rule = LINT_RULES[ruleId];
  return Boolean(rule?.fixable);
}

/** Build a minimal edit for fixSource, only when the core can fix something. */
export function lintFixQuickFix(
  text: string,
  file: string,
  diagnostic: CoreDiagnostic,
  config?: unknown,
): QuickFixData | null {
  const ruleId =
    typeof diagnostic.ruleId === 'string'
      ? diagnostic.ruleId
      : typeof diagnostic.code === 'string'
        ? diagnostic.code
        : '';
  if (ruleId === '' || isMetaRule(ruleId)) return null;
  if (!isFixableRule(ruleId)) return null;
  let fixed: string;
  try {
    fixed = fixSource({ text, path: file }, config ? { config } : { path: file });
  } catch {
    return null;
  }
  const edits = minimalTextEdits(text, fixed);
  if (edits.length === 0) return null;
  const rule = LINT_RULES[ruleId];
  return {
    title: rule ? `Fix ${ruleId}: ${rule.summary}` : `Fix ${ruleId}`,
    edits,
    preferred: true,
  };
}

/** Add an `fx-lint-disable-next-line` comment above the diagnostic line. */
export function disableRuleQuickFix(text: string, diagnostic: DiagnosticData, eol = '\n'): QuickFixData | null {
  const ruleId = diagnostic.ruleId;
  if (!ruleId || isMetaRule(ruleId)) return null;
  if (!/^FX\d+$/u.test(ruleId)) return null;
  const line = diagnostic.range.start.line + 1;
  const edit = disableRuleEdit(text, line, ruleId, eol);
  if (!edit) return null;
  return {
    title: `Disable ${ruleId} on this line`,
    edits: [edit],
  };
}

/** Fix a config diagnostic that suggests a replacement key. */
export function configQuickFix(text: string, diagnostic: ConfigDiagnosticData): QuickFixData | null {
  if (typeof diagnostic.suggestion !== 'string' || diagnostic.suggestion === '') return null;
  const edit = configSuggestionEdit(text, diagnostic);
  if (!edit) return null;
  const oldKey = diagnostic.key ?? 'key';
  return {
    title: `Change "${oldKey}" to "${diagnostic.suggestion}"`,
    edits: [edit],
    preferred: true,
  };
}
