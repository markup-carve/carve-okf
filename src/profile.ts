import type { DocumentNode } from '@markup-carve/carve';

/**
 * Target Markdown dialect the bundle must survive in.
 *
 * - `gfm` (default, recommended for OKF): CommonMark plus the widely-supported
 *   GitHub extensions OKF consumers understand - tables, task lists,
 *   strikethrough, footnotes. Denies only the Carve constructs that have no
 *   portable Markdown form.
 * - `commonmark`: strict CommonMark. Also denies the GFM extras above.
 */
export type OkfProfileMode = 'gfm' | 'commonmark';

/**
 * What to do with a disallowed node when the profile is used to transform:
 * `to_text` degrades it to its text content, `strip` removes it.
 */
export type DisallowedAction = 'to_text' | 'strip';

// Carve block node types with no portable Markdown form. `raw_block` is kept: it
// may carry an HTML/format payload the writer reports separately as a loss.
const NON_PORTABLE_BLOCK = [
  'admonition',
  'definition_list',
  'definition_term',
  'definition_description',
  'figure_group',
  'caption',
  'line_block',
  'citation_definition',
  'abbreviation_def',
];

// Carve inline node types with no portable Markdown form. The Markdown writer
// writes each as inline HTML (`<mark>`, `<u>`, `<sup>`, ...) rather than a
// Markdown token, so they do not survive an HTML-sanitizing consumer.
const NON_PORTABLE_INLINE = [
  'underline',
  'highlight',
  'insert',
  'delete',
  'superscript',
  'subscript',
  'small_caps',
  'ruby',
  'span',
  'math',
  'symbol',
  'abbreviation',
  'citation',
  'citation_group',
  'critic_comment',
  'caption_number',
  'xref',
  'mention',
];

// GFM extensions that CommonMark itself lacks.
const GFM_ONLY_BLOCK = ['table', 'table_head', 'table_body', 'table_foot', 'table_row', 'table_cell'];
const GFM_ONLY_INLINE = ['strike', 'footnote_ref', 'inline_footnote'];

export interface OkfProfile {
  readonly mode: OkfProfileMode;
  readonly action: DisallowedAction;
  isTypeAllowed(type: string, block: boolean): boolean;
}

/** A node type the target dialect cannot carry, at its RFC 6901 path in the tree. */
export interface PortabilityViolation {
  nodeType: string;
  reason: 'element_not_allowed';
  reasonDescription: string;
  path?: string;
}

/**
 * Build the portability profile for a target Markdown dialect.
 *
 * Carve 0.2 has no custom profiles (its `profile` option names the four HTML
 * profiles), so the deny lists live here and are checked against the tree.
 */
export function okfProfile(mode: OkfProfileMode = 'gfm', action: DisallowedAction = 'to_text'): OkfProfile {
  const block = new Set(NON_PORTABLE_BLOCK);
  const inline = new Set(NON_PORTABLE_INLINE);
  if (mode === 'commonmark') {
    GFM_ONLY_BLOCK.forEach((t) => block.add(t));
    GFM_ONLY_INLINE.forEach((t) => inline.add(t));
  }
  return {
    mode,
    action,
    isTypeAllowed: (type, isBlock) => !(isBlock ? block : inline).has(type),
  };
}

export type Tree = { type: string; [key: string]: unknown };

const INLINE_TYPES = new Set([...NON_PORTABLE_INLINE, ...GFM_ONLY_INLINE]);

function isAllowed(profile: OkfProfile, type: string): boolean {
  return profile.isTypeAllowed(type, !INLINE_TYPES.has(type));
}

export function childLists(node: Tree): [string, Tree[]][] {
  const lists: [string, Tree[]][] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'pos' || key === 'attrs' || key === 'data' || key === 'metadata') continue;
    if (Array.isArray(value) && value.every((v) => v && typeof v === 'object' && 'type' in v)) {
      lists.push([key, value as Tree[]]);
    } else if (value && typeof value === 'object' && 'type' in (value as object)) {
      lists.push([key, [value as Tree]]);
    }
  }
  return lists;
}

/** Every node outside the profile, outermost first; nodes inside a denied node are not listed again. */
export function portabilityViolations(tree: DocumentNode, profile: OkfProfile): PortabilityViolation[] {
  const out: PortabilityViolation[] = [];
  const walk = (node: Tree, path: string): void => {
    if (node.type !== 'document' && !isAllowed(profile, node.type)) {
      out.push({
        nodeType: node.type,
        reason: 'element_not_allowed',
        reasonDescription: `${node.type} has no portable ${profile.mode === 'gfm' ? 'GFM' : 'CommonMark'} form`,
        path,
      });
      return;
    }
    for (const [key, list] of childLists(node)) {
      const single = !Array.isArray(node[key]);
      list.forEach((child, i) => walk(child, single ? `${path}/${key}` : `${path}/${key}/${i}`));
    }
  };
  walk(tree as unknown as Tree, '');
  return out;
}

