import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exportBundle, type ExportOptions } from './bundle.js';

const bases: string[] = [];

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function project(files: Record<string, string>) {
  const base = mkdtempSync(join(tmpdir(), 'carve-okf-limits-'));
  bases.push(base);
  const path = (name: string): string => join(base, name);
  const write = (name: string, content: string): void => {
    mkdirSync(dirname(path(name)), { recursive: true });
    writeFileSync(path(name), content);
  };
  for (const [name, content] of Object.entries(files)) write(name, content);
  return {
    path,
    write,
    remove: (name: string) => rmSync(path(name)),
    exists: (name: string) => existsSync(path(name)),
    read: (name: string) => readFileSync(path(name), 'utf8'),
    run: (output = 'out', opts: ExportOptions = {}) => exportBundle(path('in'), path(output), opts),
  };
}

const FULL = '{{ filler.inc }}\n\n'.repeat(1000);
const LIMIT = (path: string): string => `Include "${path}" was not expanded: the document reaches the cap of 1000 includes.`;

describe('a document with more than 1,000 includes', () => {
  const FILES = { 'in/filler.inc': 'F\n', 'in/part.inc': '![p](assets/p.png)\n', 'in/assets/p.png': 'pic', 'in/a.crv': '{{ part.inc }}\n' };

  it('keeps the image of a file included past the limit, and says so', () => {
    const { run, write, exists } = project(FILES);
    run();
    write('in/a.crv', `${FULL}{{ part.inc }}\n`);
    const { removed, kept } = run();
    expect(removed).toEqual([]);
    expect(kept).toEqual([{ file: 'assets/p.png', reason: expect.stringContaining('a.crv has an include') }]);
    expect(exists('out/assets/p.png') && exists('in/assets/p.png')).toBe(true);
    write('in/a.crv', 'x\n');
    expect(run()).toMatchObject({ removed: ['assets/p.png'], kept: [] });
    expect(exists('in/assets/p.png')).toBe(true);
  });

  it('keeps what only a selection of lines includes', () => {
    const { run, write, remove, exists } = project({ 'in/filler.inc': 'F\n', 'in/a.crv': 'x\n', 'in/b.crv': 'B\n' });
    run('in/out');
    remove('in/b.crv');
    write('in/part.txt', '```\n{{ out/b.md }}\n```\n');
    write('in/a.crv', `${FULL}{{ part.txt @lines:2-2 }}\n`);
    expect(run('in/out').removed).toEqual([]);
    expect(exists('in/out/b.md')).toBe(true);
  });

  it('keeps every document, and removes it once all includes are known', () => {
    const { run, write, remove } = project({ ...FILES, 'in/b.crv': 'B\n' });
    run();
    remove('in/b.crv');
    write('in/a.crv', `${FULL}{{ part.inc }}\n`);
    expect(run()).toMatchObject({ removed: [], kept: [{ file: 'b.md' }, { file: 'assets/p.png' }] });
    write('in/a.crv', '{{ part.inc }}\n');
    expect(run()).toMatchObject({ removed: ['b.md'], kept: [] });
  });

  it.each([false, true])('names the limit as Carve reports it, for 100 includes at most (strict: %s)', (strict) => {
    const { run } = project({ 'in/filler.inc': 'F\n', 'in/a.crv': `---\ntype: x\n---\n{{ none.inc }}\n\n${FULL}${'> {{ part.inc }}\n\n'.repeat(120)}` });
    const { losses } = run('out', { strict }).concepts[0];
    const messages = ['Include "none.inc" could not be resolved.', LIMIT('filler.inc'), ...Array(98).fill(LIMIT('part.inc')), ...Array(22).fill('Include "part.inc" could not be resolved.')];
    expect(losses.map((l) => l.message)).toEqual(messages);
  });

  it('keeps the image also when 100 other failures hide the limit', () => {
    const { run, write } = project({ ...FILES, 'in/two.inc': 'F\n\n{{ filler.inc }}\n' });
    run();
    write('in/a.crv', `${'{{ none.inc }}\n\n'.repeat(150)}${'{{ two.inc }}\n\n'.repeat(425)}{{ part.inc }}\n`);
    expect(run()).toMatchObject({ removed: [], kept: [{ file: 'assets/p.png' }] });
  });

  it('does not blame the limit for an include with two selections', () => {
    const { run } = project({ 'in/x.inc': 'X\n', 'in/a.crv': `${'{{ none.inc }}\n\n'.repeat(1000)}{{ x.inc#section @code }}\n` });
    expect(run().concepts[0].losses.filter((l) => l.message.includes('reaches the cap'))).toEqual([]);
  });
});

