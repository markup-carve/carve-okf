import { posix } from 'node:path';
import type { DocumentNode } from '@markup-carve/carve';
import { importDocument, ImportInputError } from '@markup-carve/carve/import';
import type { HeadingIndex } from './headings.js';
import {
  DEST,
  destinationPath,
  encodePath,
  isExternal,
  replaceOutsideCode,
  resolveDestination,
  splitDestination,
  unescapeDestination,
} from './destinations.js';
import { childLists, type Tree } from './profile.js';

export interface LinkRewriteResult {
  markdown: string;
  /** Internal `.crv` link targets that no source file in the bundle provides. */
  unresolved: string[];
}

export interface LinkContext {
  /** Bundle-relative POSIX path of the referring file's directory (e.g. `guide`). */
  dir: string;
  /** Map from bundle-relative `.crv` path to output slug. */
  crvToSlug: Map<string, string>;
  /** Bundle-wide heading id -> defining slug index, for cross-file anchors. */
  headingIndex?: HeadingIndex;
  /** The referring concept's own slug, to tell same-file from cross-file anchors. */
  slug?: string;
}

// A Markdown inline link or image destination with an optional `"title"`.
const LINK_RE = new RegExp(`(!?)\\]\\((${DEST})(\\s+"[^"]*")?\\)`, 'g');
// A literal heading cross-reference the Markdown renderer left in the text
// because it could not resolve it within this document, e.g. `</#section-id>`.
const HEADING_REF_RE = /(?<!\\)<\/#([^>\s]+)>/g;

/** Resolve a link target relative to a bundle directory, as a POSIX bundle path. */
function resolveTarget(dir: string, href: string): string {
  const joined = dir ? posix.join(dir, href) : href;
  return posix.normalize(joined);
}

/** Like `resolveTarget`, with a leading slash read as the bundle root. */
export function resolveBundlePath(dir: string, href: string): string {
  return href.startsWith('/') ? posix.normalize(href.slice(1)) : resolveTarget(dir, href);
}

type LinkTarget = { slug: string; suffix: string } | 'unresolved' | null;

/** The concept an internal `.crv` destination names; null for any other destination. */
function linkTarget(href: string, ctx: LinkContext): LinkTarget {
  if (isExternal(href)) return null;
  const hit = resolveDestination(href, (path) => ctx.crvToSlug.get(resolveTarget(ctx.dir, path)));
  if (hit) return { slug: hit.found, suffix: hit.suffix };
  return destinationPath(href).endsWith('.crv') ? 'unresolved' : null;
}

export interface TreeLinkContext extends LinkContext {
  /** The anchor a heading of another concept has in its Markdown, by Carve id. */
  anchor(slug: string, id: string): string | undefined;
}

function rewriteReference(node: Tree, inLink: boolean, ctx: TreeLinkContext): void {
  const id = node.key as string;
  const hit = ctx.headingIndex?.get(id.normalize('NFC'));
  const text = { type: 'text', value: id };
  delete node.key;
  delete node.namespace;
  delete node.display;
  if (inLink) {
    Object.assign(node, text);
    return;
  }
  const cross = hit && hit.slug !== ctx.slug;
  const href = cross ? `/${encodePath(hit.slug)}.md#${ctx.anchor(hit.slug, id) ?? hit.id}` : `#${id}`;
  Object.assign(node, { type: 'link', href, children: [text] });
}

/** {@link rewriteLinks} on the tree, in place, with Markdown anchors for heading fragments; returns the unresolved targets. */
export function rewriteTreeLinks(tree: DocumentNode, ctx: TreeLinkContext): string[] {
  const unresolved: string[] = [];
  const rewrite = (node: Tree, field: 'href' | 'src'): void => {
    const href = node[field];
    const target = typeof href === 'string' ? linkTarget(href, ctx) : null;
    if (target === 'unresolved') unresolved.push(splitDestination(href as string).path);
    if (target === null || target === 'unresolved') return;
    const { slug, suffix } = target;
    const anchor = suffix.startsWith('#') ? ctx.anchor(slug, destinationPath(suffix.slice(1))) : undefined;
    node[field] = `/${encodePath(slug)}.md${anchor === undefined ? suffix : `#${anchor}`}`;
  };
  const walk = (node: Tree, inLink: boolean): void => {
    // A link with a key is written with the destination of its definition.
    if (node.type === 'link_reference_definition' || (node.type === 'link' && !node.key)) rewrite(node, 'href');
    else if (node.type === 'image' && !node.key) rewrite(node, 'src');
    else if (node.type === 'xref' && node.namespace === 'heading' && node.href === undefined) rewriteReference(node, inLink, ctx);
    for (const [, list] of childLists(node)) for (const child of list) walk(child, inLink || node.type === 'link');
  };
  walk(tree as unknown as Tree, false);
  return unresolved;
}

