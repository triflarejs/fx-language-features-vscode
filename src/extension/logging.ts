/** Output channels and version headers for all Fx actions. */
import * as vscode from 'vscode';
import type { Reporter } from '@triflarejs/libconsole';
import { createOutputReporter } from '../shared/log-reporter.ts';
import { BUNDLED_CORE_VERSION, VERIFIED_FX_TEXT } from '../shared/semver.ts';
import { formatDuration } from '../shared/slug.ts';

export type LogChannelName = 'Fx' | 'Fx Build' | 'Fx Test' | 'Fx Run';

function errorDetail(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === 'string') return error;
  if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') return String(error);
  if (error === undefined || error === null) return '';
  try {
    return JSON.stringify(error) ?? '';
  } catch {
    return 'Unknown error';
  }
}

export class FxLog implements vscode.Disposable {
  private readonly channels: Record<LogChannelName, vscode.OutputChannel>;
  private readonly reporters: Record<LogChannelName, Reporter>;
  private readonly headed = new Set<LogChannelName>();
  private readonly seenErrors = new Set<string>();

  constructor() {
    this.channels = {
      Fx: vscode.window.createOutputChannel('Fx'),
      'Fx Build': vscode.window.createOutputChannel('Fx Build'),
      'Fx Test': vscode.window.createOutputChannel('Fx Test'),
      'Fx Run': vscode.window.createOutputChannel('Fx Run'),
    };
    this.reporters = {
      Fx: createOutputReporter((chunk) => this.channels.Fx.append(chunk)),
      'Fx Build': createOutputReporter((chunk) => this.channels['Fx Build'].append(chunk)),
      'Fx Test': createOutputReporter((chunk) => this.channels['Fx Test'].append(chunk)),
      'Fx Run': createOutputReporter((chunk) => this.channels['Fx Run'].append(chunk)),
    };
  }

  channel(name: LogChannelName): vscode.OutputChannel {
    return this.channels[name];
  }

  private ensureHeader(name: LogChannelName): Reporter {
    const reporter = this.reporters[name];
    if (!this.headed.has(name)) {
      this.headed.add(name);
      reporter.log.info(`Fx Core ${BUNDLED_CORE_VERSION} (verified for ${VERIFIED_FX_TEXT})`);
    }
    return reporter;
  }

  info(name: LogChannelName, message: string): void {
    this.ensureHeader(name).log.info(message);
  }

  warn(name: LogChannelName, message: string): void {
    this.ensureHeader(name).log.warn(message);
  }

  line(name: LogChannelName, message: string): void {
    this.ensureHeader(name);
    this.channels[name].appendLine(message);
  }

  raw(name: LogChannelName, text: string): void {
    this.ensureHeader(name);
    this.channels[name].append(text);
  }

  duration(name: LogChannelName, label: string, ms: number): void {
    this.info(name, `${label} (${formatDuration(ms)})`);
  }

  /** Log an error once per key, keeping provider failures quiet after the first report. */
  error(name: LogChannelName, key: string, message: string, error?: unknown): void {
    const detail = errorDetail(error);
    const line = detail && !message.includes(detail) ? `${message}: ${detail}` : message;
    if (key !== '') {
      if (this.seenErrors.has(key)) return;
      this.seenErrors.add(key);
    }
    this.ensureHeader(name).log.error(line);
  }

  show(name: LogChannelName): void {
    this.channels[name].show(true);
  }

  dispose(): void {
    for (const channel of Object.values(this.channels)) channel.dispose();
  }
}
