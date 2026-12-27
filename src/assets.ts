import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { basename, extname, join, resolve as resolvePath } from 'node:path';
import type { DocumentNode } from '@markup-carve/carve';
import { DEST, encodePath, isExternal, replaceOutsideCode, resolveDestination, unescapeDestination } from './destinations.js';
import { childLists, type Tree } from './profile.js';

/**
 * Bundle-wide asset registry. Shared across every concept so a file referenced
 * from two documents is copied once, and two different files that share a
 * basename get distinct output names instead of overwriting each other.
 */
export interface AssetRegistry {
  /** Absolute source path -> assigned output name (basename within assets/). */
  bySource: Map<string, string>;
  /** Output names already taken, to detect basename collisions. */
  usedNames: Set<string>;
  /** The next suffix to try for a basename that is taken. */
  nextSuffix?: Map<string, number>;
}

export function createAssetRegistry(): AssetRegistry {
  return { bySource: new Map(), usedNames: new Set(), nextSuffix: new Map() };
}

export interface AssetResult {
  markdown: string;
  /** Asset files newly copied by this call, as output-relative paths. */
  copied: string[];
  /** Referenced local assets that could not be found on disk. */
  missing: string[];
}

const IMAGE_RE = new RegExp(`!\\[([^\\]]*)\\]\\((${DEST})(\\s+"[^"]*")?\\)`, 'g');

function isRemote(dest: string): boolean {
  return isExternal(dest) || dest.startsWith('#') || dest.startsWith('/');
}

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    // A name no file can have, such as one with a null byte or over the length limit.
    return false;
  }
}

function assignName(abs: string, registry: AssetRegistry): string {
  const existing = registry.bySource.get(abs);
  if (existing) return existing;
  const base = basename(abs);
  let name = base;
  if (registry.usedNames.has(name)) {
    const ext = extname(base);
    const stem = base.slice(0, base.length - ext.length);
    let i = registry.nextSuffix?.get(base) ?? 1;
    do {
      name = `${stem}-${i}${ext}`;
      i += 1;
    } while (registry.usedNames.has(name));
    registry.nextSuffix?.set(base, i);
  }
  registry.bySource.set(abs, name);
  registry.usedNames.add(name);
  return name;
}

/** Copies the local image `dest` names and returns its bundle destination; null when it stays as written. */
function placeAsset(dest: string, srcDir: string, outDir: string, registry: AssetRegistry, result: Omit<AssetResult, 'markdown'>): string | null {
  if (isRemote(dest)) return null;
  const hit = resolveDestination(dest, (path) => {
    const abs = resolvePath(srcDir, path);
    return isFile(abs) ? abs : undefined;
  });
  if (!hit) {
    result.missing.push(dest);
    return null;
  }
  const alreadyCopied = registry.bySource.has(hit.found);
  const name = assignName(hit.found, registry);
  if (!alreadyCopied) {
    mkdirSync(join(outDir, 'assets'), { recursive: true });
    copyFileSync(hit.found, join(outDir, 'assets', name));
    result.copied.push(`assets/${name}`);
  }
  return `/assets/${encodePath(name)}${hit.suffix}`;
}

/** {@link copyAssets} on the tree the Markdown is written from, changed in place, so code is never touched. */
export function copyTreeAssets(tree: DocumentNode, srcDir: string, outDir: string, registry: AssetRegistry): Omit<AssetResult, 'markdown'> {
  const result = { copied: [], missing: [] };
  const place = (dest: string): string => placeAsset(dest, srcDir, outDir, registry, result) ?? dest;
  const definitions = new Map<unknown, Tree>();
  const keyed = new Set<unknown>();
  const walk = (node: Tree): void => {
    if (node.type === 'link_reference_definition' && !definitions.has(node.key)) definitions.set(node.key, node);
    if (node.type === 'image' && node.src) {
      if (node.key) keyed.add(node.key);
      else node.src = place(node.src as string);
    }
    for (const [, list] of childLists(node)) list.forEach(walk);
  };
  walk(tree as unknown as Tree);
  // An image with a key is written with the destination of its definition.
  for (const [key, definition] of definitions) if (keyed.has(key)) definition.href = place(definition.href as string);
  return result;
}

/**
 * Copy local images referenced by the rendered Markdown into `<outDir>/assets/`
 * and rewrite each destination to `/assets/<name>`. Remote, data:, and
 * already-root-relative destinations are left untouched, and so are code and raw HTML.
 *
 * @param srcDir   Directory the source `.crv` lived in (relative image paths
 *                 resolve against it).
 * @param outDir   Bundle output directory.
 * @param registry Shared registry so names stay collision-safe across the bundle.
 */
export function copyAssets(markdown: string, srcDir: string, outDir: string, registry: AssetRegistry): AssetResult {
  const result = { copied: [], missing: [] };
  const out = replaceOutsideCode(markdown, IMAGE_RE, (whole, alt, dest, title = '') => {
    const placed = placeAsset(unescapeDestination(dest), srcDir, outDir, registry, result);
    return placed === null ? whole : `![${alt}](${placed}${title})`;
  });
  return { markdown: out, ...result };
}
