import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { writeWithDiagnostics } from '@markup-carve/carve';
import { importDocument } from '@markup-carve/carve/import';
import { importBundle } from './import.js';
import { rewriteTreeLinksToCarve } from './links.js';

const onParse = vi.hoisted(() => ({ call: (): void => {} }));

vi.mock('@markup-carve/carve', async (original) => {
  const carve = await original<typeof import('@markup-carve/carve')>();
  const parse: typeof carve.parse = (...args) => {
    onParse.call();
    return carve.parse(...args);
  };
  return { ...carve, parse, writeWithDiagnostics: vi.fn(carve.writeWithDiagnostics) };
});

const bases: string[] = [];

afterEach(() => {
  vi.mocked(writeWithDiagnostics).mockClear();
  onParse.call = () => {};
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

/** The imported document, and what the writer gives for the same tree. */
function imported(body: string): { source: string; written: string; writes: number } {
  const base = mkdtempSync(join(tmpdir(), 'carve-okf-write-'));
  bases.push(base);
  mkdirSync(join(base, 'in'));
  writeFileSync(join(base, 'in/a.md'), body);
  writeFileSync(join(base, 'in/b.md'), '# B\n\n## Part two\n');
  importBundle(join(base, 'in'), join(base, 'out'));
  const writes = vi.mocked(writeWithDiagnostics).mock.calls.length;
  const { tree } = importDocument(body, { from: 'gfm' });
  rewriteTreeLinksToCarve(tree, new Set(['a.md', 'b.md']), '', (_, anchor) => (anchor === 'part-two' ? 'Part-two' : undefined));
  return { source: readFileSync(join(base, 'out/a.crv'), 'utf8'), written: `${writeWithDiagnostics(tree).source.trim()}\n`, writes };
}

describe('an imported document whose links change', () => {
  it.each([
    '[b](/b.md) and [b](b.md#part-two), not `[b](/b.md)`\n',
    'é \u{1F600} [b](/b.md)\n\n- [ ] x *[b](/b.md)* y\n\n> | a | b |\n> |---|---|\n> | [b](/b.md) | `](/b.md)` |\n',
    '[![b](b.md) [x](/b.md) \\](/b.md)](https://e.org) [![p](/p.png)](/b.md)\n',
  ])('is written once: %j', (body) => {
    const { source, written, writes } = imported(body);
    expect(source).toBe(written);
    expect(source).toContain('(b.crv)');
    expect(writes).toBe(0);
  });

  it.each([
    '[b](/b.md "](/b.md)")\n',
    '[b](/b.md "t") [b](/b.md)\n',
    '[b][r] [b](/b.md)\n\n[r]: /b.md\n',
    '[b](</b.md#a b>)\n',
    '[b](/b.md?x=(1))\n',
    '<a href="/b.md" title="t">b</a>\n\n[b](/b.md)\n',
  ])('is the same where the writer has to write it again: %j', (body) => {
    const { source, written } = imported(body);
    expect(source).toBe(written);
  });
});

it('keeps no tree of a document whose links it rewrote', () => {
  const base = mkdtempSync(join(tmpdir(), 'carve-okf-write-'));
  bases.push(base);
  mkdirSync(join(base, 'in'));
  const count = 10;
  for (let i = 0; i < count; i += 1) writeFileSync(join(base, `in/${i}.md`), `# H\n\n${'[b](/0.md#h) *x* `y`\n\n'.repeat(200)}`);
  setFlagsFromString('--expose_gc');
  const collect = runInNewContext('gc') as () => void;
  const heap: number[] = [];
  onParse.call = () => {
    collect();
    heap.push(process.memoryUsage().heapUsed);
  };
  importBundle(join(base, 'in'), join(base, 'out'));
  expect(heap.length).toBeGreaterThanOrEqual(count);
  const growth = heap.at(-1)! - heap[2];
  expect(growth).toBeLessThan(300_000);
});
