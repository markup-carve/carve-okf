import { render, type DocumentNode } from '@markup-carve/carve';
import { toMarkdown } from '@markup-carve/carve/export';
import { childLists, type Tree } from './profile.js';

// Carve wraps each heading in a `<section id="...">`; the id is Carve's
// canonical heading anchor (case-preserved, punctuation stripped, spaces to
// hyphens). This reads those ids straight from the engine rather than
// reimplementing the slug algorithm.
const SECTION_ID_RE = /<section id="([^"]+)">/g;

/**
 * Extract the set of heading anchor ids Carve assigns to a document body.
 *
 * @param body Carve source (front matter already removed).
 */
export function headingIds(body: string): string[] {
  const html = render(body);
  const ids: string[] = [];
  for (const m of html.matchAll(SECTION_ID_RE)) ids.push(m[1]);
  return ids;
}

/**
 * A bundle-wide index from a heading id to the concept slug that defines it.
 * Carve compares heading references against ids exactly, once both are in NFC, so
 * the key is the id in NFC; the first definer wins on a collision.
 */
export type HeadingIndex = Map<string, { slug: string; id: string }>;

export function buildHeadingIndex(entries: { slug: string; ids: string[] }[]): HeadingIndex {
  const index: HeadingIndex = new Map();
  for (const { slug, ids } of entries) {
    for (const id of ids) {
      const key = id.normalize('NFC');
      if (!index.has(key)) index.set(key, { slug, id });
    }
  }
  return index;
}

function headings(node: Tree): Tree[] {
  if (node.type === 'heading') return [node];
  return childLists(node).flatMap(([, list]) => list.flatMap(headings));
}

function headingId(heading: Tree): string | undefined {
  return (heading.attrs as { id?: string } | undefined)?.id ?? (heading.generatedId as string | undefined);
}

/** The Carve ids of the headings of a parsed tree, in document order. */
export function treeHeadingIds(tree: DocumentNode): string[] {
  return headings(tree as unknown as Tree).flatMap((heading) => headingId(heading) ?? []);
}

/** The Markdown anchor of each heading by its Carve id in NFC, read from the links the writer makes to them. */
export function markdownAnchors(tree: DocumentNode): Map<string, string> {
  const nodes = headings(tree as unknown as Tree);
  const ids = [...new Set(nodes.flatMap((heading) => headingId(heading) ?? []))];
  const links = ids.map((id) => ({
    type: 'paragraph',
    children: [{ type: 'link', href: `#${id}`, children: [{ type: 'text', value: 'x' }] }],
  }));
  const written = toMarkdown({ type: 'document', astVersion: tree.astVersion, children: [...links, ...nodes] } as unknown as DocumentNode);
  const lines = written.output.split('\n').filter(Boolean);
  const taken = new Set<string>();
  return new Map(
    ids.map((id, i) => {
      let anchor = lines[i].slice('[x](#'.length, -1);
      // The writer counts equal headings only; GFM also skips a numbered anchor that another heading has.
      while (taken.has(anchor)) anchor = anchor.replace(/(?:-(\d+))?$/, (_, n = 0) => `-${Number(n) + 1}`);
      taken.add(anchor);
      return [id.normalize('NFC'), anchor];
    }),
  );
}
