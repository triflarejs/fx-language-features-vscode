#!/usr/bin/env node

import { spawn } from 'node:child_process';

const child = spawn('npx', ['semantic-release'], { stdio: 'inherit' });
child.on('error', (error) => {
  console.error(error);
  process.exit(1);
});
child.on('close', (code) => {
  process.exit(code ?? 1);
});
