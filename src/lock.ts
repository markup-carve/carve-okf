import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';

const WAIT_MS = 10_000;
const HOUR_MS = 3_600_000;

const isError = (error: unknown, code: string): boolean => (error as NodeJS.ErrnoException).code === code;

function processSpace(): string {
  try {
    return readlinkSync('/proc/self/ns/pid');
  } catch {
    return '';
  }
}

/** Where a process id has a meaning: containers can share the host name, but each has its own Linux process namespace. */
export const PROCESS_SPACE = `${hostname()} ${processSpace()}`;

/** Creates `path` with `content`; false when it exists. */
function create(path: string, content: string): boolean {
  try {
    writeFileSync(path, content, { flag: 'wx' });
    return true;
  } catch (error) {
    if (!isError(error, 'EEXIST')) throw error;
    return false;
  }
}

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
    if (!lstatSync(lock).isFile()) return undefined;
    const owner = readFileSync(lock, 'utf8');
    const [space, pid] = owner.split('\n');
    // The age is read after the content, so that a new lock never counts as old.
    const isGone = space === PROCESS_SPACE ? /^\d+$/.test(pid ?? '') && !isRunning(Number(pid)) : Date.now() - lstatSync(lock).mtimeMs > HOUR_MS;
    return isGone ? owner : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Deletes the lock of `owner`, whose process is gone. Only the holder of a second file, named after
 * that owner, may do so, and it looks at the lock again, which may have a new owner by now.
 *
 * @returns False when another process holds the second file.
 */
function takeAway(lock: string, owner: string): boolean {
  const claim = `${lock}.${createHash('sha256').update(owner).digest('hex').slice(0, 16)}`;
  if (!create(claim, '')) return false;
  try {
    if (abandoned(lock) === owner) unlinkSync(lock);
  } finally {
    unlinkSync(claim);
  }
  return true;
}

/** Runs `action` while no other process holds the file `lock`; throws when that takes too long. */
export function withLock<T>(lock: string, action: () => T): T {
  const end = Date.now() + WAIT_MS;
  while (!create(lock, `${PROCESS_SPACE}\n${process.pid}\n${randomUUID()}`)) {
    const owner = abandoned(lock);
    if (owner !== undefined && takeAway(lock, owner)) continue;
    if (Date.now() > end) throw new Error(`${lock}: another run holds this lock; delete the file if none is active`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  try {
    return action();
  } finally {
    unlinkSync(lock);
  }
}
