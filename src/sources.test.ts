import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exportBundle, type ExportOptions } from './bundle.js';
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

function exported(files: Record<string, string>, opts: ExportOptions = {}) {
  const { src, out } = writeTree(files);
  const report = exportBundle(src, out, opts);
  return { report, read: (name: string) => readFileSync(join(out, name), 'utf8') };
}

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

describe('includes', () => {
  it('expands a file below the input directory', () => {
    const { read, report } = exported({
      'sub/a.crv': '{{ ../part.crv }}\n',
      'part.crv': '---\ntype: part\n---\nShared text.\n',
    });
    expect(read('sub/a.md')).toBe('---\ntype: document\n---\n\nShared text.\n');
    expect(report.concepts.map((c) => c.losses)).toEqual([[], []]);
  });

  it('keeps and reports an include outside the input directory', () => {
    const { src, out } = writeTree({ 'a.crv': '{{ ../secret.crv }}\n' });
    writeFileSync(join(src, '..', 'secret.crv'), 'Secret\n');
    const [concept] = exportBundle(src, out).concepts;
    expect(concept.losses.map((l) => l.code)).toEqual(['include-unresolved']);
    expect(readFileSync(join(out, 'a.md'), 'utf8')).toContain('{{ ../secret.crv }}');
  });

  it('links a heading to the file that holds it, not to one that includes it', () => {
    const { read } = exported({ 'a.crv': '{{ part.crv }}\n', 'part.crv': '= Shared\n', 'z.crv': '</#Shared>\n' });
    expect(read('z.md')).toContain('[Shared](/part.md#shared)');
  });

  it('reads links and images from the folder of the included file', () => {
    const { read, report } = exported({
      'a.crv': '{{ sub/part.crv }}\n',
      'pic.png': 'wrong',
      'sub/part.crv': '[d](doc.crv#H) ![p](pic.png) [r][k] [s](#top) [u](https://x.y/z)\n\n[k]: ../a.crv\n\n{{ n/deep.crv }}\n',
      'sub/doc.crv': '= H\n',
      'sub/pic.png': 'right',
      'sub/n/deep.crv': '[up](../doc.crv) [r][k]\n\n[k]: ../part.crv\n',
    });
    expect(read('a.md')).toContain('[d](/sub/doc.md#h) ![p](/assets/pic.png) [r](/a.md) [s](#top) [u](https://x.y/z)');
    expect(read('a.md')).toContain('[up](/sub/doc.md) [r](/sub/part.md)');
    expect(read('assets/pic.png')).toBe('right');
    expect(report.concepts.flatMap((c) => [...c.unresolvedLinks, ...c.assetsMissing])).toEqual([]);
  });

  it('keeps the footnotes of each file apart', () => {
    const { read } = exported({
      'a.crv': '{{ b.crv }}\n\n{{ c.crv }}\n\nA[^1]\n\n[^1]: Note a\n',
      'b.crv': 'B[^1]\n\n[^1]: Note b\n',
      'c.crv': 'C[^1]\n\n[^1]: Note c\n',
    });
    expect(read('a.md')).toContain('B[^1-2]\n\nC[^1-3]\n\nA[^1]\n');
    for (const note of ['[^1]: Note a', '[^1-2]: Note b', '[^1-3]: Note c']) expect(read('a.md')).toContain(note);
  });

  it('lets an included file use the definitions of the including one', () => {
    const { read } = exported({
      'a.crv': '[k]: doc.crv\n\n[^n]: Note\n\n{{ sub/part.crv }}\n',
      'doc.crv': 'x\n',
      'sub/part.crv': '[link][k] and Text[^n]\n',
    });
    expect(read('a.md')).toContain('[link](/doc.md) and Text[^n]\n\n[^n]: Note\n');
    const bare = exported({ 'a.crv': '[k]: doc.html\n\n{{ sub/part.crv }}\n', 'sub/part.crv': '[link][k]\n' }, { assets: false });
    expect(bare.read('a.md')).toContain('[link](doc.html)');
  });

  it('keeps the footnote of a file included in a quote', () => {
    const { read } = exported({ 'a.crv': '> {{ part.crv }}\n', 'part.crv': 'Part[^n]\n\n[^n]: Note\n' });
    expect(read('a.md')).toContain('> Part[^n]\n\n[^n]: Note\n');
  });

  it('links a heading in a footnote to the file that holds it', () => {
    const { read } = exported({ 'a.crv': '{{ part.crv }}\n', 'part.crv': 'Some[^n]\n\n[^n]: = Title\n', 'z.crv': '</#Title>\n' });
    expect(read('z.md')).toContain('[Title](/part.md#title)');
  });

  it('keeps reference links and images in an included footnote', () => {
    const { read, report } = exported({
      'a.crv': '{{ sub/part.crv }}\n\n[own][k]\n\n[k]: other.html\n',
      'sub/part.crv': 'Text[^n]\n\n[^n]: [link][k] ![pic][p]\n\n[k]: doc.crv "Title"\n\n[p]: pic.png\n',
      'sub/doc.crv': 'x\n',
      'sub/pic.png': 'pic',
    });
    expect(read('a.md')).toContain('Text[^n]\n\n[own](other.html)\n\n[^n]: [link](/sub/doc.md "Title") ![pic](/assets/pic.png)\n');
    expect(report.concepts.flatMap((c) => [...c.unresolvedLinks, ...c.assetsMissing])).toEqual([]);
  });

  it.each([
    ['before', '{{ b.crv }}\n\n{{ c.crv }}\n'],
    ['after', '{{ c.crv }}\n\n{{ b.crv }}\n'],
  ])('leaves a reference without a definition as text %s a file that defines its key', (_, a) => {
    const { read } = exported({
      'a.crv': a,
      'b.crv': 'Test[^x] and [t][k]\n',
      'c.crv': 'Other[^X] and [u][k]\n\n[^X]: Note\n\n[k]: https://c.d/e\n',
    });
    expect(read('a.md')).toContain(read('b.md').split('---\n')[2].trim());
    expect(read('a.md')).toContain('Other[^X-2] and [u](https://c.d/e)');
    expect(read('a.md')).toContain('[^X-2]: Note');
  });

  it('finds a file with a colon in its name from an included file', () => {
    const { read, report } = exported({
      'a.crv': '{{ sub/part.crv }}\n',
      'sub/part.crv': '[r](../isbn:ref.crv) ![p](../fig:1.png)\n',
      'isbn:ref.crv': 'x\n',
      'fig:1.png': 'pic',
    });
    expect(read('a.md')).toContain('[r](/isbn:ref.md) ![p](/assets/fig:1.png)');
    expect(report.concepts.flatMap((c) => c.assetsMissing)).toEqual([]);
  });

  it('reads the caption of a code include in the including file, once', () => {
    const files = {
      'a.crv': '{{ sub/code.txt @code }}\n^ [doc](doc.crv) [gone](gone.crv)\n',
      'sub/code.txt': 'code\n',
      'doc.crv': 'x\n',
      'sub/doc.crv': 'y\n',
    };
    const { read, report } = exported(files);
    expect(read('a.md')).toContain('[doc](/doc.md)');
    expect(report.concepts[0].unresolvedLinks).toEqual(['gone.crv']);
    const table = exported({ ...files, 'a.crv': '{{ sub/data.csv }}\n^ [doc](doc.crv)\n', 'sub/data.csv': 'a,b\n1,2\n' });
    expect(table.read('a.md')).toContain('[doc](/doc.md)');
    expect(exported(files, { strict: true }).read('a.md').match(/\[doc\]/g)).toHaveLength(1);
  });

  it('keeps the caption of an include whose selected lines do not exist', () => {
    const { read, report } = exported({ 'a.crv': '{{ b.crv @code @lines:10-11 }}\n^ hello\n', 'b.crv': 'x\n' });
    expect(read('a.md')).toContain('hello');
    expect(report.concepts[0].losses.map((l) => l.code)).toContain('include-unresolved');
  });

  it('leaves out definitions that the selected part of a file does not use', () => {
    const { read, report } = exported({
      'a.crv': '{{ sub/part.crv#A }}\n',
      'sub/part.crv':
        '= A\n\nText[^a] [l][k]\n\n= B\n\nX[^b]\n\n[^a]: Note a[^c]\n\n[^b]: Note b[^d] ![p](none.png)\n\n[^c]: Note c\n\n[^d]: Note d\n\n[k]: https://x.y/z\n\n[m]: gone.crv\n',
    });
    expect(read('a.md')).toContain('Text[^a] [l](https://x.y/z)\n\n[^a]: Note a[^c]\n[^c]: Note c\n');
    expect(read('a.md')).not.toMatch(/Note [bd]/);
    expect([report.concepts[0].unresolvedLinks, report.concepts[0].assetsMissing]).toEqual([[], []]);
  });

  it('resolves an escaped slash as the included file does on its own', () => {
    const { read } = exported({
      'a.crv': '{{ sub/part.crv }}\n',
      'sub/part.crv': '[x](a%2Fb/../doc.crv)\n',
      'sub/doc.crv': 'x\n',
      'sub/a/doc.crv': 'y\n',
    });
    expect(read('sub/part.md')).toContain('[x](/sub/a/doc.md)');
    expect(read('a.md')).toContain('[x](/sub/a/doc.md)');
  });

  it('keeps footnotes apart whose keys GFM takes for one', () => {
    const { read } = exported({ 'a.crv': 'A[^straße]\n\n[^straße]: One\n\n{{ b.crv }}\n', 'b.crv': 'B[^STRASSE]\n\n[^STRASSE]: Two\n' });
    expect(read('a.md')).toContain('B[^STRASSE-2]\n');
  });

  it('keeps footnotes apart whose keys differ only in case', () => {
    const { read } = exported({ 'a.crv': 'A[^A]\n\n[^A]: One\n\n{{ b.crv }}\n', 'b.crv': 'B[^a]\n\n[^a]: Two\n' });
    expect(read('a.md')).toContain('A[^A]\n\nB[^a-2]\n');
  });

  it('does not expand a file that is not UTF-8', () => {
    const { src, out } = writeTree({ 'a.crv': '{{ part.crv }}\n' });
    writeFileSync(join(src, 'part.crv'), Buffer.from([0x61, 0xff, 0x62]));
    expect(exportBundle(src, out).concepts[0].losses.map((l) => l.code)).toEqual(['include-unresolved']);
  });

  it('expands 1,000 includes of a document and reports each further one', () => {
    const { report, read } = exported({ 'a.crv': '{{ part.crv }}\n\n'.repeat(1101), 'part.crv': 'Part\n' });
    expect(read('a.md').match(/^Part$/gm)).toHaveLength(1000);
    expect(read('a.md').match(/^\{\{ part\.crv \}\}$/gm)).toHaveLength(101);
    expect(report.concepts[0].losses.map((l) => l.code)).toEqual(Array(101).fill('include-unresolved'));
  });

  it('drops TOML front matter of an included file but not of a code sample', () => {
    const part = '+++\ntype = "part"\n+++\n= Title\n';
    const { read } = exported({ 'a.crv': '{{ part.crv }}\n\n{{ part.crv @code }}\n', 'part.crv': part });
    expect(read('a.md')).toBe(`---\ntype: document\n---\n\n# Title\n\n\`\`\`\n${part}\`\`\`\n`);
  });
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
