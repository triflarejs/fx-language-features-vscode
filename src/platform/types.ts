/** Host platform differences between desktop Node and VS Code Web. */
import type { ExecutionOptions } from '@triflarejs/fx-core';

export interface CliPreviewOptions {
  cwd: string;
  onLog: (line: string) => void;
}

export interface CliPreviewSession {
  url: string;
  port: number;
  stop: () => Promise<void>;
}

export interface FxPlatform {
  kind: 'node' | 'web';
  /** True when run.prompt can receive input from this host. */
  supportsPrompts: boolean;
  /** Extra options for the core test() and run() calls. */
  executionOptions: () => Partial<ExecutionOptions>;
  /** Desktop-only optional CLI preview bridge. */
  startCliPreview?: (options: CliPreviewOptions) => Promise<CliPreviewSession | null>;
}