it('keeps the image of a file included deeper than the limit, and names it', () => {
  const chain = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`in/${i + 1}.inc`, `{{ ${i + 2}.inc }}\n`]));
  const { run, write } = project({ 'in/a.crv': '{{ 17.inc }}\n', 'in/17.inc': '![p](p.png)\n', 'in/p.png': 'pic', ...chain });
  run();
  write('in/a.crv', '{{ 1.inc }}\n');
  const report = run();
  expect(report.removed).toEqual([]);
  expect(report.concepts[0].losses[0].message).toMatch(/^Include "17\.inc" was not expanded: .*16/);
});

describe('a document with an include that fails for another reason', () => {
  it('does not keep files because of a missing file, however often it is named', () => {
    const { run, write, remove } = project({ 'in/a.crv': 'x\n', 'in/b.crv': 'B\n' });
    run('in/out');
    remove('in/b.crv');
    write('in/a.crv', '{{ none.inc }}\n\n'.repeat(101));
    expect(run('in/out')).toMatchObject({ removed: ['b.md'], kept: [] });
  });

  it.each(['example text: {{ out/b.md }}\n', '```\n{{ out/b.md }}\n```\n', '{{ "more.txt" @lines:1-1 }}\n'])('keeps what the file may include until the include is gone: %j', (text) => {
    const { run, write, remove, exists } = project({ 'in/a.crv': 'x\n', 'in/b.crv': 'B\n', 'in/part.txt': text, 'in/more.txt': '{{ out/b.md }}\n' });
    run('in/out');
    remove('in/b.crv');
    write('in/a.crv', '{{ part.txt#none }}\n');
    expect(run('in/out')).toMatchObject({ removed: [], kept: [{ file: 'b.md' }] });
    expect(exists('in/out/b.md')).toBe(true);
    write('in/a.crv', 'x\n');
    expect(run('in/out')).toMatchObject({ removed: ['b.md'], kept: [] });
  });

  it('removes files when the failing include leads to no other include', () => {
    const { run, write, remove } = project({ 'in/a.crv': 'x\n', 'in/b.crv': 'B\n', 'in/part.txt': 'text\n' });
    run('in/out');
    remove('in/b.crv');
    write('in/a.crv', '{{ part.txt#none }}\n');
    expect(run('in/out')).toMatchObject({ removed: ['b.md'], kept: [] });
  });

  it.each([['x.crv', 'y.crv'], ['y.crv', 'x.crv']])('keeps files until each such document was exported again or is gone: %s', (fixed, linked) => {
    const { run, path, write, remove, exists } = project({ 'in/a.crv': 'A\n', 'in/b.crv': 'B\n', 'in/x.crv': 'X\n', 'in/y.crv': 'Y\n', 'in/part.txt': '{{ out/b.md }}\n' });
    run('in/out');
    remove('in/b.crv');
    write('in/x.crv', '{{ part.txt#none }}\n');
    write('in/y.crv', '{{ part.txt#none }}\n');
    expect(run('in/out').removed).toEqual([]);
    // The export does not read a link.
    renameSync(path(`in/${linked}`), path('real.crv'));
    symlinkSync(path('real.crv'), path(`in/${linked}`));
    write(`in/${fixed}`, 'fixed\n');
    for (let i = 0; i < 2; i += 1) expect(run('in/out')).toMatchObject({ removed: [], kept: [{ file: 'b.md', reason: expect.stringContaining(`/${linked} has`) }] });
    expect(exists('in/out/b.md')).toBe(true);
    remove(`in/${linked}`);
    expect(run('in/out').removed).toEqual(['b.md', linked.replace('.crv', '.md')]);
  });

  it('keeps files when 100 other failures may hide the limit of an include of code', () => {
    const { run, write, remove } = project({ 'in/a.crv': 'x\n', 'in/b.crv': 'B\n', 'in/x.txt': 'code\n' });
    run();
    remove('in/b.crv');
    write('in/a.crv', `${'{{ none.inc }}\n\n'.repeat(1000)}{{ x.txt @code }}\n`);
    expect(run()).toMatchObject({ removed: [], kept: [{ file: 'b.md' }] });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['{{ x.txt }}', '{{ x.txt @code }}'])('keeps files when an included file cannot be read: %s', (include) => {
    const { run, path, write, remove } = project({ 'in/a.crv': 'x\n', 'in/b.crv': 'B\n', 'in/x.txt': 'text\n' });
    run();
    remove('in/b.crv');
    write('in/a.crv', `${include}\n`);
    chmodSync(path('in/x.txt'), 0);
    expect(run()).toMatchObject({ removed: [], kept: [{ file: 'b.md' }] });
    chmodSync(path('in/x.txt'), 0o644);
    expect(run()).toMatchObject({ removed: ['b.md'], kept: [] });
  });
});
