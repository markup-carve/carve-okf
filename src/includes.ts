import { realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { Diagnostic, DocumentNode, IncludeResolver } from '@markup-carve/carve';
import { fileSystemResolver } from '@markup-carve/carve/node';
import { encodePath, isExternal, splitDestination } from './destinations.js';
import { withDashedToml } from './frontmatter.js';
import { childLists, type Tree } from './profile.js';

/** Reads included files below `root` and adds their paths to `sources`. TOML front matter counts as front matter, as it does in an entry file. */
export function includeResolver(root: string, sources: Set<string>): IncludeResolver {
  const base = realpathSync(root);
  const read = fileSystemResolver(base);
  return (request) => {
    const answer = read(request);
    if (!('text' in answer)) return answer;
    sources.add(join(base, answer.id));
    if (request.options.code !== undefined) return answer;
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
  const folder = /[%#?]/.test(prefix) ? encodePath(prefix) : prefix;
  // An escape can hold a slash, so such a path is left for the lookup to decode and shorten.
  const rebased = path.includes('%') ? `${folder}/${path}` : posix.join(folder, path);
  // Without its `../`, a file name with a colon would read as a URL scheme.
  return `${isExternal(rebased) ? './' : ''}${rebased}${suffix}`;
}

const DEFINITIONS = new Set(['footnote', 'link_reference_definition']);
const REFERENCES = new Set(['footnote_ref', 'link', 'image']);

// A file whose selected part does not exist is named, but without content.
const isExpanded = (node: Tree): boolean => node.type === 'include' && typeof node.file === 'string' && Array.isArray(node.children);

const optionOf = (node: Tree, name: string): unknown => (node.options as Record<string, unknown> | undefined)?.[name];

const isCode = (node: Tree): boolean => optionOf(node, 'code') !== undefined;

/** Whether an include selects a part of a file; Carve then still adds all definitions of that file. */
const isPartial = (node: Tree): boolean =>
  node.section !== undefined || optionOf(node, 'lines') !== undefined || optionOf(node, 'region') !== undefined;

/** Holds why Carve did not expand an include; a symbol, so that it survives a copy of the node and no writer reads it. */
const REFUSAL = Symbol('refusal');

/** The codes of an include that Carve would expand if the document were smaller. */
const LIMIT_CODES = new Set(['include-budget', 'include-depth']);

/** `include_count` and `include_bytes` of the Carve spec. */
const MAX_INCLUDES = 1000;
const MAX_BYTES = 8_388_608;

function nodeAt(tree: DocumentNode, path: string): Tree | undefined {
  let value: unknown = tree;
  for (const key of path.split('/').slice(1)) value = (value as Record<string, unknown> | undefined)?.[key];
  return value as Tree | undefined;
}

/** Notes the limit in each include that Carve did not expand because of one; returns whether there may be such an include. */
export function markLimits(tree: DocumentNode, diagnostics: Diagnostic[], suppressed: number): boolean {
  // Carve lists 100 refusals at most, so the includes past the cap are counted here, in its order.
  let count = 0;
  const walk = (node: Tree): void => {
    if (node.type === 'include') {
      count += 1;
      if (count > MAX_INCLUDES && !isExpanded(node) && !node.invalid) {
        Object.assign(node, { [REFUSAL]: `Include "${node.path}" was not expanded: the document reaches the cap of ${MAX_INCLUDES} includes.` });
      }
    }
    for (const [, list] of childLists(node)) list.forEach(walk);
  };
  if (suppressed) walk(tree as unknown as Tree);
  const refused = diagnostics.filter(({ code }) => LIMIT_CODES.has(code));
  for (const { path, message } of refused) Object.assign(nodeAt(tree, path ?? '') ?? {}, { [REFUSAL]: message });
  return suppressed > 0 || refused.length > 0;
}

/** The losses of a written tree, which name the limit where one kept Carve from expanding an include. */
export function withLimits(losses: Diagnostic[], tree: DocumentNode): Diagnostic[] {
  return losses.map((loss) => {
    const node = loss.code === 'include-unresolved' ? nodeAt(tree, loss.path ?? '') : undefined;
    const message = (node as { [REFUSAL]?: string } | undefined)?.[REFUSAL];
    return message === undefined ? loss : { ...loss, message };
  });
}

// A bare path, one in double quotes, or one in curly quotes; an unclosed curly quote takes its line, so that no later one reads it again.
const DIRECTIVE_RE = /\{\{ +(?:([^ #@}"\u201C\n]+)|"((?:\\.|[^"\\\n])+)"|\u201C([^\u201D\n]+)(?:\u201D|$))/gm;

/** The paths of everything in `text` that looks like an include, since a selection of lines can turn code into one. */
function includedPaths(text: string): string[] {
  return [...text.matchAll(DIRECTIVE_RE)].map(([, bare, quoted, curly]) => bare ?? curly ?? quoted.replace(/\\([!-/:-@[-`{-~])/g, '$1'));
}

/**
 * Asks a resolver for the files that a tree includes but Carve did not expand, and for the files those
 * include, since an export must not remove an included file. Use one for all documents of an export:
 * it reads each file once.
 */
export class UnexpandedIncludes {
  /** The document whose includes are not all known, because it passes a limit of Carve or of this search. */
  incomplete: string | undefined;
  private readonly asked = new Set<string>();
  private readonly searched = new Set<string>();

  constructor(private readonly resolver: IncludeResolver) {}

  /** @param isLimited Whether Carve left an include of the document out because of a limit. */
  resolve(tree: DocumentNode, file: string, isLimited: boolean): void {
    if (isLimited) this.incomplete ??= file;
    const pending: { path: string; from: string; isCode: boolean }[] = [];
    const walk = (node: Tree, from: string): void => {
      if (node.type === 'include' && !isExpanded(node)) pending.push({ path: node.path as string, from, isCode: isCode(node) });
      const inner = isExpanded(node) ? (node.file as string) : from;
      for (const [, list] of childLists(node)) for (const child of list) walk(child, inner);
    };
    walk(tree as unknown as Tree, file);
    let reads = 0;
    let bytes = 0;
    for (let next = pending.pop(); next && !this.incomplete; next = pending.pop()) {
      const { path, from, isCode } = next;
      const request = JSON.stringify([from, path, isCode]);
      if (this.asked.has(request)) continue;
      this.asked.add(request);
      const answer = this.resolver({ path, from, options: isCode ? { code: true } : {} });
      reads += 1;
      if (!isCode && 'text' in answer && typeof answer.text === 'string') {
        bytes += answer.text.length;
        const paths = this.searched.has(answer.id) ? [] : includedPaths(answer.text);
        this.searched.add(answer.id);
        for (const inner of paths) pending.push({ path: inner, from: answer.id, isCode: false });
      }
      if (reads >= MAX_INCLUDES || bytes >= MAX_BYTES) this.incomplete = file;
    }
  }
}

const scopedKey = (node: Tree): string => `${node.namespace} ${node.key}`;

/** GFM compares footnote labels without case, by this folding. */
const fold = (label: string): string => label.toLowerCase().toUpperCase();

/** One source file of an expanded tree. */
interface Source {
  /** Its definitions and references, in document order. */
  keyed: Tree[];
  /** The definition of each scoped key; the first one counts. */
  defined: Map<string, Tree>;
  /** The file that includes it, whose definitions it sees too. */
  outer?: Source;
  /** Only the definitions that a reference uses belong to it. */
  partial: boolean;
}

function definitionOf(key: string, source: Source | undefined): Tree | undefined {
  return source && (source.defined.get(key) ?? definitionOf(key, source.outer));
}

/**
 * Makes an expanded tree read as one file, in place. Carve looks up relative destinations, footnotes
 * and reference definitions per source file, but the Markdown is a single one, so destinations become
 * relative to `dir`, a key that another file uses gets a number, and included definitions move to
 * the document level, where every reference finds them. Of a file included in part, only the
 * definitions that the selected text uses are kept.
 */
export function mergeIncludes(tree: DocumentNode, dir: string): void {
  const root = tree as unknown as Tree;
  const sources: Source[] = [];
  // The footnote around a reference, and the references in each footnote.
  const holders = new Map<Tree, Tree>();
  const captions = new Set<Tree>();
  const read = (file: Tree, prefix: string, outer?: Source, holder?: Tree): void => {
    const partial = isPartial(file) || (outer?.partial ?? false);
    const source: Source = { keyed: [], defined: new Map(), outer, partial };
    sources.push(source);
    const included: [Tree, Tree | undefined][] = [];
    const walk = (node: Tree, note: Tree | undefined): void => {
      if (DEFINITIONS.has(node.type) || REFERENCES.has(node.type)) {
        if (typeof node.key === 'string') source.keyed.push(node);
        if (note) holders.set(node, note);
        if (typeof node.href === 'string') node.href = rebase(node.href, prefix);
        if (typeof node.src === 'string') node.src = rebase(node.src, prefix);
      }
      const inner = node.type === 'footnote' ? node : note;
      for (const [field, list] of childLists(node)) {
        for (const child of list) {
          if (captions.has(child)) continue;
          if (!isExpanded(child)) {
            walk(child, inner);
            continue;
          }
          included.push([child, inner]);
          if (!child.caption) continue;
          // Text of the including file, which Carve copies to the included block.
          delete child.caption;
          for (const { caption } of child.children as Tree[]) {
            if (!caption) continue;
            walk(caption as Tree, inner);
            captions.add(caption as Tree);
          }
        }
        if (outer && list.some((child) => DEFINITIONS.has(child.type))) node[field] = list.filter((child) => !DEFINITIONS.has(child.type));
      }
    };
    walk(file, holder);
    for (const node of source.keyed) {
      if (DEFINITIONS.has(node.type) && !source.defined.has(scopedKey(node))) source.defined.set(scopedKey(node), node);
    }
    for (const [node, note] of included) read(node, posix.relative(dir, posix.dirname(node.file as string)), source, note);
  };
  read(root, '');

  const partial = new Set(sources.filter((source) => source.partial).flatMap((source) => [...source.keyed]));
  const uses = new Map<Tree, Tree[]>();
  const pending: Tree[] = [];
  for (const source of sources) {
    for (const node of source.keyed) {
      const definition = REFERENCES.has(node.type) ? definitionOf(scopedKey(node), source) : undefined;
      if (!definition) continue;
      const note = holders.get(node);
      if (!note || !partial.has(note)) pending.push(definition);
      else if (uses.has(note)) uses.get(note)!.push(definition);
      else uses.set(note, [definition]);
    }
  }
  const used = new Set<Tree>();
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (used.has(next)) continue;
    used.add(next);
    for (const definition of uses.get(next) ?? []) pending.push(definition);
  }
  const isKept = (definition: Tree): boolean => !partial.has(definition) || used.has(definition);

  const taken = new Map<string, number>();
  // A reference without a definition keeps its key, which no definition of another file may take.
  for (const source of sources) {
    for (const node of source.keyed) if (!definitionOf(scopedKey(node), source)) taken.set(fold(scopedKey(node)), 0);
  }
  const free = (node: Tree): string => {
    const wanted = fold(scopedKey(node));
    let count = taken.get(wanted) ?? 0;
    let key = node.key as string;
    while (taken.has(fold(`${node.namespace} ${key}`))) key = `${node.key}-${(count += 1) + 1}`;
    taken.set(wanted, count);
    if (key !== node.key) taken.set(fold(`${node.namespace} ${key}`), 0);
    return key;
  };
  const keys = new Map<Tree, string>();
  for (const source of sources) {
    for (const definition of source.defined.values()) if (isKept(definition)) keys.set(definition, free(definition));
  }

  for (const source of sources) {
    for (const node of source.keyed) {
      const definition = definitionOf(scopedKey(node), source);
      if (DEFINITIONS.has(node.type) && !isKept(node)) continue;
      if (source.outer && DEFINITIONS.has(node.type)) (root.children as Tree[]).push(node);
      if (!definition) continue;
      node.key = keys.get(definition) ?? node.key;
      // The definition may stand in another folder than the reference.
      const field = node.type === 'image' ? 'src' : 'href';
      if (REFERENCES.has(node.type) && node[field] !== undefined) node[field] = definition.href ?? node[field];
    }
  }
}
