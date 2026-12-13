#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const child = spawn(spec.command, spec.args, {
  cwd: spec.cwd,
  env: { ...process.env, ...spec.env },
  stdio: ['pipe', 'pipe', 'ignore'],
  shell: false,
  detached: process.platform !== 'win32',
});
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
let stopping = false;
function stop() {
  if (stopping || !child.pid) return;
  stopping = true;
  if (process.platform === 'win32') {
    spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, 2000);
    timer.unref();
  }
}
process.stdin.on('end', stop);
process.on('SIGTERM', stop);
process.on('SIGHUP', stop);
child.on('error', () => {
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code || 0;
});
