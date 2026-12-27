import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exportBundle } from './bundle.js';
import { splitFrontMatter } from './frontmatter.js';
import { importBundle } from './import.js';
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

describe('sources the generated files would overwrite', () => {
  it.each(['index', 'log'])('refuses %s.crv before it writes a file', (name) => {
    const { src, out } = writeTree({ [`${name}.crv`]: '= Saved\n', 'a.crv': 'x\n' });
    expect(() => exportBundle(src, out)).toThrow(`${name}.crv: the export generates ${name}.md itself; rename the source file`);
    expect(existsSync(out)).toBe(false);
  });

  it('keeps an index in a subdirectory', () => {
    expect(exported({ 'sub/index.crv': '= Saved\n' }).read('sub/index.md')).toContain('# Saved');
  });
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

describe('malformed front matter', () => {
  const bad = '---\ntype: [\n---\n\n[x](gone.md)\n';
  const message = 'invalid yaml front matter: unexpected end of the stream within a flow collection';

  it('is an issue of its file, and the other files are still checked', () => {
    const { src } = writeTree({ 'index.md': '', 'log.md': '', 'a.md': '---\ntype: x\n---\n', 'b.md': bad, 'c.md': 'x\n' });
    const issues = validateBundle(src).issues.map((i) => [i.file, i.code]);
    expect(issues).toEqual([['b.md', 'invalid-frontmatter'], ['b.md', 'dangling-link'], ['c.md', 'missing-type']]);
    expect(validateBundle(src).issues[0].message).toContain(message);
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