// The readable text of an inline leaf, so degrading it keeps what a reader saw.
function leafText(node: Tree): string {
  if (node.type === 'comment') return '';
  if (typeof node.value === 'string') return node.value;
  if (typeof node.glyph === 'string') return node.glyph;
  if (node.type === 'symbol' && typeof node.name === 'string') return `:${node.name}:`;
  if (node.type === 'mention' && typeof node.target === 'string') return `@${node.target}`;
  if ((node.type === 'xref' || node.type === 'abbreviation') && typeof node.key === 'string') return node.key;
  if (node.type === 'footnote_ref') return `[${node.key}]`;
  if (node.type === 'image' && typeof node.alt === 'string') return node.alt;
  return '';
}

// Comments and snippet uses stand in both kinds of list, so the first other node decides.
function isInlineList(list: Tree[]): boolean {
  return list.some((node) => INLINE_OR_TEXT.has(node.type) || (node.type === 'snippet_use' && node.mode === 'inline'));
}

// Markdown drops the spaces a line starts with, so a line block's indentation becomes non-breaking spaces.
function keepIndent(value: string): string {
  const indent = /^[ \t]*/.exec(value)![0];
  let width = 0;
  for (const char of indent) width += char === '\t' ? 4 - (width % 4) : 1;
  return '\u00a0'.repeat(width) + value.slice(indent.length);
}

const TABLE_GROUPS = new Set(['table_head', 'table_body', 'table_foot']);

/**
 * A copy of the tree with every node outside the profile degraded or removed.
 * `to_text` unwraps a denied node: an inline node gives its children (or the
 * text of a leaf), a block gives its blocks, or one paragraph of its inlines,
 * and a table gives one paragraph per row with its cells joined by ` | `. A title
 * or group label becomes a bold paragraph, as the Markdown writer writes it. Where
 * footnotes are denied, a reference gives `[key]` and its note stands at the end.
 */
