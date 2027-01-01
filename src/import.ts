import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import yaml from 'js-yaml';
import { parse, writeWithDiagnostics, type DocumentNode } from '@markup-carve/carve';
import { importDocument, type ImportDiagnostic } from '@markup-carve/carve/import';
import { inFile, splitFrontMatter } from './frontmatter.js';
import { replaceDestinations, rewriteTreeLinksToCarve, treeDestinations } from './links.js';
import { copyBundleAssets } from './assets.js';
import { asBody } from './destinations.js';
import { markdownAnchors } from './headings.js';
import { listMdFiles } from './files.js';

/** OKF-reserved bundle files that are generated, not authored. */
export const RESERVED_FILES = new Set(['index.md', 'log.md']);

export interface ImportOptions {
  /** Also import the reserved `index.md` / `log.md` files. Default false. */
  includeReserved?: boolean;
}

export interface ImportedConcept {
  file: string;
  slug: string;
  /** Import fidelity diagnostics from the Markdown-to-Carve migration. */
  diagnostics: ImportDiagnostic[];
  /** `.md` link targets not present in the bundle. */
  unresolvedLinks: string[];
  /** Bundle images copied for this document, as output-relative paths. */
  assetsCopied: string[];
  /** Local images the bundle does not hold. */
  assetsMissing: string[];
}

export interface ImportReport {
  concepts: ImportedConcept[];
}

function carveFrontMatter(meta: Record<string, unknown>): string {
  if (Object.keys(meta).length === 0) return '';
  return `---\n${yaml.dump(meta, { lineWidth: -1 }).trimEnd()}\n---\n\n`;
}

/**
 * Import an OKF bundle back into Carve `.crv` documents (the inverse of
 * {@link exportBundle}), preserving the bundle's directory structure.
 *
 * Each concept's Markdown body is imported to Carve via the engine's own
 * Markdown importer (`importDocument` with `from: 'gfm'`), its front matter is
 * re-emitted as a Carve front-matter block, `.md` links are rewritten to `.crv`,
 * and the bundle's images are copied. The reserved `index.md` and `log.md` are
 * skipped unless `includeReserved`.
 */
export function importBundle(okfDir: string, outDir: string, opts: ImportOptions = {}): ImportReport {
  const all = listMdFiles(okfDir);
  const files = opts.includeReserved ? all : all.filter((f) => !RESERVED_FILES.has(f));
  const mdPaths = new Set(files);

  const parsed = files.map((file) => {
    const dir = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    const src = readFileSync(join(okfDir, file), 'utf8');
    const { meta, body } = inFile(file, () => splitFrontMatter(src, 'markdown'));

    const text = asBody(body);
    const imported = importDocument(text, { from: 'gfm' });
    if (text !== body) {
      for (const diagnostic of imported.diagnostics) if (diagnostic.sourceLine) diagnostic.sourceLine -= 1;
    }
    return { file, dir, meta, imported };
  });
  const sources = new Map(parsed.map((p) => [p.file, p.imported.source]));
  const trees = new Map<string, DocumentNode>();
  const treeOf = (file: string): DocumentNode => {
    const tree = trees.get(file) ?? parse(sources.get(file)!);
    trees.set(file, tree);
    return tree;
  };
  const idsByAnchor = new Map<string, Map<string, string>>();
  const headingId = (file: string, anchor: string): string | undefined => {
    const known = idsByAnchor.get(file) ?? new Map([...markdownAnchors(treeOf(file))].map(([id, a]) => [a, id]));
    if (!idsByAnchor.has(file)) {
      for (const [written, id] of [...known]) if (!known.has(written.normalize('NFC'))) known.set(written.normalize('NFC'), id);
      idsByAnchor.set(file, known);
    }
    return known.get(anchor) ?? known.get(anchor.normalize('NFC'));
  };

  const concepts: ImportedConcept[] = [];
  const placedAssets = new Set<string>();
  mkdirSync(outDir, { recursive: true });
  for (const { file, dir, meta, imported } of parsed) {
    const slug = file.slice(0, -'.md'.length);
    const before = treeDestinations(imported.tree);
    const unresolvedLinks = rewriteTreeLinksToCarve(imported.tree, mdPaths, dir, headingId);
    const assets = copyBundleAssets(imported.tree, okfDir, outDir, dir, placedAssets);
    // The importer already wrote the tree once, which takes long for a large document.
    const after = treeDestinations(imported.tree);
    const isChanged = after.some((destination, i) => destination !== before[i]);
    const source = isChanged
      ? (replaceDestinations(imported.source, treeOf(file), before, after) ?? writeWithDiagnostics(imported.tree).source)
      : imported.source;
    const out = `${carveFrontMatter(meta)}${source.trim()}\n`;
    const outPath = join(outDir, `${slug}.crv`);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, out, 'utf8');

    concepts.push({
      file,
      slug,
      diagnostics: imported.diagnostics,
      unresolvedLinks,
      assetsCopied: assets.copied,
      assetsMissing: assets.missing,
    });
  }
  return { concepts };
}
