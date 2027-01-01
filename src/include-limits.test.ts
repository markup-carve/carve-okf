import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse, type IncludeResolver } from '@markup-carve/carve';
import { exportBundle } from './bundle.js';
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
    run: (output = 'out') => exportBundle(path('in'), path(output)),
  };
}

const FULL = '{{ filler.inc }}\n\n'.repeat(1000);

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
});

it('keeps the image of a file included deeper than the limit', () => {
  const chain = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`in/${i + 1}.inc`, `{{ ${i + 2}.inc }}\n`]));
  const { run, write } = project({ 'in/a.crv': '{{ 17.inc }}\n', 'in/17.inc': '![p](p.png)\n', 'in/p.png': 'pic', ...chain });
  run();
  write('in/a.crv', '{{ 1.inc }}\n');
  expect(run().removed).toEqual([]);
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
