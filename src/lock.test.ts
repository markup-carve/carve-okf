import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withLock } from './lock.js';

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

let dir: string;
let lock: string;
let gone: number | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), 'carve-okf-lock-'));
  lock = join(dir, 'lock');
  gone = spawnSync(process.execPath, ['-e', '']).pid;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.readFileSync).mockReset();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The first line of a lock written by this process. */
const ownSpace = (): string => withLock(lock, () => fs.readFileSync(lock, 'utf8')).split('\n')[0];

/** Runs `release` in place of the first wait for the lock. */
const onWait = (release: () => void) => vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => (release(), 'timed-out'));

describe('withLock', () => {
  it('leaves the lock alone that another process took over in the meantime', () => {
    const live = `${ownSpace()}\n${process.pid}\nlive`;
    fs.writeFileSync(lock, `${ownSpace()}\n${gone}\ndead`);
    const read = vi.mocked(fs.readFileSync).getMockImplementation()!;
    const seen: boolean[] = [];
    let isTaken = false;
    vi.mocked(fs.readFileSync).mockImplementation(((path: string, encoding: 'utf8') => {
      const content = read(path, encoding);
      if (isTaken) seen.push(fs.existsSync(lock));
      else fs.writeFileSync(lock, live);
      isTaken = true;
      return content;
    }) as typeof fs.readFileSync);
    const wait = onWait(() => fs.rmSync(lock));
    expect(withLock(lock, () => 'done')).toBe('done');
    expect(wait).toHaveBeenCalledTimes(1);
    expect(seen).not.toContain(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.runIf(process.platform === 'linux')('does not judge the process id of another container with the same host name', () => {
    fs.writeFileSync(lock, `${ownSpace().replace(/pid:.*/, 'pid:[1]')}\n${gone}\nother`);
    const wait = onWait(() => fs.rmSync(lock));
    expect(withLock(lock, () => 'done')).toBe('done');
    expect(wait).toHaveBeenCalledTimes(1);
  });
});