export function degradeTree(tree: DocumentNode, profile: OkfProfile): DocumentNode {
  const text = (value: string): Tree => ({ type: 'text', value });
  const notes: Tree[] = [];
  const noteKeys = new Set<unknown>();
  // The first definition of a snippet name wins, as in the engine.
  const snippets = new Map<unknown, Tree>();
  for (const node of tree.children as unknown as Tree[]) {
    if (node.type === 'snippet_definition' && !snippets.has(node.name)) snippets.set(node.name, node);
  }
  const emptySnippets = new Set<unknown>();
  const inlines = (list: Tree[]): Tree[] =>
    list.flatMap((node): Tree[] => {
      if (node.type === 'snippet_use' && emptySnippets.has(node.name)) return [];
      if (isAllowed(profile, node.type)) return [copyNode(node)];
      if (profile.action === 'strip') return [];
      if (node.type === 'inline_footnote') return [text('('), ...inlines(node.children as Tree[]), text(')')];
      if (Array.isArray(node.children)) return inlines(node.children as Tree[]);
      const value = leafText(node);
      return value ? [text(value)] : [];
    });
  const paragraph = (children: Tree[]): Tree[] => (children.length ? [{ type: 'paragraph', children }] : []);
  const rows = (node: Tree): Tree[] => {
    const kids = (node.children as Tree[] | undefined) ?? [];
    if (node.type === 'table_row') {
      const cells = kids.filter((cell) => !cell.span).map((cell) => blocksToInlines(blocks((cell.children as Tree[]) ?? [])));
      return paragraph(cells.flatMap((cell, i) => (i ? [text(' | '), ...cell] : cell)));
    }
    return kids.flatMap(rows);
  };
  const blocksToInlines = (list: Tree[]): Tree[] =>
    list.flatMap((block, i) => [
      ...(i ? [text(' ')] : []),
      ...((block.children as Tree[] | undefined) ?? []),
    ]);
  const boldParagraph = (children: Tree[]): Tree[] => (children.length ? paragraph([{ type: 'strong', children }]) : []);
  const lineInlines = (line: Tree): Tree[] => {
    const out = inlines(line.children as Tree[]).filter((node) => node.type !== 'comment');
    if (out.at(-1)?.type === 'hard_break') out.pop();
    if (out[0]?.type === 'text') out[0] = text(keepIndent(out[0].value as string));
    return out;
  };
  const lineParagraph = (lines: Tree[]): Tree[] =>
    paragraph(
      lines
        .filter((line) => line.type === 'line')
        .flatMap((line, i) => [...(i ? [{ type: 'hard_break' }] : []), ...lineInlines(line)]),
    );
  const degradeBody = (node: Tree): Tree[] => {
    const kids = (node.children as Tree[] | undefined) ?? [];
    if (node.type === 'table' || TABLE_GROUPS.has(node.type)) return rows(node);
    if (node.type === 'line_block') return lineParagraph(kids);
    return isInlineList(kids) ? paragraph(inlines(kids)) : blocks(kids);
  };
  const degradeBlock = (node: Tree): Tree[] => {
    const caption = node.caption as Tree | undefined;
    return [
      ...boldParagraph(inlines((node.title as Tree[] | undefined) ?? [])),
      ...boldParagraph(node.groupLabel ? [text(String(node.groupLabel))] : []),
      ...degradeBody(node),
      ...(caption ? degradeBlock(caption) : []),
    ];
  };
  const collectNote = (node: Tree): void => {
    if (profile.action === 'strip' || noteKeys.has(node.key)) return;
    noteKeys.add(node.key);
    const [first, ...rest] = blocks(node.children as Tree[]);
    const label = text(`[${node.key}]: `);
    if (first?.type === 'paragraph' && !first.role) {
      notes.push({ ...first, children: [label, ...(first.children as Tree[])] }, ...rest);
    } else {
      notes.push(...paragraph([label]), ...(first ? [first] : []), ...rest);
    }
  };
  const blocks = (list: Tree[]): Tree[] =>
    list.flatMap((node): Tree[] => {
      if (node.type === 'snippet_use' && emptySnippets.has(node.name)) return [];
      if (node.type === 'footnote' && !isAllowed(profile, 'footnote_ref')) {
        collectNote(node);
        return [];
      }
      if (!isAllowed(profile, node.type)) return profile.action === 'strip' ? [] : degradeBlock(node);
      const copy = copyNode(node);
      if (node.type === 'snippet_definition' && !(copy.children as Tree[]).length) return [];
      if (copy.role === 'math' && !isAllowed(profile, 'math')) delete copy.role;
      const caption = node.caption as Tree | undefined;
      if (caption && !isAllowed(profile, caption.type)) {
        delete copy.caption;
        return profile.action === 'strip' ? [copy] : [copy, ...degradeBlock(caption)];
      }
      return [copy];
    });
  const copyNode = (node: Tree): Tree => {
    const copy: Tree = { ...node };
    for (const [key, value] of Object.entries(node)) {
      if (key === 'pos' || key === 'caption' || !Array.isArray(value)) continue;
      if (!value.every((v) => v && typeof v === 'object' && 'type' in v)) continue;
      const list = value as Tree[];
      copy[key] = isInlineList(list) ? inlines(list) : blocks(list);
    }
    const caption = node.caption as Tree | undefined;
    if (caption && isAllowed(profile, caption.type)) copy.caption = copyNode(caption);
    return copy;
  };
  // A snippet is empty when nothing but uses of empty snippets is left of it.
  const users = new Map<unknown, unknown[]>();
  const waitsFor = new Map<unknown, number>();
  const found: unknown[] = [];
  for (const [name, definition] of snippets) {
    const left = inlines(definition.children as Tree[]);
    if (!left.every((node) => node.type === 'snippet_use')) continue;
    const used = new Set(left.map((node) => node.name));
    for (const other of used) users.get(other)?.push(name) ?? users.set(other, [name]);
    waitsFor.set(name, used.size);
    if (!used.size) found.push(name);
  }
  for (const name of found) {
    emptySnippets.add(name);
    for (const user of users.get(name) ?? []) {
      const rest = waitsFor.get(user)! - 1;
      waitsFor.set(user, rest);
      if (!rest) found.push(user);
    }
  }
  const copy = copyNode(tree as unknown as Tree);
  (copy.children as Tree[]).push(...notes);
  return copy as unknown as DocumentNode;
}

const INLINE_OR_TEXT = new Set([
  ...INLINE_TYPES,
  'text',
  'strong',
  'emphasis',
  'link',
  'image',
  'code',
  'soft_break',
  'hard_break',
  'smart_punctuation',
  'autolink',
  'literal_inline',
  'raw_inline',
  'non_breaking_space',
  'inline_extension',
  'tag',
]);