/**
 * Rewrite internal links for the OKF bundle.
 *
 * `.crv` links (nested, dot-relative, and titled forms) become root-relative
 * `/path.md` links via the bundle's path-to-slug map, resolved relative to the
 * referring file. A `</#id>` heading reference that names a heading in another
 * bundle file becomes a cross-file `[id](/other.md#id)` link; one that resolves
 * nowhere is downgraded to a same-document `#id` anchor. Targets not in the map
 * are left untouched and reported. Code and raw HTML stay as they are.
 */
export function rewriteLinks(markdown: string, ctx: LinkContext): LinkRewriteResult {
  const unresolved: string[] = [];
  let out = replaceOutsideCode(markdown, LINK_RE, (whole, bang, dest, title = '') => {
    const href = unescapeDestination(dest);
    const target = linkTarget(href, ctx);
    if (target === 'unresolved') unresolved.push(splitDestination(href).path);
    if (target === null || target === 'unresolved') return whole;
    return `${bang}](/${encodePath(target.slug)}.md${target.suffix}${title})`;
  });
  out = replaceOutsideCode(out, HEADING_REF_RE, (_whole, id) => {
    const hit = ctx.headingIndex?.get(id.normalize('NFC'));
    if (hit && hit.slug !== ctx.slug) return `[${hit.id}](/${encodePath(hit.slug)}.md#${hit.id})`;
    return `[${id}](#${id})`;
  });
  return { markdown: out, unresolved };
}

/** The bundle file a `.md` destination names, rooted or relative to `dir`; null for any other destination. */
function markdownTarget(href: string, mdPaths: Set<string>, dir: string): { target: string; suffix: string } | 'unresolved' | null {
  if (isExternal(href)) return null;
  const hit = resolveDestination(href, (path) => {
    const target = resolveBundlePath(dir, path);
    return mdPaths.has(target) ? target : undefined;
  });
  if (hit) return { target: hit.found, suffix: hit.suffix };
  return destinationPath(href).endsWith('.md') ? 'unresolved' : null;
}

