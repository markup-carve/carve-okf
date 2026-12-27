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
  const rebased = posix.join(/[%#?]/.test(prefix) ? encodePath(prefix) : prefix, path);
  // Without its `../`, a file name with a colon would read as a URL scheme.
  return `${isExternal(rebased) ? './' : ''}${rebased}${suffix}`;
}

const DEFINITIONS = new Set(['footnote', 'link_reference_definition']);
const REFERENCES = new Set(['footnote_ref', 'link', 'image']);

const isExpanded = (node: Tree): boolean => node.type === 'include' && typeof node.file === 'string';

const scopedKey = (node: Tree): string => `${node.namespace} ${node.key}`;

/** One source file of an expanded tree. */
interface Source {
  /** Its definitions and references, in document order. */
  keyed: Tree[];
  /** The definition of each scoped key; the first one counts. */
  defined: Map<string, Tree>;
  /** The file that includes it, whose definitions it sees too. */
  outer?: Source;
}

function definitionOf(key: string, source: Source | undefined): Tree | undefined {
  return source && (source.defined.get(key) ?? definitionOf(key, source.outer));
}

/**
 * Makes an expanded tree read as one file, in place. Carve looks up relative destinations, footnotes
 * and reference definitions per source file, but the Markdown is a single one, so destinations become
 * relative to `dir`, a key that another file uses gets a number, and included definitions move to
 * the document level, where every reference finds them.
 */
export function mergeIncludes(tree: DocumentNode, dir: string): void {
  const root = tree as unknown as Tree;
  const sources: Source[] = [];
  const read = (file: Tree, prefix: string, outer?: Source): void => {
    const source: Source = { keyed: [], defined: new Map(), outer };
    sources.push(source);
    const included: Tree[] = [];
    const walk = (node: Tree): void => {
      if (DEFINITIONS.has(node.type) || REFERENCES.has(node.type)) {
        if (typeof node.key === 'string') source.keyed.push(node);
        if (typeof node.href === 'string') node.href = rebase(node.href, prefix);
        if (typeof node.src === 'string') node.src = rebase(node.src, prefix);
      }
      for (const [field, list] of childLists(node)) {
        for (const child of list) (isExpanded(child) ? included.push(child) : walk(child));
        if (outer && list.some((child) => DEFINITIONS.has(child.type))) node[field] = list.filter((child) => !DEFINITIONS.has(child.type));
      }
    };
    walk(file);
    for (const node of source.keyed) {
      if (DEFINITIONS.has(node.type) && !source.defined.has(scopedKey(node))) source.defined.set(scopedKey(node), node);
    }
    for (const node of included) read(node, posix.relative(dir, posix.dirname(node.file as string)), source);
  };
  read(root, '');

  // GFM compares footnote labels without case.
  const taken = new Map<string, number>();
  // A reference without a definition keeps its key, which no definition of another file may take.
  for (const source of sources) {
    for (const node of source.keyed) if (!definitionOf(scopedKey(node), source)) taken.set(scopedKey(node).toLowerCase(), 0);
  }
  const free = (node: Tree): string => {
    const wanted = scopedKey(node).toLowerCase();
    let count = taken.get(wanted) ?? 0;
    let key = node.key as string;
    while (taken.has(`${node.namespace} ${key}`.toLowerCase())) key = `${node.key}-${(count += 1) + 1}`;
    taken.set(wanted, count);
    if (key !== node.key) taken.set(`${node.namespace} ${key}`.toLowerCase(), 0);
    return key;
  };
  const keys = new Map<Tree, string>();
  for (const source of sources) for (const definition of source.defined.values()) keys.set(definition, free(definition));

  for (const source of sources) {
    for (const node of source.keyed) {
      const definition = definitionOf(scopedKey(node), source);
      if (source.outer && DEFINITIONS.has(node.type)) (root.children as Tree[]).push(node);
      if (!definition) continue;
      node.key = keys.get(definition)!;
      // The definition may stand in another folder than the reference.
      const field = node.type === 'image' ? 'src' : 'href';
      if (REFERENCES.has(node.type) && node[field] !== undefined) node[field] = definition.href ?? node[field];
    }
  }
}
