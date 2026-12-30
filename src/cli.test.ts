import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let base: string;
let src: string;
let out: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'carve-okf-cli-'));
  src = join(base, 'in');
  out = join(base, 'out');
  mkdirSync(src);
  writeFileSync(join(src, 'a.crv'), '{=Hi=}\n');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<{ status: number; stderr: string }> {
  const { argv, exitCode } = process;
  const lines: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => lines.push(String(s)) > 0);
  process.argv = ['node', 'carve-okf', ...args];
  process.exitCode = undefined;
  vi.resetModules();
  try {
    await import('./cli.js');
    return { status: Number(process.exitCode ?? 0), stderr: lines.join('') };
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
  }
}

describe('command-line options', () => {
  it.each([
    [['--quiet', '--default-type', '--strict'], "option '--default-type' needs a value"],
    [['--mode'], "option '--mode' needs a value"],
    [['--report'], "option '--report' needs a value"],
    [['--mode', 'html'], "unknown mode 'html' (use gfm or commonmark)"],
    [['--report', 'xml'], "unknown report format 'xml' (use json)"],
    [['--strcit'], "unknown option '--strcit'"],
  ])('refuses export %j before it writes a file', async (options, message) => {
    expect(await run('export', src, out, ...options)).toEqual({ status: 1, stderr: `carve-okf: ${message}\n` });
    expect(existsSync(out)).toBe(false);
  });

  it.each(['import', 'validate'])('refuses an unknown option of %s', async (command) => {
    const result = await run(command, src, out, '--nope');
    expect(result).toEqual({ status: 1, stderr: "carve-okf: unknown option '--nope'\n" });
  });

  it.each(['export', 'import', 'validate'])('refuses an extra argument of %s', async (command) => {
    const dirs = command === 'validate' ? [src] : [src, out];
    expect(await run(command, ...dirs, 'extra')).toEqual({ status: 1, stderr: "carve-okf: unexpected argument 'extra'\n" });
    expect(existsSync(out)).toBe(false);
  });

  it('takes the documented options', async () => {
    expect((await run('export', src, out, '--quiet', '--default-type', 'note', '--strict')).status).toBe(0);
    expect(readFileSync(join(out, 'a.md'), 'utf8')).toBe('---\ntype: note\n---\n\nHi\n');
    expect((await run('validate', out, '--quiet')).status).toBe(0);
    expect((await run('import', out, join(base, 'back'), '--include-reserved', '--quiet')).status).toBe(0);
  });
});