/** How a report names a `.md` destination: without its leading slash and its fragment. */
function reportedPath(href: string): string {
  return splitDestination(href).path.replace(/^\//, '');
}

// Carve cross-references are relative to the referring file, so a link
// round-trips to a bare `foo.crv` at the root and a relative `../foo.crv`
// across directories, regardless of the OKF link's rooted or relative form.
function carveReference(target: string, dir: string): string {
  return encodePath(posix.relative(dir, `${target.slice(0, -'.md'.length)}.crv`));
}

/** Calls `visit` for each link, image and definition; `own` is false where the destination repeats that of a definition. */
function eachDestination(node: Tree, visit: (node: Tree, field: 'href' | 'src', own: boolean) => void): void {
  if (node.type === 'link_reference_definition') visit(node, 'href', true);
  else if (node.type === 'link') visit(node, 'href', !node.key);
  else if (node.type === 'image') visit(node, 'src', !node.key);
  for (const [, list] of childLists(node)) for (const child of list) eachDestination(child, visit);
}

/** A changed destination of an imported tree. */
export interface DestinationEdit {
  from: string;
  to: string;
}

const SOURCE_DEST_RE = new RegExp(`(\\]\\(|^\\[(?!\\^)[^\\]\\n]*\\]: )(${DEST})(?=[\\s)]|$)`, 'gm');

function holdsLinkText(node: Tree): boolean {
  return (
    Object.values(node).some((value) => typeof value === 'string' && value.includes('](')) ||
    childLists(node).some(([, list]) => list.some(holdsLinkText))
  );
}

/** Makes the edits in the source, which is faster than writing the tree again; null when the text is ambiguous. */
export function patchDestinations(source: string, tree: DocumentNode, edits: DestinationEdit[]): string | null {
  if (!edits.length) return source;
  if (edits.some(({ from }) => from.includes('(')) || holdsLinkText(tree as unknown as Tree)) return null;
  const targets = new Map(edits.map(({ from, to }) => [from, to]));
  let count = 0;
  const patched = source.replace(SOURCE_DEST_RE, (whole, open: string, dest: string) => {
    const to = targets.get(unescapeDestination(dest));
    if (to === undefined) return whole;
    count += 1;
    return open + to;
  });
  return count === edits.length ? patched : null;
}

/** {@link rewriteLinksToCarve} on an imported tree, in place; adds each change to `edits` and returns the unresolved targets. */
export function rewriteTreeLinksToCarve(
  tree: DocumentNode,
  mdPaths: Set<string>,
  dir: string,
  headingId: (file: string, anchor: string) => string | undefined,
  edits: DestinationEdit[],
): string[] {
  const unresolved: string[] = [];
  eachDestination(tree as unknown as Tree, (node, field, own) => {
    const href = node[field];
    const hit = typeof href === 'string' ? markdownTarget(href, mdPaths, dir) : null;
    if (hit === 'unresolved' && own) unresolved.push(reportedPath(href as string));
    if (hit === null || hit === 'unresolved') return;
    const id = hit.suffix.startsWith('#') ? headingId(hit.target, destinationPath(hit.suffix.slice(1))) : undefined;
    node[field] = `${carveReference(hit.target, dir)}${id === undefined ? hit.suffix : `#${id}`}`;
    if (own) edits.push({ from: href as string, to: node[field] as string });
  });
  return unresolved;
}

// Every place a destination can stand in Markdown source, and some where none does.
const POSSIBLE_DEST_RE = new RegExp(`\\](?:\\(|:)([\\s>]*)(${DEST})?(\\()?`, 'g');

/** The `.md` destinations that name no file of the bundle; the body is parsed only when a scan of its text finds a suspect. */
export function danglingLinks(markdown: string, mdPaths: Set<string>, dir: string): string[] {
  const isDangling = (href: string): boolean => markdownTarget(href, mdPaths, dir) === 'unresolved';
  const suspects: string[] = [];
  let unsure = false;
  for (const [, gap, dest = '', nested] of markdown.matchAll(POSSIBLE_DEST_RE)) {
    if (!nested && !gap && !/md$|md[?#>]|[%&\\]/.test(dest)) continue;
    if (isDangling(unescapeDestination(dest))) suspects.push(unescapeDestination(dest));
    else unsure ||= nested !== undefined || gap.includes('>') || /&#?\w+;/.test(dest);
  }
  if (!suspects.length && !unsure) return [];
  const dangling: string[] = [];
  try {
    eachDestination(importDocument(markdown, { from: 'gfm' }).tree as unknown as Tree, (node, field, own) => {
      const href = node[field];
      if (own && typeof href === 'string' && isDangling(href)) dangling.push(href);
    });
  } catch (error) {
    if (!(error instanceof ImportInputError)) throw error;
    dangling.push(...suspects);
  }
  return dangling.map(reportedPath);
}

/**
 * Rewrite OKF `.md` links back to Carve `.crv` links (the inverse of
 * {@link rewriteLinks}). Root-relative, bare, dot-relative and nested forms map
 * to a `.crv` reference; fragment and title are preserved. Targets not in the
 * bundle are left untouched and reported. Code and raw HTML stay as they are.
 *
 * @param mdPaths Set of bundle-relative `.md` paths present (e.g. `guide/x.md`).
 * @param dir     The referring file's bundle directory, for relative targets.
 */
export function rewriteLinksToCarve(markdown: string, mdPaths: Set<string>, dir = ''): LinkRewriteResult {
  const unresolved: string[] = [];
  const out = replaceOutsideCode(markdown, LINK_RE, (whole, bang, dest, title = '') => {
    const href = unescapeDestination(dest);
    const hit = markdownTarget(href, mdPaths, dir);
    if (hit === 'unresolved') unresolved.push(reportedPath(href));
    return hit === null || hit === 'unresolved' ? whole : `${bang}](${carveReference(hit.target, dir)}${hit.suffix}${title})`;
  });
  return { markdown: out, unresolved };
}
