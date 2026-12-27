import { readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';

const WAIT_MS = 10_000;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Left by a process that ended without removing it. The minute covers a holder in another container, whose id means nothing here. */
function isAbandoned(lock: string): boolean {
  try {
    const age = Date.now() - statSync(lock).mtimeMs;
    return age > 3_600_000 || (age > 60_000 && !isRunning(Number(readFileSync(lock, 'utf8'))));
  } catch {
    return false;
  }
}

/** Runs `action` while no other process holds the file `lock`; undefined, without running it, when that takes too long. */
export function withLock<T>(lock: string, action: () => T): T | undefined {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (isAbandoned(lock)) unlinkSync(lock);
    else if (Date.now() > end) return undefined;
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  try {
    return action();
  } finally {
    unlinkSync(lock);
  }
}
