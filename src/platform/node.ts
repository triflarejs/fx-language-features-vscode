/** Node (desktop and remote extension host) platform: bundled child, VM bytes, CLI preview. */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type * as vscode from 'vscode';
import type { ExecutionOptions } from '@triflarejs/fx-core';
import type { CliPreviewOptions, CliPreviewSession, FxPlatform } from './types.ts';

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const port = address.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not allocate a preview port.')));
      }
    });
  });
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/gu, '');
}

async function startCliPreview(options: CliPreviewOptions): Promise<CliPreviewSession | null> {
  let port: number;
  try {
    port = await findFreePort();
  } catch {
    return null;
  }
  const executable = process.platform === 'win32' ? 'fx.cmd' : 'fx';
  const args = ['dev', '--no-open', '--strict-port', '--port', String(port), '--host', '127.0.0.1'];
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(executable, args, {
      cwd: options.cwd,
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch {
    return null;
  }

  let exited = false;
  let stopPromise: Promise<void> | null = null;
  child.once('exit', () => {
    exited = true;
  });
  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    if (exited || child.exitCode !== null || child.killed) return Promise.resolve();
    stopPromise = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // The process is already gone.
        }
        resolve();
      }, 1500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
    return stopPromise;
  };

  const url = await new Promise<string | null>((resolve) => {
    let settled = false;
    let buffer = '';
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      options.onLog(`fx dev did not print an editor URL within 20s (port ${port}).`);
      void stop();
      finish(null);
    }, 20000);
    const inspect = (chunk: Buffer | string, stream: 'stdout' | 'stderr') => {
      const text = stripAnsi(String(chunk));
      buffer += text;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/u, '');
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (line.trim() !== '') options.onLog(`fx dev ${stream}: ${line}`);
        const match = /https?:\/\/[^\s"'<>]+/u.exec(line);
        if (match) {
          finish(match[0]);
          return;
        }
      }
    };
    child.stdout?.on('data', (chunk: Buffer) => inspect(chunk, 'stdout'));
    child.stderr?.on('data', (chunk: Buffer) => inspect(chunk, 'stderr'));
    child.once('error', (error) => {
      options.onLog(`fx CLI could not start: ${error.message}`);
      finish(null);
    });
    child.once('exit', (code, signal) => {
      if (!settled) {
        options.onLog(`fx dev exited before it printed a URL (${signal ?? code ?? 'unknown'}).`);
        // Keep buffered output for logging, but never treat an early exit as ready.
        const trailing = stripAnsi(buffer).trim();
        if (trailing !== '') options.onLog(`fx dev output: ${trailing}`);
        finish(null);
      }
    });
  });

  if (url === null) {
    await stop();
    return null;
  }
  return { url, port, stop };
}

export function createNodePlatform(context: vscode.ExtensionContext): FxPlatform {
  const extensionPath = context.extensionPath;
  const childEntry = path.join(extensionPath, 'dist', 'node', 'child.js');
  const vmBundlePath = path.join(extensionPath, 'dist', 'node', 'vendor', 'pm-vm-dist', 'dist', 'scratch-vm.js');
  let vmBundle: Uint8Array | null = null;
  const executionOptions = (): Partial<ExecutionOptions> => {
    if (vmBundle === null) {
      vmBundle = new Uint8Array(readFileSync(vmBundlePath));
    }
    return {
      child: {
        entry: childEntry,
        fsRead: [extensionPath],
      },
      vmBundle,
      vmBundlePath,
    };
  };
  return {
    kind: 'node',
    supportsPrompts: true,
    executionOptions,
    startCliPreview,
  };
}
