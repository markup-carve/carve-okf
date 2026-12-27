import { posix } from 'node:path';
import { importDocument } from '@markup-carve/carve/import';

/** A link or image destination in inline Markdown: `<...>`, or a run without spaces whose parentheses pair or are escaped. */
export const DEST = String.raw`<[^<>\n]*>|(?:\\.|[^\s()\\<]|\((?:\\.|[^\s()\\])*\))(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))*`;

const EXTERNAL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** Whether a destination has a URL scheme or a host, so it names no file of the bundle. */
export function isExternal(href: string): boolean {
  return EXTERNAL_RE.test(href);
}

/** A destination as written in Markdown source, without its angle brackets and backslash escapes. */
export function unescapeDestination(raw: string): string {
  return raw.replace(/^<(.*)>$/, '$1').replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

function decode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The path and the `?query#fragment` of a destination. */
export function splitDestination(href: string): { path: string; suffix: string } {
  const cut = href.search(/[?#]/);
  return cut < 0 ? { path: href, suffix: '' } : { path: href.slice(0, cut), suffix: href.slice(cut) };
}

/** A `?query#fragment` with the fragment `replace` gives for the decoded one; unchanged when it gives none. */
export function replaceFragment(suffix: string, replace: (fragment: string) => string | undefined): string {
  const hash = suffix.indexOf('#');
  const written = hash < 0 ? '' : suffix.slice(hash + 1);
  const fragment = written ? replace(decode(written)) : undefined;
  return fragment === undefined ? suffix : `${suffix.slice(0, hash)}#${fragment}`;
}

/** The file name path a destination names: decoded, without query and fragment. */
export function destinationPath(href: string): string {
  return decode(splitDestination(href).path);
}

/** Finds the file a destination names; a name that itself holds `#`, `?` or `%` is tried after the URL reading. */
export function resolveDestination<T>(href: string, find: (path: string) => T | undefined): { found: T; suffix: string } | null {
  const { path, suffix } = splitDestination(href);
  const readings = [
    { path: decode(path), suffix },
    { path, suffix },
    { path: href, suffix: '' },
  ];
  for (const reading of readings) {
    const found = reading.path ? find(reading.path) : undefined;
    if (found !== undefined) return { found, suffix: reading.suffix };
  }
  return null;
}

/** Percent-encodes the characters of a file path that a Markdown destination or a URL reads as syntax. */
export function encodePath(path: string): string {
  return path
    .replace(/[%#?\s()<>\\"`]|&(?=#?\w+;)/g, (c) => (c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c)));
}

/** The destination that names the bundle path `target` from the directory `dir`; never one that reads as a URL scheme. */
export function relativeDestination(dir: string, target: string): string {
  const path = encodePath(posix.relative(dir, target));
  return isExternal(path) ? `./${path}` : path;
}

/** Percent-encodes the characters of a whole destination that end it in Markdown source. */
export function encodeSpecial(href: string): string {
  return href.replace(/[\s()<>\\]/g, (c) => (c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c)));
}

const LITERAL_CONSTRUCTS = new Set(['codeText', 'codeFenced', 'codeIndented', 'htmlFlow', 'htmlText']);
const MAY_HOLD_LITERAL_RE = /`|~~~| {4}|\t|<[a-z!?/]/i;

/** Like `String.replace` with a global pattern, but leaves matches inside Markdown code and raw HTML as they are. */
export function replaceOutsideCode(markdown: string, re: RegExp, replacer: (...args: string[]) => string): string {
  if (!MAY_HOLD_LITERAL_RE.test(markdown)) return markdown.replace(re, replacer);
  let literals: { start: number; end: number }[] | undefined;
  let next = 0;
  let out = '';
  let written = 0;
  const scan = new RegExp(re);
  for (let match = scan.exec(markdown); match; match = scan.exec(markdown)) {
    literals ??= literalRanges(markdown);
    while (next < literals.length && literals[next].end <= match.index) next += 1;
    if (next < literals.length && literals[next].start <= match.index) {
      // The match may run past the literal text, so the scan goes on from its end.
      scan.lastIndex = literals[next].end;
      continue;
    }
    out += markdown.slice(written, match.index) + replacer(...match);
    written = scan.lastIndex;
  }
  return out + markdown.slice(written);
}

/** A Markdown body whose first line is a thematic break, not the front matter the importer would read from it. */
export function asBody(markdown: string): string {
  return markdown.startsWith('---') ? `\n${markdown}` : markdown;
}

function literalRanges(markdown: string): { start: number; end: number }[] {
  const body = asBody(markdown);
  const shift = body.length - markdown.length;
  const constructs = importDocument(body, { from: 'gfm', constructs: true }).constructs ?? [];
  const bytes = Buffer.from(body, 'utf8');
  let byte = 0;
  let index = 0;
  const indexOf = (target: number): number => {
    index += bytes.toString('utf8', byte, target).length;
    byte = target;
    return index;
  };
  return constructs
    .filter((c) => LITERAL_CONSTRUCTS.has(c.construct))
    .map(({ range }) => ({ start: indexOf(range.startOffset) - shift, end: indexOf(range.endOffset) - shift }));
}
