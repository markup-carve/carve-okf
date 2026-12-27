import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exportBundle, type ExportOptions } from './bundle.js';
import { copyAssets, createAssetRegistry } from './assets.js';
import { rewriteLinks } from './links.js';
import { buildHeadingIndex } from './headings.js';

const bases: string[] = [];

function tempDir(): string {
  const base = mkdtempSync(join(tmpdir(), 'carve-okf-dest-'));
  bases.push(base);
  return base;
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
}

function exported(files: Record<string, string>, opts: ExportOptions = {}) {
  const base = tempDir();
  writeTree(join(base, 'in'), files);
  const out = join(base, 'out');
  const report = exportBundle(join(base, 'in'), out, opts);
  const body = (name: string) => readFileSync(join(out, name), 'utf8').replace(/^---\n[\s\S]*?\n---\n\n/, '');
  const concept = (slug: string) => report.concepts.find((c) => c.slug === slug)!;
  return { out, body, concept };
}

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

describe('export leaves literal code alone', () => {
  const code = '`[B](b.crv)`\n\n```text\n![Pic](pic.png) </#B> [B](b.crv)\n```\n';

  it('rewrites no link, image or reference inside code', () => {
    const { body, concept, out } = exported({ 'a.crv': code, 'b.crv': '= B\n', 'pic.png': 'P' });
    expect(body('a.md')).toBe(code);
    expect(concept('a').assetsCopied).toEqual([]);
    expect(existsSync(join(out, 'assets'))).toBe(false);
  });

  it('keeps an escaped heading reference as text', () => {
    expect(exported({ 'a.crv': 'A \\</#x>.\n' }).body('a.md')).not.toContain('](');
  });

  it('skips code in the Markdown text functions', () => {
    const md = 'é `[B](b.crv)` [B](b.crv) `</#B>`\n\n    ![Pic](pic.png)\n\n![Pic](pic.png)\n';
    const linked = rewriteLinks(md, { dir: '', crvToSlug: new Map([['b.crv', 'b']]) });
    expect(linked.markdown).toBe('é `[B](b.crv)` [B](/b.md) `</#B>`\n\n    ![Pic](pic.png)\n\n![Pic](pic.png)\n');
    const base = tempDir();
    writeFileSync(join(base, 'pic.png'), 'P');
    const placed = copyAssets(md, base, join(base, 'out'), createAssetRegistry());
    expect(placed.markdown).toBe('é `[B](b.crv)` [B](b.crv) `</#B>`\n\n    ![Pic](pic.png)\n\n![Pic](/assets/pic.png)\n');
  });
});

describe('export resolves file names a URL has to encode', () => {
  it('encodes concept paths in the index and in links', () => {
    const { body } = exported({
      'my guide.crv': 'x\n',
      'A#B.crv': 'x\n',
      'a(b).crv': 'x\n',
      '100%.crv': 'x\n',
      'z.crv': '[1](my%20guide.crv#f) [2](A%23B.crv) [3](a(b).crv "T") [4](100%.crv) [5][r]\n\n[r]: my%20guide.crv\n',
    });
    expect(body('index.md')).toBe(
      '# Index\n\n- [100%](/100%25.md)\n- [A#B](/A%23B.md)\n- [a(b)](/a%28b%29.md)\n- [my guide](/my%20guide.md)\n- [z](/z.md)\n',
    );
    expect(body('z.md')).toBe(
      '[1](/my%20guide.md#f) [2](/A%23B.md) [3](/a%28b%29.md "T") [4](/100%25.md) [5](/my%20guide.md)\n',
    );
  });

  it('reports a missing target with parentheses and ignores an external one', () => {
    const { concept } = exported({ 'a.crv': '[x](no(b).crv) [y](https://example.org/a.crv)\n' });
    expect(concept('a').unresolvedLinks).toEqual(['no(b).crv']);
  });

  it('copies images named with a fragment, parentheses or an encoded space', () => {
    const { body, concept } = exported({
      'a.crv': '![1](d.svg#triangle) ![2](a(b).png) ![3](c%20d.png) ![4](gone.png#x) ![5][p]\n\n[p]: d.svg\n',
      'd.svg': 'D',
      'a(b).png': 'AB',
      'c d.png': 'CD',
    });
    expect(body('a.md')).toBe(
      '![1](/assets/d.svg#triangle) ![2](/assets/a%28b%29.png) ![3](/assets/c%20d.png) ![4](gone.png#x) ![5](/assets/d.svg)\n',
    );
    expect(concept('a').assetsCopied).toEqual(['assets/d.svg', 'assets/a(b).png', 'assets/c d.png']);
    expect(concept('a').assetsMissing).toEqual(['gone.png#x']);
  });

  it('reads the same names in the Markdown text functions', () => {
    const ctx = { dir: '', crvToSlug: new Map([['a(b).crv', 'a(b)'], ['my file.crv', 'my file']]) };
    const r = rewriteLinks('[x](a\\(b\\).crv) [y](my%20file.crv#z) [z](https://x.y/q.crv)', ctx);
    expect(r).toEqual({ markdown: '[x](/a%28b%29.md) [y](/my%20file.md#z) [z](https://x.y/q.crv)', unresolved: [] });
  });
});

describe('cross-document heading links', () => {
  it('uses the anchor the heading has in the Markdown', () => {
    const { body } = exported({
      'a.crv': 'See </#pin>, </#Intro-2> and [x](b.crv#Intro-2 "T").\n',
      'b.crv': '{#pin}\n= Introduction\n\n= Intro\n\n> = Intro\n',
    });
    expect(body('a.md')).toBe('See [pin](/b.md#introduction), [Intro-2](/b.md#intro-1) and [x](/b.md#intro-1 "T").\n');
  });

  it('compares ids in NFC', () => {
    const { body } = exported({ 'a.crv': 'See </#cafe\u0301>.\n', 'b.crv': '= caf\u00e9\n' });
    expect(body('a.md')).toContain('](/b.md#caf\u00e9)');
    const headingIndex = buildHeadingIndex([{ slug: 'b', ids: ['caf\u00e9'] }]);
    expect(rewriteLinks('</#cafe\u0301>', { dir: '', crvToSlug: new Map(), headingIndex }).markdown).toBe('[caf\u00e9](/b.md#caf\u00e9)');
  });

  it('writes a reference inside a link as text', () => {
    expect(exported({ 'a.crv': '[k </#q> l](u.html)\n' }).body('a.md')).toBe('[k q l](u.html)\n');
  });
});

describe('asset names', () => {
  it('assigns same-named files in linear time', () => {
    const n = 400;
    const base = tempDir();
    writeTree(base, Object.fromEntries(Array.from({ length: n }, (_, i) => [`${i}/photo.jpg`, `${i}`])));
    const registry = createAssetRegistry();
    let checks = 0;
    const has = registry.usedNames.has.bind(registry.usedNames);
    registry.usedNames.has = (name) => {
      checks += 1;
      return has(name);
    };
    const md = Array.from({ length: n }, (_, i) => `![img](${i}/photo.jpg)`).join('\n');
    const { copied } = copyAssets(md, base, join(base, 'out'), registry);
    expect(new Set(copied).size).toBe(n);
    expect(copied[n - 1]).toBe(`assets/photo-${n - 1}.jpg`);
    expect(checks).toBeLessThan(3 * n);
  });
});
