/** LibConsole reporter that writes to a VS Code output channel. */
import { ensureLibConsoleProcess, releaseLibConsoleImportProcess } from './libconsole-env.ts';
import { createReporter, type Reporter } from '@triflarejs/libconsole';

// LibConsole reads process globals while it loads. Restore the host global after import.
releaseLibConsoleImportProcess();

const OUTPUT_COLUMNS = 100_000;

class OutputChannelWriter {
  readonly isTTY = false;
  private readonly append: (chunk: string) => void;

  constructor(append: (chunk: string) => void) {
    this.append = append;
  }

  write(chunk: string, callback?: (error?: Error | null) => void): boolean {
    this.append(chunk);
    callback?.(null);
    return true;
  }
}

/** Create a LibConsole reporter that sends server-style log lines to one sink. */
export function createOutputReporter(append: (chunk: string) => void): Reporter {
  const writer = new OutputChannelWriter(append);
  const release = ensureLibConsoleProcess();
  try {
    return createReporter({
      mode: 'server',
      color: false,
      glyphs: 'ascii',
      columns: OUTPUT_COLUMNS,
      stdout: writer,
      stderr: writer,
    });
  } finally {
    release();
  }
}
