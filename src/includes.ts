import { realpathSync } from 'node:fs';
import { posix } from 'node:path';
import type { DocumentNode, IncludeResolver } from '@markup-carve/carve';
import { fileSystemResolver } from '@markup-carve/carve/node';
import { encodePath, isExternal, splitDestination } from './destinations.js';
import { withDashedToml } from './frontmatter.js';
import { childLists, type Tree } from './profile.js';

/** Reads included files below `root`, where TOML front matter counts as front matter, as it does in an entry file. */
export function includeResolver(root: string): IncludeResolver {
  const read = fileSystemResolver(realpathSync(root));
  return (request) => {
    const answer = read(request);
    if (!('text' in answer) || request.options.code !== undefined) return answer;
    try {
      const source = typeof answer.text === 'string' ? answer.text : new TextDecoder('utf-8', { fatal: true }).decode(answer.text);
      return { ...answer, text: withDashedToml(source) };
    } catch {
      return { error: 'non-text' };
    }
  };
}

/** `href` as the including file has to write it to name the same file; `prefix` leads from there to the included file. */
function rebase(href: string, prefix: string): string {
  if (!prefix || !href || isExternal(href) || /^[#?/]/.test(href)) return href;
  const { path, suffix } = splitDestination(href);
  return `${posix.join(/[%#?]/.test(prefix) ? encodePath(prefix) : prefix, path)}${suffix}`;
}

const DEFINITIONS = new Set(['footnote', 'link_reference_definition']);
const REFERENCES = new Set(['footnote_ref', 'link', 'image']);

const isExpanded = (node: Tree): boolean => node.type === 'include' && typeof node.file === 'string';

const scopedKey = (node: Tree): string => `${node.namespace} ${node.key}`;

/**
 * Makes an expanded tree read as one file, in place. Carve looks up relative destinations, footnotes
 * and reference definitions per source file, but the Markdown is a single one, so destinations become
 * relative to `dir`, a key that an earlier file has taken gets a number, and included footnotes move to
 * the document level, where the writer collects them.
 */
export function mergeIncludes(tree: DocumentNode, dir: string): void {
  const root = tree as unknown as Tree;
  const taken = new Map<string, number>();
  const notes: Tree[] = [];
  const definitions = new Map<string, Tree>();
  // GFM compares footnote labels without case.
  const free = (node: Tree): string => {
    const wanted = scopedKey(node).toLowerCase();
    let count = taken.get(wanted) ?? 0;
    let key = node.key as string;
    while (taken.has(`${node.namespace} ${key}`.toLowerCase())) key = `${node.key}-${(count += 1) + 1}`;
    taken.set(wanted, count);
    if (key !== node.key) taken.set(`${node.namespace} ${key}`.toLowerCase(), 0);
    return key;
  };
  const mergeFile = (file: Tree, prefix: string, outer: Map<string, string>): void => {
    // A file sees the definitions of the files that include it.
    const keys = new Map(outer);
    const own = new Set<string>();
    const keyed: Tree[] = [];
    const included: Tree[] = [];
    const walk = (node: Tree): void => {
      if (DEFINITIONS.has(node.type) || REFERENCES.has(node.type)) {
        if (typeof node.key === 'string') keyed.push(node);
        if (typeof node.href === 'string') node.href = rebase(node.href, prefix);
        if (typeof node.src === 'string') node.src = rebase(node.src, prefix);
      }
      for (const [field, list] of childLists(node)) {
        for (const child of list) (isExpanded(child) ? included.push(child) : walk(child));
        if (file !== root && list.some((child) => child.type === 'footnote')) {
          notes.push(...list.filter((child) => child.type === 'footnote'));
          node[field] = list.filter((child) => child.type !== 'footnote');
        }
      }
    };
    walk(file);
    for (const node of keyed) {
      if (!DEFINITIONS.has(node.type) || own.has(scopedKey(node))) continue;
      own.add(scopedKey(node));
      const key = free(node);
      keys.set(scopedKey(node), key);
      definitions.set(`${node.namespace} ${key}`, node);
    }
    for (const node of keyed) {
      node.key = keys.get(scopedKey(node)) ?? node.key;
      // The definition may stand in another folder than the reference.
      const field = node.type === 'image' ? 'src' : 'href';
      if (REFERENCES.has(node.type) && node[field] !== undefined) node[field] = definitions.get(scopedKey(node))?.href ?? node[field];
    }
    for (const node of included) mergeFile(node, posix.relative(dir, posix.dirname(node.file as string)), keys);
  };
  mergeFile(root, '', new Map());
  (root.children as Tree[]).push(...notes);
}
