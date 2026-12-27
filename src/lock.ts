import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';

const WAIT_MS = 10_000;
const HOUR_MS = 3_600_000;

const isError = (error: unknown, code: string): boolean => (error as NodeJS.ErrnoException).code === code;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isError(error, 'ESRCH');
  }
}

/** The content of a lock whose process is gone; undefined for any other. */
function abandoned(lock: string): string | undefined {
  try {
    const stats = lstatSync(lock);
    if (!stats.isFile()) return undefined;
    const owner = readFileSync(lock, 'utf8');
    const [host, pid] = owner.split('\n');
    // A process id says nothing about another machine or container.
    const isGone = host === hostname() ? /^\d+$/.test(pid ?? '') && !isRunning(Number(pid)) : Date.now() - stats.mtimeMs > HOUR_MS;
    return isGone ? owner : undefined;
  } catch {
    return undefined;
  }
}

/** Moves the lock away, which only one of several waiters can do, and puts it back if a new owner has it by now. */
function takeAway(lock: string, owner: string): void {
  const moved = `${lock}.${randomUUID()}`;
  try {
    renameSync(lock, moved);
  } catch (error) {
    if (isError(error, 'ENOENT')) return;
    throw error;
  }
  if (readFileSync(moved, 'utf8') === owner) unlinkSync(moved);
  else renameSync(moved, lock);
}

/** Runs `action` while no other process holds the file `lock`; throws when that takes too long. */
export function withLock<T>(lock: string, action: () => T): T {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    try {
      writeFileSync(lock, `${hostname()}\n${process.pid}\n${randomUUID()}`, { flag: 'wx' });
      break;
    } catch (error) {
      if (!isError(error, 'EEXIST')) throw error;
    }
    const owner = abandoned(lock);
    if (owner !== undefined) takeAway(lock, owner);
    else if (Date.now() > end) throw new Error(`${lock}: another run holds this lock; delete the file if none is active`);
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  try {
    return action();
  } finally {
    unlinkSync(lock);
  }
}
