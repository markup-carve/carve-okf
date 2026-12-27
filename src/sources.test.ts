import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exportBundle } from './bundle.js';
import { splitFrontMatter } from './frontmatter.js';
import { importBundle } from './import.js';
import { rewriteLinksToCarve } from './links.js';
import { validateBundle } from './validate.js';

const bases: string[] = [];

function writeTree(files: Record<string, string>): { src: string; out: string } {
  const base = mkdtempSync(join(tmpdir(), 'carve-okf-sources-'));
  bases.push(base);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, 'in', name)), { recursive: true });
    writeFileSync(join(base, 'in', name), content);
  }
  return { src: join(base, 'in'), out: join(base, 'out') };
}

function exported(files: Record<string, string>) {
  const { src, out } = writeTree(files);
  const report = exportBundle(src, out);
  return { report, read: (name: string) => readFileSync(join(out, name), 'utf8') };
}

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

describe('Carve front matter', () => {
  it('reads a block below an attribute line', () => {
    const src = '{#meta}\n---yaml\ntype: guide\n---\nBody é\n';
    const { read, report } = exported({ 'a.crv': src });
    expect(read('a.md')).toBe('---\ntype: guide\n---\n\nBody é\n');
    expect(report.concepts[0]).toMatchObject({ typeInjected: false, frontMatterFormat: 'yaml', losses: [], violations: [] });
    expect(splitFrontMatter(src)).toEqual({ meta: { type: 'guide' }, format: 'yaml', body: 'Body é\n' });
  });

  it.each(['---\ntype: guide\n---\n', '+++\ntype = "guide"\n+++\n'])('keeps a --- line below %j as text', (head) => {
    expect(exported({ 'a.crv': `${head}---\nKeep this.\n` }).read('a.md')).toBe('---\ntype: guide\n---\n\n\u2014\nKeep this.\n');
  });
});

describe('text and blocks below front matter', () => {
  it('keeps text that would open a block without the front matter', () => {
    expect(exported({ 'a.crv': '+++\ntype = "guide"\n+++\n---yaml\nKeep this.\n' }).read('a.md')).toContain('yaml\nKeep this.');
  });

  it('keeps a later metadata block in the body', () => {
    const { read } = exported({ 'a.crv': '---\ntype: guide\n---\n\n---yaml\ntitle: [\n---\nBody\n', 'b.crv': 'x\n\n---yaml\ntype: y\n---\n' });
    expect(read('a.md')).toContain('---\ntitle: [\n---\n\nBody');
    expect(read('b.md')).toMatch(/^---\ntype: document\n---\n\n---\ntype: y\n---\n/);
  });
});

describe('a NUL character outside front matter', () => {
  it('is not confused by an attribute with the same text', () => {
    const { src, out } = writeTree({ 'a.crv': '{title="\u2028---a: \uFFFD"}\n---yaml\na: \0\n---\n' });
    expect(() => exportBundle(src, out)).toThrow('a.crv: invalid yaml front matter');
  });

  it('changes nothing in it', () => {
    const { read } = exported({ 'a.crv': '{title="a\0b"}\n---json\n{"type":"a\uFFFD\uFDD0b"}\n---\nx\n' });
    expect(read('a.md')).toContain('type: a\uFFFD\uFDD0b\n');
  });
});

describe('a Markdown body that starts with a thematic break', () => {
  const body = '---\nk: "[x](gone.md)"\n---\nEnd\n';

  it('is read as text by validate and import', () => {
    const { src, out } = writeTree({ 'index.md': '', 'log.md': '', 'a.md': `---\ntype: g\n---\n${body}` });
    expect(validateBundle(src).issues.map((i) => i.code)).toEqual(['dangling-link']);
    expect(importBundle(src, out).concepts[0].unresolvedLinks).toEqual(['gone.md']);
    expect(readFileSync(join(out, 'a.crv'), 'utf8')).not.toContain('\n---\nk:');
  });

  it('keeps the line numbers of import diagnostics', () => {
    const { src, out } = writeTree({ 'a.md': '---\ntype: g\n---\n---\n\n```js {x=1}\na\n```\n' });
    expect(importBundle(src, out).concepts[0].diagnostics.map((d) => d.sourceLine)).toEqual([1, 3, 3]);
  });

  it('keeps its code when links are rewritten', () => {
    const text = '---\n\nk: v\n\n`[b](b.md)` [b](b.md)\n\n---\n';
    expect(rewriteLinksToCarve(text, new Set(['b.md'])).markdown).toBe('---\n\nk: v\n\n`[b](b.md)` [b](b.crv)\n\n---\n');
  });
});

describe('malformed front matter', () => {
  const bad = '---\ntype: [\n---\n\n[x](gone.md)\n';
  const message = 'invalid yaml front matter: unexpected end of the stream within a flow collection';

  it('is an issue of its file, and the other files are still checked', () => {
    const { src } = writeTree({ 'index.md': '', 'log.md': '', 'a.md': '---\ntype: x\n---\n', 'b.md': bad, 'c.md': 'x\n' });
    const issues = validateBundle(src).issues.map((i) => [i.file, i.code]);
    expect(issues).toEqual([['b.md', 'invalid-frontmatter'], ['b.md', 'dangling-link'], ['c.md', 'missing-type']]);
    expect(validateBundle(src).issues[0].message).toContain(message);
  });

  it.each([
    '---json\n{"type":"a\0b"}\n---\n',
    '{#m}\n---json\n{"type":"a\0b"}\n---\n',
    '---json\n{"type":"a\0b"}\n',
    '---json\n{"type":"a\0b"}',
    '---json\r\n{"type":"a\0b"}\r\n---\r\n',
    '---json\n{\r"type":"a\0b"}\n---\n',
  ])('refuses a NUL character in %j', (source) => {
    const { src, out } = writeTree({ 'a.crv': source });
    expect(() => exportBundle(src, out)).toThrow('a.crv: invalid json front matter');
  });

  it('stops an export or import with the file name and writes nothing', () => {
    const { src, out } = writeTree({ 'a.md': 'x\n', 'a.crv': 'x\n', 'sub/b.md': bad, 'sub/b.crv': bad });
    expect(() => importBundle(src, out)).toThrow(`sub/b.md: ${message}`);
    expect(() => exportBundle(src, out)).toThrow(`sub/b.crv: ${message}`);
    expect(existsSync(out)).toBe(false);
  });

  it('ends the command with a message and status 1', async () => {
    const { src, out } = writeTree({ 'b.md': bad });
    const lines: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => lines.push(String(s)) > 0);
    const { argv, exitCode } = process;
    process.argv = ['node', 'carve-okf', 'import', src, out];
    try {
      await import('./cli.js');
      expect(lines.join('')).toMatch(/^carve-okf: b\.md: invalid yaml front matter: .*\n$/);
      expect(process.exitCode).toBe(1);
    } finally {
      process.argv = argv;
      process.exitCode = exitCode;
      vi.restoreAllMocks();
    }
  });
});
