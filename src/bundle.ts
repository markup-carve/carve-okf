import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import yaml from 'js-yaml';
import type { Diagnostic, DocumentNode } from '@markup-carve/carve';
import { toMarkdown } from '@markup-carve/carve/export';
import { inFile, parseCarve, type FrontMatterFormat } from './frontmatter.js';
import { includeResolver, markLimits, mergeIncludes, UnexpandedIncludes, withLimits } from './includes.js';
import { ALL_LOSSES, prepareTree } from './render.js';
import { rewriteTreeLinks } from './links.js';
import { encodePath } from './destinations.js';
import { copyTreeAssets, createAssetRegistry } from './assets.js';
import { gitLog } from './log.js';
import { listCrvFiles } from './files.js';
import { RESERVED_FILES } from './import.js';
import { BundleFiles, type KeptFile } from './manifest.js';
import { buildHeadingIndex, markdownAnchors, treeHeadingIds } from './headings.js';
import { findDiagramFences, type DiagramFence } from './diagrams.js';
import type { OkfProfileMode, PortabilityViolation } from './profile.js';

export interface ExportOptions {
  /** Target Markdown dialect. Default `gfm`. */
  mode?: OkfProfileMode;
  /** Degrade non-portable constructs to text instead of keeping HTML fallbacks. */
  strict?: boolean;
  /** OKF `type` to inject when a source has none. Default `document`. */
  defaultType?: string;
  /** Copy referenced local images into the bundle. Default true. */
  assets?: boolean;
}

export interface ConceptReport {
  file: string;
  slug: string;
  type: string;
  typeInjected: boolean;
  frontMatterFormat: FrontMatterFormat;
  violations: PortabilityViolation[];
  /** Raw-format fences the renderer could not emit and dropped. */
  losses: Diagnostic[];
  unresolvedLinks: string[];
  assetsCopied: string[];
  assetsMissing: string[];
  /** Diagram fences that survive as source in plain-Markdown consumers. */
  diagrams: DiagramFence[];
}

export interface ExportReport {
  concepts: ConceptReport[];
  /** True when `log.md` is a generated stub (no git history for the input dir). */
  logIsStub: boolean;
  /** Bundle paths of files an earlier export wrote and this one removed. */
  removed: string[];
  /** Files an earlier export wrote and this one did not, which stay because something may still use them. */
  kept: KeptFile[];
}

const OKF_PASSTHROUGH_KEYS = ['lang', 'author'];

function conceptFrontMatter(meta: Record<string, unknown>, defaultType: string): { fm: Record<string, unknown>; injected: boolean } {
  const injected = meta.type == null;
  const fm: Record<string, unknown> = { type: injected ? defaultType : meta.type };
  if (meta.title != null) fm.title = meta.title;
  if (meta.description != null) fm.description = meta.description;
  if (meta.tags != null) fm.tags = meta.tags;
  for (const k of OKF_PASSTHROUGH_KEYS) if (meta[k] != null) fm[k] = meta[k];
  return { fm, injected };
}

function renderFrontMatter(fm: Record<string, unknown>): string {
  return `---\n${yaml.dump(fm, { lineWidth: -1 }).trimEnd()}\n---\n`;
}

interface Parsed {
  file: string;
  slug: string;
  dir: string;
  meta: Record<string, unknown>;
  format: FrontMatterFormat;
  /** The ids of the headings that stand in the file itself, not in one it includes. */
  ownHeadings: Set<string>;
  /** The tree the Markdown is written from, degraded in strict mode. */
  tree: DocumentNode;
  violations: PortabilityViolation[];
}

/**
 * Export a directory tree of `.crv` files into an OKF bundle at `outDir`. Includes are expanded from
 * files below `inDir`. Throws before it writes a file when front matter cannot be read, or when a
 * source would be written as the generated `index.md` or `log.md`. Removes a file that an earlier
 * export wrote and this one does not.
 */
