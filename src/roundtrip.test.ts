import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exportBundle } from './bundle.js';
import { importBundle } from './import.js';
import { rewriteLinksToCarve } from './links.js';
import { validateBundle } from './validate.js';

const bases: string[] = [];

function writeTree(files: Record<string, string>): string {
  const base = mkdtempSync(join(tmpdir(), 'carve-okf-roundtrip-'));
  bases.push(base);
  for (const [name, content] of Object.entries(files)) {
    const path = join(base, 'okf', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return base;
}

const concept = (body: string): string => `---\ntype: guide\n---\n\n${body}`;

function imported(files: Record<string, string>) {
  const base = writeTree(files);
  const out = join(base, 'crv');
  const report = importBundle(join(base, 'okf'), out);
  const read = (name: string) => readFileSync(join(out, name), 'utf8').replace(/^---\n[\s\S]*?\n---\n\n/, '');
  return { base, report, read };
}

function danglingIn(body: string, others: Record<string, string> = {}): string[] {
  const files = { 'a.md': concept(body), 'index.md': '', 'log.md': '', ...others };
  return validateBundle(join(writeTree(files), 'okf')).issues.map((i) => i.message);
}

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

describe('import links', () => {
  it('leaves links inside code alone', () => {
    const body = '`[B](/b.md)`\n\n```\n[B](/b.md)\n```\n';
    expect(imported({ 'a.md': concept(body), 'b.md': concept('x\n') }).read('a.crv')).toBe(body);
    expect(rewriteLinksToCarve('`[B](/b.md)` [B](/b.md)', new Set(['b.md'])).markdown).toBe('`[B](/b.md)` [B](b.crv)');
  });

  it('rewrites a reference definition and reports a missing one', () => {
    const { read, report } = imported({
      'a.md': concept('[one][r] [two][m]\n\n[r]: b.md\n[m]: gone.md\n'),
      'b.md': concept('x\n'),
    });
    expect(read('a.crv')).toBe('[one][r] [two][m]\n\n[r]: b.crv\n\n[m]: gone.md\n');
    expect(report.concepts[0].unresolvedLinks).toEqual(['gone.md']);
  });

  it('ignores an external .md URL', () => {
    const { report } = imported({ 'a.md': concept('[x](https://example.org/a.md)\n') });
    expect(report.concepts[0].unresolvedLinks).toEqual([]);
  });

  it('restores the links an export wrote', () => {
    const base = writeTree({});
    const src = join(base, 'src');
    mkdirSync(join(src, 'sub'), { recursive: true });
    const a = '---\ntype: guide\n---\n\n[one](sub/my%20b.crv#Two-Words) and [two](sub/my%20b.crv)\n';
    writeFileSync(join(src, 'a.crv'), a);
    writeFileSync(join(src, 'sub', 'my b.crv'), '---\ntype: guide\n---\n\n= Two Words\n');
    exportBundle(src, join(base, 'out'));
    expect(readFileSync(join(base, 'out', 'a.md'), 'utf8')).toContain('(/sub/my%20b.md#two-words)');
    expect(validateBundle(join(base, 'out')).ok).toBe(true);
    importBundle(join(base, 'out'), join(base, 'back'));
    expect(readFileSync(join(base, 'back', 'a.crv'), 'utf8')).toBe(a);
  });
});

describe('import images', () => {
  it('copies bundle images and writes relative destinations', () => {
    const { base, read, report } = imported({
      'a.md': concept('![1](/assets/pic.png "T") ![2][p] [6][p]\n\n[p]: /assets/pic.png\n'),
      'sub/b.md': concept('![3](/assets/pic.png) ![4](own.png#f) ![5](https://x.y/z.png)\n'),
      'assets/pic.png': 'P',
      'sub/own.png': 'O',
    });
    expect(read('a.crv')).toBe('![1](assets/pic.png "T") ![2][p] [6][p]\n\n[p]: assets/pic.png\n');
    expect(read('sub/b.crv')).toBe('![3](../assets/pic.png) ![4](own.png#f) ![5](https://x.y/z.png)\n');
    expect(readFileSync(join(base, 'crv', 'assets', 'pic.png'), 'utf8')).toBe('P');
    expect(readFileSync(join(base, 'crv', 'sub', 'own.png'), 'utf8')).toBe('O');
    expect(report.concepts.map((c) => c.assetsCopied)).toEqual([['assets/pic.png'], ['sub/own.png']]);
  });

  it('reports an image the bundle does not hold', () => {
    const { base, report } = imported({ 'a.md': concept('![1](/assets/no.png) ![2](../secret.png)\n') });
    expect(report.concepts[0].assetsMissing).toEqual(['/assets/no.png', '../secret.png']);
    writeFileSync(join(base, 'secret.png'), 'S');
    expect(importBundle(join(base, 'okf'), join(base, 'crv')).concepts[0].assetsMissing).toContain('../secret.png');
  });
});

describe('validate links', () => {
  it('accepts external URLs and code', () => {
    expect(danglingIn('[site](https://example.org/a.md)\n\n`[x](fake.md)`\n\n    [x](fake.md)\n')).toEqual([]);
  });

  it('finds a missing target in a reference definition', () => {
    expect(danglingIn('[missing][r]\n\n[r]: missing.md\n')).toEqual(['link target missing.md is not in the bundle']);
  });

  it.each([
    ['[x](<no file.md>)', 'no%20file.md'],
    ['Example [1]: [x](no.md)', 'no.md'],
    ['[x](<a\\>b.md>)', 'a>b.md'],
    ['[x](a\u00a0b.md)', 'a\u00a0b.md'],
    ['[x](no\\(1\\).md)', 'no(1).md'],
    ['[x](a((b)).md)', 'a((b)).md'],
    ['[x](no&#46;md)', 'no.md'],
    ['> [x](\n> /no.md#f)', 'no.md'],
    ["![x](no.md 'T')", 'no.md'],
  ])('finds the missing target of %j', (body, target) => {
    expect(danglingIn(`${body}\n`)).toEqual([`link target ${target} is not in the bundle`]);
  });

  it('resolves encoded names', () => {
    const others = { 'my b.md': concept('x\n'), 'c(1).md': concept('x\n') };
    expect(danglingIn('[1](my%20b.md#x) [2](/c%281%29.md) [3](<my b.md>)\n', others)).toEqual([]);
  });
});

describe('import destinations', () => {
  it('leaves a definition in a code sample alone', () => {
    const body = '[x][a\\]b]\n\n[a\\]b]: b.md\n\n```\n[r]: b.md\n```\n';
    const { read } = imported({ 'a.md': concept(body), 'b.md': concept('x\n') });
    expect(read('a.crv')).toContain('```\n[r]: b.md\n```');
    expect(read('a.crv')).toContain(']: b.crv');
  });

  it('keeps queries, unknown fragments and closing parentheses', () => {
    const body = '[1](b.md?v=1#two-words) [2](b.md#two-words?x=1) [3](b.md#abc\\))\n';
    const { read } = imported({ 'a.md': concept(body), 'b.md': concept('# Two Words\n') });
    expect(read('a.crv')).toBe('[1](b.crv?v=1#Two-Words) [2](b.crv#two-words?x=1) [3](b.crv#abc\\))\n');
  });

  it('leaves an indented code block in a quote alone', () => {
    const body = '>     [x](a.md?x=1)\n';
    expect(rewriteLinksToCarve(body, new Set(['a.md'])).markdown).toBe(body);
  });

  it('keeps an empty fragment and compares anchors in NFC', () => {
    const { read } = imported({
      'a.md': concept('[top](b.md#) [c](b.md#cafe%CC%81)\n'),
      'b.md': concept('# Main\n\n## \u{1F680}\n\n## Cafe\u0301\n'),
    });
    expect(read('a.crv')).toBe('[top](b.crv#) [c](b.crv#Caf\u00e9)\n');
    const two = imported({ 'a.md': concept('[1](b.md#\u01f0) [2](b.md#j\u030c)\n'), 'b.md': concept('# \u01f0\n\n# J\u030c\n') });
    expect(two.read('a.crv')).toBe('[1](b.crv#\u01f0) [2](b.crv#J\u030c)\n');
  });

  it.skipIf(process.platform === 'win32')('keeps a name with a colon from reading as a URL scheme', () => {
    const { read } = imported({ 'a.md': concept('![x](./img:fig.png) [y](/c:d.md)\n'), 'c:d.md': concept('x\n'), 'img:fig.png': 'P' });
    expect(read('a.crv')).toBe('![x](./img:fig.png) [y](./c:d.crv)\n');
  });

  it('writes a destination that needs quoting as one destination', () => {
    expect(rewriteLinksToCarve('[a](<b.md#foo bar>)', new Set(['b.md'])).markdown).toBe('[a](b.crv#foo%20bar)');
  });

  it('copies an image whose query is longer than a file name', () => {
    const query = 'x'.repeat(300);
    const { read, report } = imported({ 'a.md': concept(`![p](p.png?${query})\n`), 'p.png': 'P' });
    expect(read('a.crv')).toBe(`![p](p.png?${query})\n`);
    expect(report.concepts[0].assetsCopied).toEqual(['p.png']);
  });
});

describe('export of an image that names a document', () => {
  it('copies no source document', () => {
    const base = writeTree({ 'a.crv': '![x][r]\n\n[r]: b.crv\n', 'b.crv': 'x\n' });
    const report = exportBundle(join(base, 'okf'), join(base, 'out'));
    expect(report.concepts[0].assetsCopied).toEqual([]);
    expect(readFileSync(join(base, 'out', 'a.md'), 'utf8')).toContain('![x](/b.md)');
  });
});
