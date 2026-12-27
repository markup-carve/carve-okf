import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exportBundle } from './bundle.js';
import { importBundle } from './import.js';
import { MANIFEST_FILE } from './manifest.js';

const bases: string[] = [];

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function bundle(files: Record<string, string>) {
  const base = mkdtempSync(join(tmpdir(), 'carve-okf-manifest-'));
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
    remove: (...names: string[]) => names.forEach((name) => rmSync(path(name))),
    exists: (name: string) => existsSync(path(name)),
    run: (input = 'in', output = 'out') => exportBundle(path(input), path(output)).removed,
    manifest: path(`out/${MANIFEST_FILE}`),
  };
}

const FILES = { 'in/a.crv': 'A\n', 'in/sub/b.crv': 'B ![p](p.png)\n', 'in/sub/p.png': 'pic' };

describe('a second export into the same directory', () => {
  it('removes the files of a deleted document', () => {
    const { run, remove, path, exists } = bundle(FILES);
    expect(run()).toEqual([]);
    remove('in/sub/b.crv');
    expect(run()).toEqual(['assets/p.png', 'sub/b.md']);
    expect(exists('out/assets/p.png')).toBe(false);
    expect(importBundle(path('out'), path('back')).concepts.map((c) => c.file)).toEqual(['a.md']);
    expect(run()).toEqual([]);
  });

  it('keeps a file it did not write and one that changed since', () => {
    const { run, remove, write, exists } = bundle(FILES);
    run();
    write('out/own.md', '---\ntype: note\n---\nmine\n');
    write('out/sub/b.md', 'edited\n');
    remove('in/sub/b.crv');
    expect(run()).toEqual(['assets/p.png']);
    expect(exists('out/own.md') && exists('out/sub/b.md')).toBe(true);
  });

  it.each([
    ['missing', () => undefined],
    ['cut off', (text: string) => text.slice(0, -10)],
    ['of another version', (text: string) => text.replace('"version": 1', '"version": 2')],
    ['holding a value that is no hash', (text: string) => text.replace(/"a\.md": "\w+"/, '"a.md": 1')],
    ['holding a cut hash', (text: string) => text.replace(/"a\.md": "\w+"/, '"a.md": "ab12"')],
    ['naming a file outside the bundle', (text: string) => text.replace('"a.md"', '"../a.md"')],
  ])('removes nothing when the manifest is %s', (_, damage) => {
    const { run, remove, manifest, exists } = bundle(FILES);
    run();
    const damaged = damage(readFileSync(manifest, 'utf8'));
    if (damaged === undefined) rmSync(manifest);
    else writeFileSync(manifest, damaged);
    remove('in/sub/b.crv');
    expect(run()).toEqual([]);
    expect(exists('out/sub/b.md')).toBe(true);
  });

  it('never removes a file outside the bundle', () => {
    const { run, remove, manifest, path, write, exists } = bundle(FILES);
    run();
    const text = readFileSync(manifest, 'utf8');
    write('p.png', 'pic');
    remove('in/sub/b.crv');
    for (const name of ['../p.png', 'sub/../../p.png', path('p.png')]) {
      writeFileSync(manifest, text.replace('"assets/p.png"', JSON.stringify(name)));
      expect(run()).toEqual([]);
    }
    expect(exists('p.png')).toBe(true);
  });

  it('does not follow a symbolic link', () => {
    const { run, remove, path, manifest, exists } = bundle(FILES);
    run();
    renameSync(path('out/sub'), path('elsewhere'));
    symlinkSync(path('elsewhere'), path('out/sub'));
    renameSync(path('out/assets/p.png'), path('real.png'));
    symlinkSync(path('real.png'), path('out/assets/p.png'));
    renameSync(manifest, path('list.json'));
    symlinkSync(path('list.json'), manifest);
    const list = readFileSync(path('list.json'), 'utf8');
    remove('in/sub/b.crv');
    expect(run()).toEqual([]);
    expect(readFileSync(path('list.json'), 'utf8')).toBe(list);
    rmSync(manifest);
    writeFileSync(manifest, list);
    expect(run()).toEqual([]);
    expect(exists('elsewhere/b.md') && exists('real.png') && exists('out/assets/p.png')).toBe(true);
  });

  it('works in an output directory that is itself a link', () => {
    const { run, remove, path } = bundle(FILES);
    mkdirSync(path('real'));
    symlinkSync(path('real'), path('out'));
    run();
    remove('in/sub/b.crv');
    expect(run()).toEqual(['assets/p.png', 'sub/b.md']);
  });

  it('removes nothing when the output directory holds the input', () => {
    const { run, remove, exists } = bundle(FILES);
    for (const out of ['in', '.']) {
      run('in', out);
      expect(exists(join(out, MANIFEST_FILE))).toBe(false);
    }
    remove('in/sub/b.crv');
    expect([run('in', 'in'), run('in', '.')]).toEqual([[], []]);
    expect(exists('in/sub/b.md') && exists('sub/b.md')).toBe(true);
  });

  it('keeps an image that the Markdown shows although the export did not copy it', () => {
    const { run, write, path, exists } = bundle({ 'in/a.crv': '![p](assets/p.png)\n', 'in/assets/p.png': 'pic' });
    run();
    expect(exportBundle(path('in'), path('out'), { assets: false }).removed).toEqual([]);
    write('in/a.crv', '![p](/assets/p.png)\n');
    expect(run()).toEqual([]);
    expect(exists('out/assets/p.png')).toBe(true);
    write('in/a.crv', 'x\n');
    expect(run()).toEqual(['assets/p.png']);
  });

  it.each(['p q.png', './p%20q.png', '/assets/%70 q.png', '/assets/p\\ q.png'])('keeps an image that raw HTML shows as %s', (href) => {
    const { run, write, path } = bundle({ 'in/assets/a.crv': '![p](p%20q.png)\n', 'in/assets/p q.png': 'pic' });
    run();
    write('in/assets/a.crv', '```{=html}\n<img src="' + href + '">\n```\n');
    expect(exportBundle(path('in'), path('out'), { assets: false }).removed).toEqual([]);
  });

  it.each(['x&amp;y.png', 'x%20y.png', 'ü y.png'])('keeps the image %s that the export did not copy again', (name) => {
    const { run, path } = bundle({ 'in/a.crv': `![p](assets/${encodeURIComponent(name)})\n`, [`in/assets/${name}`]: 'pic' });
    run();
    expect(exportBundle(path('in'), path('out'), { assets: false }).removed).toEqual([]);
  });

  it.each([['p.png', 'map.png'], ['20th.png', 'foo th.png']])('removes the image %s although a document shows %s', (name, other) => {
    const { run, write, remove } = bundle({ 'in/a.crv': `![p](${name})\n`, [`in/${name}`]: 'pic' });
    run();
    write(`in/${other}`, 'other');
    write('in/a.crv', `![p](${encodeURIComponent(other)})\n`);
    remove(`in/${name}`);
    expect(run()).toEqual([`assets/${name}`]);
  });

  it('keeps an image that a document written through a link shows', () => {
    const { run, write, path } = bundle({ 'in/a.crv': '![p](p.png)\n', 'in/p.png': 'pic' });
    run();
    renameSync(path('out/a.md'), path('a.md'));
    symlinkSync(path('a.md'), path('out/a.md'));
    write('in/a.crv', '![p](/assets/p.png)\n');
    expect(run()).toEqual([]);
  });

  it('keeps every image when a document of the bundle cannot be read', () => {
    const { run, remove, path } = bundle(FILES);
    run();
    remove('in/sub/b.crv');
    writeFileSync(path('out/locked.md'), 'x', { mode: 0o000 });
    const canRead = process.getuid?.() === 0 || process.platform === 'win32';
    expect(run()).toEqual(canRead ? ['assets/p.png', 'sub/b.md'] : ['sub/b.md']);
  });

  it.skipIf(process.platform === 'win32')('keeps an image whose name holds a backslash', () => {
    const { run, write, remove } = bundle({ 'in/a.crv': '![p](p%5C%20q%281%29.png)\n', 'in/p\\ q(1).png': 'pic' });
    run();
    write('out/a.md', '![p](</assets/p\\ q\\(1\\).png>)\n');
    remove('in/a.crv');
    write('in/b.crv', 'x\n');
    expect(run()).toEqual([]);
  });

  it('keeps the image of an edited document whose source is gone', () => {
    const { run, remove, write } = bundle(FILES);
    run();
    write('out/sub/b.md', 'edited ![p](/assets/p.png)\n');
    remove('in/sub/b.crv');
    expect(run()).toEqual([]);
  });

  it('keeps a file of the bundle that a document includes', () => {
    const { run, write, remove, exists } = bundle({ 'in/a.crv': 'x\n', 'in/b.crv': 'B\n' });
    run('in', 'in/out');
    remove('in/b.crv');
    write('in/a.crv', '{{ out/b.md }}\n');
    expect(run('in', 'in/out')).toEqual([]);
    expect(exists('in/out/b.md')).toBe(true);
  });

  it('keeps an image in the bundle that a document shows', () => {
    const { run, write, exists } = bundle({ 'in/a.crv': '![p](p.png)\n', 'in/p.png': 'pic' });
    run();
    write('in/a.crv', '![p](../out/assets/p.png)\n');
    expect(run()).toEqual([]);
    write('in/a.crv', 'x\n');
    expect(run()).toEqual([]);
    expect(exists('out/assets/p.png')).toBe(true);
  });
});