export function exportBundle(inDir: string, outDir: string, opts: ExportOptions = {}): ExportReport {
  const defaultType = opts.defaultType ?? 'document';
  const withAssets = opts.assets ?? true;

  const bundleFiles = new BundleFiles(inDir, outDir);
  // Pass 1: parse every file and index slugs + heading anchors bundle-wide.
  const files = listCrvFiles(inDir);
  for (const file of files) {
    // Lowercase, since some file systems take Index.md and index.md for one file.
    const target = file.replace(/\.crv$/, '.md').toLowerCase();
    if (RESERVED_FILES.has(target)) throw new Error(`${file}: the export generates ${target} itself; rename the source file`);
  }
  const included = new Set<string>();
  const resolver = includeResolver(inDir, included);
  const unexpanded = new UnexpandedIncludes(resolver);
  const documents = new Map<string, boolean>();
  const parsed: Parsed[] = files.map((file) => {
    const slug = file.slice(0, -'.crv'.length);
    const src = readFileSync(join(inDir, file), 'utf8');
    const dir = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    let isLimited = false;
    let isCut = false;
    const { meta, format, tree } = inFile(file, () =>
      parseCarve(src, { includes: { resolver, file } }, ({ tree: whole, diagnostics, suppressedDiagnostics }) => {
        isLimited = markLimits(whole, diagnostics);
        isCut = suppressedDiagnostics > 0;
      }),
    );
    documents.set(file, unexpanded.resolve(tree, file, isLimited, isCut));
    // Read before the merge, which moves footnotes out of the included files.
    const ownHeadings = new Set(treeHeadingIds(tree, false));
    mergeIncludes(tree, dir);
    return { file, slug, dir, meta, format, ownHeadings, ...prepareTree(tree, opts) };
  });
  const crvToSlug = new Map(parsed.map((p) => [p.file, p.slug]));
  // A file's own heading wins over a copy that another file includes.
  const headingIndex = buildHeadingIndex([
    ...parsed.map((p) => ({ slug: p.slug, ids: treeHeadingIds(p.tree).filter((id) => p.ownHeadings.has(id)) })),
    ...parsed.map((p) => ({ slug: p.slug, ids: treeHeadingIds(p.tree) })),
  ]);
  const trees = new Map(parsed.map((p) => [p.slug, p.tree]));
  const anchors = new Map<string, Map<string, string>>();
  const anchor = (slug: string, id: string): string | undefined => {
    const known = anchors.get(slug) ?? markdownAnchors(trees.get(slug)!);
    anchors.set(slug, known);
    return known.get(id.normalize('NFC'));
  };
  const assetRegistry = createAssetRegistry();

  mkdirSync(outDir, { recursive: true });

  // Pass 2: render, rewrite links, copy assets, write output preserving structure.
  const concepts: ConceptReport[] = [];
  for (const p of parsed) {
    const unresolvedLinks = rewriteTreeLinks(p.tree, { dir: p.dir, crvToSlug, headingIndex, slug: p.slug, anchor });
    const asset = withAssets ? copyTreeAssets(p.tree, join(inDir, p.dir), outDir, assetRegistry) : { copied: [], missing: [] };
    const { output: markdown, diagnostics: losses } = toMarkdown(p.tree, ALL_LOSSES);

    const { fm, injected } = conceptFrontMatter(p.meta, defaultType);
    const out = `${renderFrontMatter(fm)}\n${markdown.trimEnd()}\n`;
    const outPath = join(outDir, `${p.slug}.md`);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, out, 'utf8');

    concepts.push({
      file: p.file,
      slug: p.slug,
      type: String(fm.type),
      typeInjected: injected,
      frontMatterFormat: p.format,
      violations: p.violations,
      losses: withLimits(losses, p.tree),
      unresolvedLinks,
      assetsCopied: asset.copied,
      assetsMissing: asset.missing,
      diagrams: findDiagramFences(markdown),
    });
  }

  writeIndex(outDir, concepts);
  const logIsStub = writeLog(outDir, inDir, concepts.length);
  const written = ['index.md', 'log.md', ...concepts.flatMap((c) => [`${c.slug}.md`, ...c.assetsCopied])];
  const removed = bundleFiles.finish(written, [...assetRegistry.bySource.keys(), ...included], documents);
  return { concepts, logIsStub, removed, kept: bundleFiles.kept };
}

function writeIndex(outDir: string, concepts: ConceptReport[]): void {
  const rows = concepts
    .map((c) => `- [${c.slug.replace(/[\\`*[\]<]/g, '\\$&')}](/${encodePath(c.slug)}.md)`)
    .join('\n');
  const doc = `${renderFrontMatter({ type: 'index', title: 'Bundle Index' })}\n# Index\n\n${rows}\n`;
  writeFileSync(join(outDir, 'index.md'), doc, 'utf8');
}

function writeLog(outDir: string, inDir: string, count: number): boolean {
  const entries = gitLog(inDir);
  let body: string;
  let stub: boolean;
  if (entries.length) {
    body = entries.map((e) => `- ${e.date} \`${e.hash}\` ${e.subject}`).join('\n');
    stub = false;
  } else {
    body = `- ${new Date().toISOString()} generated bundle from ${count} Carve source file(s) (no VCS history available)`;
    stub = true;
  }
  const doc = `${renderFrontMatter({ type: 'log', title: 'Update Log' })}\n# Log\n\n${body}\n`;
  writeFileSync(join(outDir, 'log.md'), doc, 'utf8');
  return stub;
}
