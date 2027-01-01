import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse, type IncludeResolver } from '@markup-carve/carve';
import { exportBundle, type ExportOptions } from './bundle.js';
import { UnexpandedIncludes } from './includes.js';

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
    expect(kept).toEqual([{ file: 'assets/p.png', reason: expect.stringContaining('a.crv has more includes') }]);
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

  it('still removes a document that no include can reach', () => {
    const { run, write, remove } = project({ ...FILES, 'in/b.crv': 'B\n' });
    run();
    remove('in/b.crv');
    write('in/a.crv', `${FULL}{{ part.inc }}\n`);
    expect(run().removed).toEqual(['b.md']);
  });

  it.each([false, true])('names the limit in the report of each further include (strict: %s)', (strict) => {
    const { run } = project({ 'in/filler.inc': 'F\n', 'in/a.crv': `---\ntype: x\n---\n{{ none.inc }}\n\n${FULL}${'> {{ part.inc }}\n\n'.repeat(120)}` });
    const { losses } = run('out', { strict }).concepts[0];
    expect(losses.map((l) => l.message)).toEqual(['Include "none.inc" could not be resolved.', LIMIT('filler.inc'), ...Array(120).fill(LIMIT('part.inc'))]);
  });

  it('names the limit after 100 includes that fail for another reason', () => {
    const { run } = project({ 'in/filler.inc': 'F\n', 'in/two.inc': 'F\n\n{{ filler.inc }}\n', 'in/a.crv': `${'{{ none.inc }}\n\n'.repeat(150)}${'{{ two.inc }}\n\n'.repeat(425)}{{ part.inc }}\n` });
    const messages = run().concepts[0].losses.map((l) => l.message);
    expect(messages.slice(0, 150)).toEqual(Array(150).fill('Include "none.inc" could not be resolved.'));
    expect(messages.slice(150)).toEqual([LIMIT('part.inc')]);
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

describe('the search for files that Carve did not include', () => {
  it('finds what a selection of lines includes below a missing section', () => {
    const { run, write, remove } = project({ 'in/a.crv': 'x\n', 'in/b.crv': 'B\n' });
    run('in/out');
    remove('in/b.crv');
    write('in/part.txt', '{{ "sub\\/more.txt" @lines:2-2 }}\n');
    write('in/sub/more.txt', '```\n> {{ \u201C../out/b.md\u201D }}\n```\n');
    write('in/a.crv', '{{ part.txt#none }}\n');
    expect(run('in/out')).toMatchObject({ removed: [], kept: [] });
  });

  it('has a bound, after which the document counts as incomplete', () => {
    let calls = 0;
    const endless: IncludeResolver = ({ path }) => {
      calls += 1;
      // So that a search without a bound fails instead of running on.
      return calls > 5000 ? { error: 'not-found' } : { id: path, text: `{{ ${Number(path) + 1} }}\n` };
    };
    const search = new UnexpandedIncludes(endless);
    search.resolve(parse('{{ 1#none }}\n'), 'a.crv', false);
    expect(calls).toBe(1000);
    expect(search.incomplete).toBe('a.crv');
  });
});
