/** Temporary Node process globals for LibConsole in hosts without Node. */
interface StreamLike {
  isTTY?: boolean;
  columns?: number;
  write?: (chunk: string) => boolean;
}

interface ProcessLike {
  env?: Record<string, string | undefined>;
  stdout?: StreamLike;
  stderr?: StreamLike;
  platform?: string;
  argv?: string[];
  exit?: (code?: number) => never | void;
}

interface ProcessScope {
  process?: ProcessLike;
}

const FALLBACK_STREAM: StreamLike = {
  isTTY: false,
  columns: 100_000,
  write: () => true,
};

const FALLBACK_ENV: Record<string, string | undefined> = { NO_COLOR: '1', TERM: 'dumb' };

const FALLBACK_PROCESS: ProcessLike = {
  env: FALLBACK_ENV,
  platform: 'browser',
  argv: [],
  stdout: FALLBACK_STREAM,
  stderr: FALLBACK_STREAM,
  exit: () => undefined,
};

/** Install a small process shim when the host has no usable Node process global. */
export function ensureLibConsoleProcess(): () => void {
  const scope = globalThis as unknown as ProcessScope;
  const existing = scope.process;
  if (existing?.env !== undefined && existing.stdout !== undefined && existing.stderr !== undefined) {
    return () => {};
  }
  if (existing === undefined) {
    scope.process = FALLBACK_PROCESS;
    return () => {
      if (scope.process === FALLBACK_PROCESS) delete scope.process;
    };
  }
  const patched: ProcessLike = {
    ...FALLBACK_PROCESS,
    ...existing,
    env: existing.env ?? FALLBACK_ENV,
    stdout: existing.stdout ?? FALLBACK_STREAM,
    stderr: existing.stderr ?? FALLBACK_STREAM,
  };
  scope.process = patched;
  return () => {
    if (scope.process === patched) scope.process = existing;
  };
}

const releaseImportProcess = ensureLibConsoleProcess();

/** Restore the host global after LibConsole has loaded. */
export function releaseLibConsoleImportProcess(): void {
  releaseImportProcess();
}
