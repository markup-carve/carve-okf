import yaml from 'js-yaml';
import * as toml from 'smol-toml';
import { parse, parseWithDiagnostics, type DocumentNode, type FrontmatterNode, type ParseOptions, type ParseResult } from '@markup-carve/carve';

export type FrontMatterFormat = 'yaml' | 'toml' | 'json' | 'unknown' | 'none';

/** Carve sources take a format token after `---`; OKF Markdown takes a bare `---`. */
export type FrontMatterSource = 'carve' | 'markdown';

export interface SplitFrontMatter {
  /** Parsed front-matter mapping (empty object when there is none). */
  meta: Record<string, unknown>;
  /** Which dialect the block declared; `unknown` is stripped but not parsed. */
  format: FrontMatterFormat;
  /** Document body with the front-matter block removed. */
  body: string;
}

// Carve opens front matter with `---`, one optional space and an optional
// format token (`---yaml`, `--- toml`); `carve fmt` writes a bare `---` for YAML. Without a
// closer a Carve block runs to the end of the document (PART 1); in Markdown a
// lone `---` is a thematic break. `+++` TOML is not Carve syntax. The block is
// split here so its mapping reaches the OKF header instead of the body.
const CARVE_OPEN_RE = /^---(?: ?([A-Za-z0-9]+))?[ \t]*$/;
const CLOSE_RE = /^---[ \t]*$/;
const TOML_RE = /^\uFEFF?\+\+\+[ \t]*\r?\n([\s\S]*?)\r?\n\+\+\+[ \t]*(?:\r?\n|$)/;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Front matter its format cannot read; `body` is the document without the block. */
export class FrontMatterError extends Error {
  constructor(format: string, readonly body: string, cause: unknown) {
    super(`invalid ${format} front matter: ${String((cause as Error).message).split('\n')[0]}`, { cause });
  }
}

/** Runs `read` and names `file` in the message of a front matter error. */
export function inFile<T>(file: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof FrontMatterError) throw new Error(`${file}: ${error.message}`, { cause: error });
    throw error;
  }
}

function readMeta(token: string, content: string, body: string): Pick<SplitFrontMatter, 'meta' | 'format'> {
  const format = token.toLowerCase();
  try {
    if (format === 'yaml') return { meta: asRecord(yaml.load(content)), format };
    if (format === 'toml') return { meta: asRecord(toml.parse(content)), format };
    if (format === 'json') return { meta: asRecord(JSON.parse(content)), format };
  } catch (error) {
    throw new FrontMatterError(format, body, error);
  }
  return { meta: {}, format: 'unknown' };
}

interface DashBlock {
  token: string | undefined;
  content: string;
  body: string;
}

function matchDashBlock(source: string, from: FrontMatterSource): DashBlock | null {
  const lines = source.replace(/^\uFEFF/, '').split('\n');
  const open = CARVE_OPEN_RE.exec(lines[0].replace(/\r$/, ''));
  if (!open || (from === 'markdown' && open[1] !== undefined)) return null;
  const close = lines.findIndex((line, i) => i > 0 && CLOSE_RE.test(line.replace(/\r$/, '')));
  if (close === -1 && from === 'markdown') return null;
  const end = close === -1 ? lines.length : close;
  const content = lines.slice(1, end).map((line) => line.replace(/\r$/, '')).join('\n');
  const body = close === -1 ? '' : lines.slice(close + 1).join('\n');
  return { token: open[1], content, body };
}

/** The text of a front matter node with its NUL characters, which the engine replaces, so that the format can refuse them. */
function blockContent(node: FrontmatterNode, source: string): string {
  if (!source.includes('\0')) return node.value;
  // The engine keeps U+FDD0, so it stands where the engine wrote U+FFFD for a NUL.
  const marked = parse(source.replaceAll('\0', '\uFDD0')).children[0];
  if (marked?.type !== 'frontmatter') return node.value;
  return marked.value.replace(/\uFDD0/g, (char, at: number) => (node.value[at] === '\uFFFD' ? '\0' : char));
}

/** Front matter below blank or attribute lines, which only the engine tells from body text. */
function matchAttributedBlock(source: string): DashBlock | null {
  if (!/^\uFEFF?\s*(?:\{[\s\S]*?\n)?---[ A-Za-z0-9]/.test(source)) return null;
  const node = parse(source).children[0];
  if (node?.type !== 'frontmatter') return null;
  const rest = Buffer.from(source, 'utf8').toString('utf8', node.pos?.endOffset);
  return { token: node.format, content: blockContent(node, source), body: rest.replace(/^\r?\n/, '') };
}

/** Split a leading Carve (`---`, `---toml`, ...) or TOML (`+++`) front-matter block from the body. */
export function splitFrontMatter(source: string, from: FrontMatterSource = 'carve'): SplitFrontMatter {
  const block = matchDashBlock(source, from) ?? (from === 'carve' ? matchAttributedBlock(source) : null);
  if (block) return { ...readMeta(block.token ?? 'yaml', block.content, block.body), body: block.body };
  const tomlMatch = source.match(TOML_RE);
  if (tomlMatch) {
    const body = source.slice(tomlMatch[0].length);
    return { ...readMeta('toml', tomlMatch[1], body), body };
  }
  return { meta: {}, format: 'none', body: source };
}

/** The source with a leading `+++` block as an empty `---toml` block, which the engine reads as front matter. */
export function withDashedToml(source: string): string {
  return source.replace(TOML_RE, (block) => {
    const lines = block.replace(/\n$/, '').split('\n').length;
    return `---toml${'\n'.repeat(lines - 1)}---${block.endsWith('\n') ? '\n' : ''}`;
  });
}

/**
 * Parses a whole Carve source, since a `---` that is text would open front matter in a body parsed on its own.
 *
 * @param inspect Gets the parse result with the front matter still in the tree, as the paths of its diagnostics count it.
 */
export function parseCarve(
  source: string,
  options: ParseOptions = {},
  inspect?: (result: ParseResult) => void,
): Omit<SplitFrontMatter, 'body'> & { tree: DocumentNode } {
  const toml = TOML_RE.exec(source)?.[1];
  const result = parseWithDiagnostics(withDashedToml(source), options);
  inspect?.(result);
  const { tree } = result;
  // Only a block at the start is the document's own; a later one stays in the body.
  if (tree.children[0]?.type !== 'frontmatter') return { meta: {}, format: 'none', tree };
  const block = tree.children.shift() as FrontmatterNode;
  return { ...readMeta(block.format, toml ?? blockContent(block, source), ''), tree };
}
