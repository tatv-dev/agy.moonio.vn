import { spawn } from 'node:child_process';

const procs = [
  spawn('npm', ['--workspace', 'server', 'run', 'dev'], {
    stdio: 'inherit',
    shell: true,
  }),
  spawn('npm', ['--workspace', 'client', 'run', 'dev'], {
    stdio: 'inherit',
    shell: true,
  }),
];

function shutdown(signal) {
  for (const p of procs) {
    if (!p.killed) p.kill(signal);
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
