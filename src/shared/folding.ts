/** Folding ranges from Fx tokens and comments. */
import { tokenizeWithComments } from '@triflarejs/fx-core/language';

export interface FoldingRangeData {
  start: number;
  end: number;
  kind?: 'comment' | 'region';
}

export function foldingRangesFrom(text: string, file = '<input>'): FoldingRangeData[] {
  let tokens: Array<{ value: string; line: number }>;
  let comments: Array<{ text: string; line: number }>;
  try {
    const result = tokenizeWithComments(text, file);
    tokens = result.tokens;
    comments = result.comments;
  } catch {
    return [];
  }
  const ranges: FoldingRangeData[] = [];
  const stack: number[] = [];
  for (const token of tokens) {
    if (token.value === '{') stack.push(token.line);
    else if (token.value === '}') {
      const open = stack.pop();
      if (open !== undefined) {
        const start = open - 1;
        const end = token.line - 1;
        if (end > start) ranges.push({ start, end, kind: 'region' });
      }
    }
  }
  const lineComments: Array<{ start: number; end: number }> = [];
  let currentLineComment: { start: number; end: number } | null = null;
  for (const comment of comments) {
    const lines = comment.text.split(/\r?\n/);
    if (/^\s*\/\//.test(comment.text)) {
      const start = comment.line;
      const end = comment.line + lines.length - 1;
      if (currentLineComment && start === currentLineComment.end + 1) {
        currentLineComment.end = end;
      } else {
        if (currentLineComment && currentLineComment.end > currentLineComment.start) {
          lineComments.push(currentLineComment);
        }
        currentLineComment = { start, end };
      }
      continue;
    }
    if (currentLineComment && currentLineComment.end > currentLineComment.start) lineComments.push(currentLineComment);
    currentLineComment = null;
    if (lines.length > 1) {
      ranges.push({ start: comment.line - 1, end: comment.line + lines.length - 2, kind: 'comment' });
    }
  }
  if (currentLineComment && currentLineComment.end > currentLineComment.start) lineComments.push(currentLineComment);
  for (const group of lineComments) {
    ranges.push({ start: group.start - 1, end: group.end - 1, kind: 'comment' });
  }
  ranges.sort((left, right) => {
    if (left.start !== right.start) return left.start - right.start;
    return right.end - left.end;
  });
  return ranges;
}
