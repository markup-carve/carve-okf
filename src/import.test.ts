import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as carve from '@markup-carve/carve';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importBundle } from './import.js';

vi.mock('@markup-carve/carve', async (original) => {
  const engine = await original<typeof carve>();
  return { ...engine, writeWithDiagnostics: vi.fn(engine.writeWithDiagnostics) };
});

let base: string;
let okfDir: string;
let outDir: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'carve-okf-import-'));
  okfDir = join(base, 'okf');
  outDir = join(base, 'crv');
  mkdirSync(okfDir, { recursive: true });
  writeFileSync(
    join(okfDir, 'guide.md'),
    '---\ntype: guide\ntitle: Guide\n---\n\n# Guide\n\nText with *italic* and see [terms](/glossary.md).\n',
    'utf8',
  );
  writeFileSync(join(okfDir, 'glossary.md'), '---\ntype: document\n---\n\n# Glossary\n', 'utf8');
  writeFileSync(join(okfDir, 'index.md'), '---\ntype: index\n---\n\n# Index\n', 'utf8');
  writeFileSync(join(okfDir, 'log.md'), '---\ntype: log\n---\n\n# Log\n', 'utf8');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('importBundle', () => {
  it('skips reserved index.md and log.md by default', () => {
    const report = importBundle(okfDir, outDir);
    const written = readdirSync(outDir).sort();
    expect(written).toEqual(['glossary.crv', 'guide.crv']);
    expect(report.concepts.map((c) => c.slug).sort()).toEqual(['glossary', 'guide']);
  });

  it('includes reserved files when asked', () => {
    importBundle(okfDir, outDir, { includeReserved: true });
    expect(readdirSync(outDir).sort()).toEqual(['glossary.crv', 'guide.crv', 'index.crv', 'log.crv']);
  });

  it('migrates the Markdown body to Carve and preserves front matter', () => {
    importBundle(okfDir, outDir);
    const out = readFileSync(join(outDir, 'guide.crv'), 'utf8');
    expect(out).toContain('type: guide');
    // Markdown *italic* (emphasis) becomes Carve /italic/.
    expect(out).toContain('/italic/');
  });

  // The 0.2 writer spells YAML frontmatter with a bare `---` (C2-W-052); 0.1 wrote `---yaml`.
  it('writes the front matter opener the Carve formatter writes', () => {
    importBundle(okfDir, outDir);
    const out = readFileSync(join(outDir, 'guide.crv'), 'utf8');
    expect(out.startsWith('---\ntype: guide\n')).toBe(true);
  });

  it('rewrites an OKF .md link back to a .crv link', () => {
    importBundle(okfDir, outDir);
    const out = readFileSync(join(outDir, 'guide.crv'), 'utf8');
    expect(out).toContain('[terms](glossary.crv)');
  });

  it('writes a document a second time only when a destination changed', () => {
    const body = '# Guide\n\n[web](https://example.org/) ![gone](gone.png) `code`\n\n[r]: https://example.org/\n';
    writeFileSync(join(okfDir, 'guide.md'), body, 'utf8');
    const write = vi.mocked(carve.writeWithDiagnostics).mockClear();
    importBundle(okfDir, outDir);
    expect(write).not.toHaveBeenCalled();
    expect(readFileSync(join(outDir, 'guide.crv'), 'utf8')).toBe(body.replace('#', '='));
    writeFileSync(join(okfDir, 'guide.md'), '[terms][r]\n\n[r]: glossary.md\n', 'utf8');
    importBundle(okfDir, outDir);
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('importBundle Markdown migration', () => {
  it('turns a GitHub alert into an admonition and an HTML comment into a Carve comment', () => {
    writeFileSync(
      join(okfDir, 'notes.md'),
      '---\ntype: guide\n---\n\n> [!NOTE]\n> Check the keys.\n\n<!-- draft -->\n\nDone.\n',
      'utf8',
    );
    importBundle(okfDir, outDir);
    const out = readFileSync(join(outDir, 'notes.crv'), 'utf8');
    expect(out).toBe('---\ntype: guide\n---\n\n::: note\nCheck the keys.\n:::\n%% draft\n\nDone.\n');
  });
});
