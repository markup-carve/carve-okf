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

function headings(node: Tree, included = true): Tree[] {
  if (node.type === 'heading') return [node];
  if (node.type === 'include' && !included) return [];
  return childLists(node).flatMap(([, list]) => list.flatMap((child) => headings(child, included)));
}

function headingId(heading: Tree): string | undefined {
  return (heading.attrs as { id?: string } | undefined)?.id ?? (heading.generatedId as string | undefined);
}

/** The Carve ids of the headings of a parsed tree, in document order, with or without those of included files. */
export function treeHeadingIds(tree: DocumentNode, included = true): string[] {
  return headings(tree as unknown as Tree, included).flatMap((heading) => headingId(heading) ?? []);
}

/** The anchors the writer links to, by heading id, when a document holds only these headings. */
function writtenAnchors(tree: DocumentNode, nodes: Tree[]): Map<string, string> {
  const ids = [...new Set(nodes.flatMap((heading) => headingId(heading) ?? []))];
  const links = ids.map((id) => ({
    type: 'paragraph',
    children: [{ type: 'link', href: `#${id}`, children: [{ type: 'text', value: 'x' }] }],
  }));
  const written = toMarkdown({ type: 'document', astVersion: tree.astVersion, children: [...links, ...nodes] } as unknown as DocumentNode);
  const lines = written.output.split('\n').filter(Boolean);
  return new Map(ids.map((id, i) => [id, lines[i].slice('[x](#'.length, -1)]));
}

// The writer numbers equal headings only; GFM also skips a number that the text of another heading gives.
function numberedAnchors(tree: DocumentNode, nodes: Tree[]): Map<string, string> {
  const anchors = new Map<string, string>();
  const used = new Map<string, number>();
  for (const heading of nodes) {
    // On its own the heading would get another generated id, so it is pinned.
    const pinned = { ...heading, attrs: { ...(heading.attrs as object | undefined), id: headingId(heading) } };
    for (const [id, slug] of writtenAnchors(tree, [pinned])) {
      let anchor = slug;
      let count = used.get(slug) ?? 0;
      while (used.has(anchor)) anchor = `${slug}-${(count += 1)}`;
      used.set(anchor, 0);
      used.set(slug, count);
      if (!anchors.has(id)) anchors.set(id, anchor);
    }
  }
  return anchors;
}

/** The Markdown anchor of each heading by its Carve id in NFC, read from the links the writer makes to them. */
export function markdownAnchors(tree: DocumentNode): Map<string, string> {
  const nodes = headings(tree as unknown as Tree);
  let anchors = writtenAnchors(tree, nodes);
  if (new Set(anchors.values()).size < anchors.size) anchors = numberedAnchors(tree, nodes);
  return new Map([...anchors].map(([id, anchor]) => [id.normalize('NFC'), anchor]));
}
