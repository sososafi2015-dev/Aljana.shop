import { spawn } from 'node:child_process';

const child = spawn(process.execPath, ['--import=tsx/esm', 'server.ts'], {
  stdio: 'inherit',
  env: { ...process.env, PORT: process.env.PORT || '3000' },
  detached: false,
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (child.exitCode === null && !child.killed) {
    child.kill(signal);
  }

  const forceExit = setTimeout(() => {
    if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
    process.exit(1);
  }, 10000);
  forceExit.unref();

  child.once('exit', (code, childSignal) => {
    clearTimeout(forceExit);
    process.exit(childSignal ? 0 : (code ?? 0));
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

child.on('error', (error) => {
  console.error('Failed to start server.ts:', error);
  process.exitCode = 1;
});

child.on('exit', (code, signal) => {
  if (!shuttingDown) {
    process.exit(signal ? 1 : (code ?? 1));
  }
});