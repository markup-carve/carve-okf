import { importDocument, ImportInputError } from '@markup-carve/carve/import';

// Diagram fences Carve renders to graphics in HTML but that survive into OKF
// Markdown as plain code fences: a plain-Markdown consumer will show the source,
// not the rendered diagram. They are reported, not copied - the content is
// inline, there is no external asset to move.
// Carve's bundled diagram fence presets - it renders these to graphics in HTML,
// but they survive into OKF Markdown as plain code fences, so a plain-Markdown
// consumer shows the source. Kept in sync with the engine's fenced-render set.
const DIAGRAM_LANGS = new Set([
  'mermaid', 'graphviz', 'dot', 'd2', 'plantuml', 'puml',
  'chart', 'vega-lite', 'wavedrom', 'abc',
]);

export interface DiagramFence {
  lang: string;
  line: number;
}

const FENCE_RE = /^(`{3,}|~{3,})[ \t]*([^\s`]*)/;
const HTML_LINE_RE = /^ {0,3}<[a-z!?/]/im;
// A fence at the start of a line or of a quote, a list item or a footnote on it.
const NESTED_FENCE_RE = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t]|\[\^(?:\\[^ \t]|[^\\\] \t])+\]:)*(?:`{3,}|~{3,})[ \t]*([^\s`]*)/;

/**
 * Find diagram fences in rendered Markdown, including fences nested in block
 * quotes and list items. A language token inside a block body is not counted.
 */
export function findDiagramFences(source: string): DiagramFence[] {
  const markdown = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = markdown.split('\n');
  const fences = lines.flatMap((text, i) => {
    const match = NESTED_FENCE_RE.exec(text);
    return match ? [{ text, line: i + 1, lang: match[1].toLowerCase() }] : [];
  });
  if (!fences.some((fence) => DIAGRAM_LANGS.has(fence.lang))) return [];
  // Without a container or an HTML block around a fence, its line alone tells what it is.
  const isFlat = fences.every((fence) => FENCE_RE.test(fence.text)) && !HTML_LINE_RE.test(markdown);
  let openers: DiagramFence[] = fences;
  try {
    openers = isFlat ? unnestedOpeners(fences) : parsedOpeners(markdown, fences);
  } catch (error) {
    // Over a limit of the importer, such as its nesting depth: every fence counts.
    if (!(error instanceof ImportInputError)) throw error;
  }
  return openers.filter((fence) => DIAGRAM_LANGS.has(fence.lang)).map(({ lang, line }) => ({ lang, line }));
}

/** The openers when every fence starts its line, so that none can stand in a list or a quote, and there is no HTML block. */
function unnestedOpeners(fences: { text: string; line: number }[]): DiagramFence[] {
  const found: DiagramFence[] = [];
  let open = '';
  for (const { text, line } of fences) {
    const [, marks, info] = FENCE_RE.exec(text)!;
    if (!open) {
      // Backticks after the marks make them a code span.
      if (marks[0] === '`' && text.slice(marks.length).includes('`')) continue;
      open = marks;
      found.push({ lang: info.toLowerCase(), line });
    } else if (marks.startsWith(open) && /^[ \t]*$/.test(text.slice(marks.length))) open = '';
  }
  return found;
}

/** The openers as the Markdown parser sees them, which knows where a container ends. */
function parsedOpeners(markdown: string, fences: DiagramFence[]): DiagramFence[] {
  // The line break in front keeps a leading `---` from opening front matter.
  const body = `\n${markdown}`;
  const bytes = Buffer.from(body, 'utf8');
  const openerLines = new Set<number>();
  let line = 0;
  let at = 0;
  const starts = (importDocument(body, { from: 'gfm', constructs: true }).constructs ?? [])
    .filter((construct) => construct.construct === 'codeFenced')
    .map((construct) => construct.range.startOffset)
    .sort((a, b) => a - b);
  for (const start of starts) {
    for (; at < start; at += 1) if (bytes[at] === 0x0a) line += 1;
    openerLines.add(line);
  }
  return fences.filter((fence) => openerLines.has(fence.line));
}
