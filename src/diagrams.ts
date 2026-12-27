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

// A container prefix in rendered Markdown: block-quote markers and list-item
// indentation that can sit in front of a fence (`> ```mermaid`, `  - ` then an
// indented fence). Stripped before measuring the fence's own indent.
const CONTAINER_PREFIX = /^(?:[ \t]*>[ \t]?|[ \t]*(?:[-*+]|\d+[.)])[ \t]+)*/;

const CONTAINER_MARKER = /[ \t]*>[ \t]?|[ \t]*(?:[-*+]|\d+[.)])[ \t]+/g;

/** A line with its tabs as spaces, since Markdown measures indentation in columns with a stop every four. */
function expandTabs(line: string): string {
  if (!line.includes('\t')) return line;
  let out = '';
  for (const char of line) out += char === '\t' ? ' '.repeat(4 - (out.length % 4)) : char;
  return out;
}

/** The text of a line inside the container that `prefix` opened, or null when the line is outside it. */
function insideContainer(line: string, prefix: string): string | null {
  let rest = line;
  for (const marker of prefix.match(CONTAINER_MARKER) ?? []) {
    const start = marker.includes('>') ? /^[ \t]*>[ \t]?/ : new RegExp(`^(?:[ \\t]{${marker.length}}|[ \\t]*$)`);
    const match = start.exec(rest);
    if (!match) return null;
    rest = rest.slice(match[0].length);
  }
  return rest;
}

export interface DiagramFence {
  lang: string;
  line: number;
}

/**
 * Find diagram fences in rendered Markdown, including fences nested in block
 * quotes and list items. Only opener lines are matched, and a fence is closed
 * inside or by the end of its container, so a language token inside a block body
 * is not double-counted.
 */
export function findDiagramFences(markdown: string): DiagramFence[] {
  const found: DiagramFence[] = [];
  const lines = markdown.split(/\r?\n/).map(expandTabs);
  let open: { char: string; len: number } | null = null;
  // The container of the last fence, which a later fence can continue.
  let container = '';
  lines.forEach((line, i) => {
    const text = insideContainer(line, container);
    if (text === null) {
      open = null;
      container = '';
    } else if (open) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text);
      if (close && close[1][0] === open.char && close[1].length >= open.len) open = null;
      return;
    }
    const inner = text ?? line;
    const prefix = CONTAINER_PREFIX.exec(inner)?.[0] ?? '';
    const rest = inner.slice(prefix.length);
    const m = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/.exec(rest);
    if (!m) return;
    open = { char: m[1][0], len: m[1].length };
    container += prefix;
    const lang = m[2].toLowerCase();
    if (DIAGRAM_LANGS.has(lang)) found.push({ lang, line: i + 1 });
  });
  return found;
}
