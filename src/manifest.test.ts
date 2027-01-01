import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exportBundle } from './bundle.js';
import { importBundle } from './import.js';
import { PROCESS_SPACE } from './lock.js';
import { BundleFiles, MANIFEST_FILE } from './manifest.js';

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
    ['of another version', (text: string) => text.replace('"version": 2', '"version": 3')],
    ['holding a value that is no hash', (text: string) => text.replace(/"a\.md": "\w+"/, '"a.md": 1')],
    ['holding a cut hash', (text: string) => text.replace(/"a\.md": "\w+"/, '"a.md": "ab12"')],
    ['holding a list for another input that is no object', (text: string) => text.replace('"inputs": {', '"inputs": { "../x": [],')],
    ['holding a damaged note on includes', (text: string) => text.replace('"inputs": {', '"incomplete": { "../in": 1 }, "inputs": {')],
    ['holding an empty note on includes', (text: string) => text.replace('"inputs": {', '"incomplete": null, "inputs": {')],
    ['holding a damaged list of documents', (text: string) => text.replace('"inputs": {', '"incomplete": { "../in": ["a.crv", 1] }, "inputs": {')],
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

  it('removes nothing of a list that does not name the input, and takes over what it writes', () => {
    const { run, remove, manifest, exists } = bundle(FILES);
    run();
    const { inputs } = JSON.parse(readFileSync(manifest, 'utf8')) as { inputs: Record<string, object> };
    writeFileSync(manifest, JSON.stringify({ version: 1, files: inputs['../in'] }));
    remove('in/sub/b.crv');
    expect(run()).toEqual([]);
    expect(exists('out/sub/b.md')).toBe(true);
    renameSync(join(dirname(manifest), '../in/a.crv'), join(dirname(manifest), '../in/c.crv'));
    expect(run()).toEqual(['a.md']);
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

  it('keeps the files of the bundle that a document names after its 1,000th include', () => {
    const { run, write, remove, exists } = bundle({ 'in/a.crv': 'x\n', 'in/part.crv': 'P\n', 'in/b.crv': 'B\n', 'in/sub/c.crv': 'C\n' });
    run('in', 'in/out');
    remove('in/b.crv', 'in/sub/c.crv');
    write('in/a.crv', `${'{{ part.crv }}\n\n'.repeat(1000)}{{ out/b.md }}\n\n{{ sub/more.txt }}\n`);
    // No .crv file, which the export would read on its own.
    write('in/sub/more.txt', '{{ ../out/sub/c.md }}\n\n{{ more.txt }}\n');
    expect(run('in', 'in/out')).toEqual([]);
    expect(exists('in/out/b.md') && exists('in/out/sub/c.md')).toBe(true);
  });

  it('keeps a file of the bundle that an included file without the wanted section includes', () => {
    const { run, write, remove } = bundle({ 'in/a.crv': 'x\n', 'in/b.crv': 'B\n' });
    run('in', 'in/out');
    remove('in/b.crv');
    write('in/part.txt', '{{ out/b.md }}\n');
    write('in/a.crv', '{{ part.txt#none }}\n');
    expect(run('in', 'in/out')).toEqual([]);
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

describe('an export whose input or bundle is not as expected', () => {
  it('keeps the documents of an input folder that became a link', () => {
    const { run, path } = bundle(FILES);
    run();
    renameSync(path('in'), path('real'));
    symlinkSync(path('real'), path('in'));
    expect(run()).toEqual([]);
    // The export does not read a linked folder below the input.
    renameSync(path('real/sub'), path('sub'));
    symlinkSync(path('sub'), path('real/sub'));
    expect(run()).toEqual([]);
    rmSync(path('sub/b.crv'));
    expect(run()).toEqual(['assets/p.png', 'sub/b.md']);
  });

  it.each([
    ['a reserved name', 'in/index.crv', 'x\n'],
    ['front matter it cannot read', 'in/c.crv', '---\na: [\n---\n'],
  ])('removes nothing when it fails for %s', (_, name, content) => {
    const { run, remove, write, exists } = bundle(FILES);
    run();
    remove('in/sub/b.crv');
    write(name, content);
    expect(() => run()).toThrow();
    expect(exists('out/sub/b.md')).toBe(true);
    remove(name);
    expect(run()).toEqual(['assets/p.png', 'sub/b.md']);
  });

  it('removes nothing when the input holds no document or does not exist', () => {
    const { run, remove, write, exists } = bundle(FILES);
    run();
    remove('in/a.crv', 'in/sub/b.crv');
    expect(run()).toEqual([]);
    expect(() => run('missing')).toThrow();
    expect(exists('out/a.md') && exists('out/sub/b.md')).toBe(true);
    write('in/c.crv', 'C\n');
    expect(run()).toEqual(['a.md', 'assets/p.png', 'sub/b.md']);
  });

  it.each([
    ['folder', 'file', 'in/x.md/y.crv', 'in/x.crv', 'out/x.md/y.md'],
    ['file', 'folder', 'in/x.crv', 'in/x.md/y.crv', 'out/x.md'],
  ])('fails without a removal when a %s became a %s', (_, __, before, after, old) => {
    const { run, remove, write, exists } = bundle({ ...FILES, [before]: 'X\n' });
    run();
    remove(before, 'in/sub/b.crv');
    write(after, 'X\n');
    expect(() => run()).toThrow();
    expect(exists(old) && exists('out/sub/b.md')).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps the documents of a linked folder that cannot be reached', () => {
    const { run, path } = bundle(FILES);
    run();
    renameSync(path('in/sub'), path('sub'));
    symlinkSync(path('sub'), path('in/sub'));
    chmodSync(path('sub'), 0);
    const removed = run();
    chmodSync(path('sub'), 0o755);
    renameSync(path('sub'), path('elsewhere'));
    expect([removed, run()]).toEqual([[], []]);
  });

  it('keeps the image of a kept document that is itself a link', () => {
    const { run, path } = bundle(FILES);
    run();
    renameSync(path('in/sub'), path('sub'));
    symlinkSync(path('sub'), path('in/sub'));
    renameSync(path('out/sub/b.md'), path('b.md'));
    symlinkSync(path('b.md'), path('out/sub/b.md'));
    expect([run(), run()]).toEqual([[], []]);
  });

  it('waits for another export that updates the list and removes nothing then', async () => {
    const { run, remove, manifest, path, exists } = bundle(FILES);
    run();
    remove('in/sub/b.crv');
    const slow = new BundleFiles(path('in'), path('out'));
    writeFileSync(`${manifest}.lock`, String(process.pid));
    const script = "const fs = require('fs'); setTimeout(() => { fs.appendFileSync(process.argv[1], ' '); fs.unlinkSync(process.argv[1] + '.lock'); }, 300)";
    const other = spawn(process.execPath, ['-e', script, manifest]);
    const ended = new Promise((done) => other.on('close', done));
    expect(slow.finish(['index.md', 'log.md', 'a.md'], [])).toEqual([]);
    await ended;
    expect(exists(`out/${MANIFEST_FILE}.lock`)).toBe(false);
    expect(run()).toEqual(['assets/p.png', 'sub/b.md']);
  }, 20_000);

  it('takes over the lock of a process that is gone, but no other', () => {
    const { run, remove, manifest, exists } = bundle(FILES);
    run();
    remove('in/sub/b.crv');
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    writeFileSync(`${manifest}.lock`, `${PROCESS_SPACE}\n${gone}\nx`);
    expect(run()).toEqual(['assets/p.png', 'sub/b.md']);
    writeFileSync(`${manifest}.lock`, `${PROCESS_SPACE}\n${process.pid}\nx`);
    expect(() => run()).toThrow('another run holds this lock');
    writeFileSync(`${manifest}.lock`, `elsewhere\n${gone}\nx`);
    expect(() => run()).toThrow('another run holds this lock');
    expect(exists(`out/${MANIFEST_FILE}.lock`)).toBe(true);
  }, 60_000);

  it('removes a document whose source became a folder', () => {
    const { run, remove, write } = bundle(FILES);
    run();
    remove('in/sub/b.crv');
    write('in/sub/b.crv/y.crv', 'Y\n');
    expect(run()).toEqual(['assets/p.png', 'sub/b.md']);
  });

  it('keeps a document that another export wrote while this one ran', () => {
    const { run, write, remove, path, exists } = bundle(FILES);
    run();
    const slow = new BundleFiles(path('in'), path('out'));
    write('in/new.crv', 'N\n');
    run();
    remove('in/new.crv');
    expect(slow.finish(['index.md', 'log.md', 'a.md', 'sub/b.md', 'assets/p.png'], [])).toEqual([]);
    expect(exists('out/new.md')).toBe(true);
    expect(run()).toEqual(['new.md']);
  });
});

describe.skipIf(process.platform === 'win32')('files that cannot be read as usual', () => {
  it('keeps a renamed document whose two names lead to one file, as where case is ignored', () => {
    const { run, path, exists } = bundle({ 'in/Note.crv': 'N\n', 'in/a.crv': 'A\n' });
    run();
    linkSync(path('out/Note.md'), path('out/note2.md'));
    renameSync(path('in/Note.crv'), path('in/note2.crv'));
    expect(run()).toEqual([]);
    expect(exists('out/note2.md')).toBe(true);
  });

  it('does not read a pipe or an endless device that stands in the place of a file', () => {
    const { run, remove, path } = bundle({ ...FILES, 'in/z.crv': 'Z\n' });
    run();
    remove('out/a.md', 'out/sub/b.md', 'out/z.md', 'in/sub/b.crv', 'in/z.crv');
    symlinkSync('/dev/zero', path('out/a.md'));
    execFileSync('mkfifo', [path('out/sub/b.md')]);
    symlinkSync('/dev/zero', path('out/z.md'));
    expect(run()).toEqual(['assets/p.png']);
  }, 10_000);

  it.skipIf(process.getuid?.() === 0)('keeps a file it cannot read, and its entry', () => {
    const { run, remove, path } = bundle(FILES);
    run();
    remove('in/sub/b.crv');
    chmodSync(path('out/sub/b.md'), 0);
    expect(run()).toEqual([]);
    chmodSync(path('out/sub/b.md'), 0o644);
    expect(run()).toEqual(['assets/p.png', 'sub/b.md']);
  });
});

describe('exports of two inputs into the same directory', () => {
  const TWO = { ...FILES, 'other/c.crv': 'C\n', 'other/sub/d.crv': 'D ![q](q.png)\n', 'other/sub/q.png': 'pic' };

  it('removes a deleted or renamed document of its own input only', () => {
    const { run, remove, path, exists } = bundle(TWO);
    expect([run('in'), run('other')]).toEqual([[], []]);
    remove('in/sub/b.crv');
    renameSync(path('in/a.crv'), path('in/a2.crv'));
    expect(run('in')).toEqual(['a.md', 'assets/p.png', 'sub/b.md']);
    remove('other/sub/d.crv');
    renameSync(path('other/c.crv'), path('other/c2.crv'));
    expect(run('other')).toEqual(['assets/q.png', 'c.md', 'sub/d.md']);
    expect(exists('out/a2.md') && exists('out/c2.md')).toBe(true);
    expect([run('in'), run('other')]).toEqual([[], []]);
  });

  it('leaves a file that both write to the last writer', () => {
    const { run, write, remove, exists } = bundle({ ...TWO, 'other/a.crv': 'A\n' });
    run('in');
    run('other');
    remove('in/a.crv');
    expect(run('in')).toEqual([]);
    expect(exists('out/a.md')).toBe(true);
    write('in/a.crv', 'A\n');
    run('in');
    remove('other/a.crv');
    expect(run('other')).toEqual([]);
    remove('in/a.crv');
    expect(run('in')).toEqual(['a.md']);
  });

  it('keeps an image that a document of the other input shows', () => {
    const { run, write, remove } = bundle(TWO);
    run('in');
    write('other/c.crv', '![p](/assets/p.png)\n');
    run('other');
    remove('in/sub/b.crv');
    expect(run('in')).toEqual(['sub/b.md']);
    write('other/c.crv', 'C\n');
    run('other');
    expect(run('in')).toEqual(['assets/p.png']);
  });

  it('keeps a file of the other input that a document includes', () => {
    const { run, remove, exists } = bundle({ 'a/p.crv': 'P\n', 'a/x.crv': 'X\n', 'b/use.crv': '{{ out/p.md }}\n' });
    run('a', 'b/out');
    run('b', 'b/out');
    remove('a/p.crv');
    expect(run('a', 'b/out')).toEqual([]);
    expect(exists('b/out/p.md')).toBe(true);
  });

  it('keeps an image that the other input shows in a document written through a link', () => {
    const { run, write, remove, path } = bundle({ ...FILES, 'other/x.crv': '![p](/assets/p.png)\n' });
    run('in');
    write('x.md', '');
    symlinkSync(path('x.md'), path('out/x.md'));
    run('other');
    remove('in/sub/b.crv');
    expect(run('in')).toEqual(['sub/b.md']);
  });

  it('keeps an image that a link listed for the other input leads to', () => {
    const { run, write, remove, path, exists } = bundle({ 'in/a.crv': '![p](alias.png)\n', 'in/alias.png': 'pic', 'other/c.crv': '![p](base.png)\n', 'other/base.png': 'pic' });
    write('out/assets/base.png', 'pic');
    symlinkSync('base.png', path('out/assets/alias.png'));
    run('in');
    run('other');
    write('other/c.crv', 'C\n');
    expect(run('other')).toEqual([]);
    expect(exists('out/assets/alias.png')).toBe(true);
    remove('out/assets/alias.png');
    write('in/a.crv', 'A\n');
    expect([run('in'), run('other')]).toEqual([[], ['assets/base.png']]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps every image when a linked document of the other input cannot be reached', () => {
    const { run, write, remove, path } = bundle({ ...FILES, 'other/x.crv': '![p](/assets/p.png)\n' });
    run('in');
    write('far/x.md', '');
    symlinkSync(path('far/x.md'), path('out/x.md'));
    run('other');
    remove('in/sub/b.crv');
    chmodSync(path('far'), 0);
    const removed = run('in');
    chmodSync(path('far'), 0o755);
    expect(removed).toEqual(['sub/b.md']);
  });

  it('removes an image although a directory took the place of a document of the other input', () => {
    const { run, remove, write } = bundle(TWO);
    run('in');
    run('other');
    remove('out/c.md', 'in/sub/b.crv');
    write('out/c.md/x.txt', 'x');
    expect(run('in')).toEqual(['assets/p.png', 'sub/b.md']);
  });

  it('knows the last writer of a file with two names, as where case is ignored', () => {
    const { run, remove, path } = bundle({ ...TWO, 'in/note.crv': 'N\n', 'other/note2.crv': 'M\n' });
    run('in');
    linkSync(path('out/note.md'), path('out/note2.md'));
    run('other');
    remove('other/note2.crv');
    expect(run('other')).toEqual(['note2.md']);
  });

  it('knows the inputs again after all folders moved together', () => {
    const { run, remove, path, exists } = bundle({ 'x/in/a.crv': 'A\n', 'x/in/b.crv': 'B\n', 'x/other/c.crv': 'C\n' });
    run('x/in', 'x/out');
    run('x/other', 'x/out');
    renameSync(path('x'), path('y'));
    remove('y/in/b.crv');
    expect(run('y/in', 'y/out')).toEqual(['b.md']);
    expect(exists('y/out/c.md')).toBe(true);
  });

  it('keeps and names the files of an input directory that is gone', () => {
    const { run, remove, path, exists } = bundle(FILES);
    run();
    renameSync(path('in'), path('new'));
    remove('new/sub/b.crv');
    const reason = 'its input directory ../in is gone';
    for (let i = 0; i < 2; i += 1) {
      const { removed, kept } = exportBundle(path('new'), path('out'));
      expect([removed, kept]).toEqual([[], [{ file: 'assets/p.png', reason }, { file: 'sub/b.md', reason }]]);
    }
    expect(exists('out/sub/b.md')).toBe(true);
    remove('out/sub/b.md', 'out/assets/p.png');
    expect(exportBundle(path('new'), path('out')).kept).toEqual([]);
  });

  it('keeps the documents of both inputs after they swapped names', () => {
    const { run, path, exists } = bundle(TWO);
    run('in');
    run('other');
    renameSync(path('in'), path('swap'));
    renameSync(path('other'), path('in'));
    renameSync(path('swap'), path('other'));
    expect(run('in')).toEqual([]);
    expect(['a.md', 'sub/b.md', 'assets/p.png', 'c.md', 'sub/d.md', 'assets/q.png'].filter((file) => !exists(`out/${file}`))).toEqual([]);
    expect([run('other'), run('in')]).toEqual([[], []]);
  });

  describe('when one of them has more includes than Carve expands', () => {
    const FULL = '{{ filler.inc }}\n\n'.repeat(1000);
    const SHARED = { 'a/p.crv': 'P\n', 'a/x.crv': 'X\n', 'b/filler.inc': 'F\n', 'b/use.crv': `${FULL}{{ out/p.md }}\n` };

    it('keeps the files of the other one until all includes are known', () => {
      const { run, write, remove, path, exists } = bundle(SHARED);
      run('a', 'b/out');
      run('b', 'b/out');
      remove('a/p.crv');
      for (let i = 0; i < 2; i += 1) {
        const { removed, kept } = exportBundle(path('a'), path('b/out'));
        expect([removed, kept]).toEqual([[], [{ file: 'p.md', reason: expect.stringContaining('/use.crv has an include') }]]);
      }
      expect(exists('b/out/p.md')).toBe(true);
      write('b/use.crv', 'U\n');
      expect(run('b', 'b/out')).toEqual([]);
      expect(run('a', 'b/out')).toEqual(['p.md']);
    });

    it('still keeps them after an export that found no document', () => {
      const { run, remove, path, exists } = bundle(SHARED);
      run('a', 'b/out');
      run('b', 'b/out');
      renameSync(path('b/use.crv'), path('b/use.txt'));
      run('b', 'b/out');
      renameSync(path('b/use.txt'), path('b/use.crv'));
      remove('a/p.crv');
      expect(run('a', 'b/out')).toEqual([]);
      expect(exists('b/out/p.md')).toBe(true);
    });
  });
});
