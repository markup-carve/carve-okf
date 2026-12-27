import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { listMdFiles, toPosix } from './files.js';
import { RESERVED_FILES } from './import.js';

/** Lists the files an export wrote, each with a hash of its content, in the root of the bundle. */
export const MANIFEST_FILE = '.carve-okf.json';

const VERSION = 1;

/** The result of `read`; undefined where the file system refuses. */
function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The POSIX path of `path` below `dir`; undefined for `dir` itself and anything outside. */
function pathBelow(dir: string, path: string): string | undefined {
  const below = toPosix(relative(dir, path));
  return below === '' || below === '..' || below.startsWith('../') || isAbsolute(below) ? undefined : below;
}

const contentHash = (path: string): string | undefined =>
  attempt(() => createHash('sha256').update(readFileSync(path)).digest('hex'));

/** Tells files apart by more than their path, since a file system may ignore case. */
function identity(path: string): string | undefined {
  const stats = attempt(() => statSync(path, { bigint: true }));
  return stats && `${stats.dev}:${stats.ino}`;
}

/** Whether `path` is a file, not a link to one. */
const isPlainFile = (path: string): boolean => attempt(() => lstatSync(path).isFile()) ?? false;

/** A manifest that is missing or damaged in any place lists nothing, so nothing is removed. */
function readManifest(outDir: string): [string, string][] {
  const path = join(outDir, MANIFEST_FILE);
  const stored = isPlainFile(path) ? attempt(() => JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown; files?: unknown } | null) : null;
  if (stored?.version !== VERSION || typeof stored.files !== 'object' || stored.files === null) return [];
  const files = Object.entries(stored.files);
  return files.every(([file, hash]) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && pathBelow(outDir, resolve(outDir, file)) === file) ? files : [];
}

/** The Markdown files left in the bundle as one text, in which a file name stands as it is, without escapes. */
function bundleText(root: string): string {
  // The log quotes commit messages, which can name any file.
  const documents = listMdFiles(root).filter((file) => !RESERVED_FILES.has(file));
  const texts = documents.map((file) => attempt(() => readFileSync(join(root, file), 'utf8')) ?? '');
  return texts
    .join('\n')
    .replace(/(?:%[0-9a-f]{2})+/gi, (escapes) => attempt(() => decodeURIComponent(escapes)) ?? escapes)
    .replace(/&amp;/g, '&')
    .replace(/\\/g, '');
}

/**
 * Removes the files an earlier export wrote and this one did not, and lists the ones of this export.
 * A file stays when it changed since, when it or a folder on its path is a symbolic link, or when it
 * is an image whose name still stands in a Markdown file of the bundle.
 *
 * @param written Bundle paths this export wrote.
 * @param sources Files this export read; one that lies in the bundle stays.
 * @returns The bundle paths of the removed files.
 */
export function updateManifest(inDir: string, outDir: string, written: string[], sources: Iterable<string>): string[] {
  const root = realpathSync(outDir);
  const input = realpathSync(inDir);
  // Exported into the input folder or one above it, a Markdown file may be the only copy left of its source.
  if (input === root || pathBelow(root, input) !== undefined) return [];

  const used = new Set([...sources].map(identity));
  const files = new Map<string, string>();
  for (const file of [...written].sort()) {
    const hash = used.has(identity(join(root, file))) ? undefined : contentHash(join(root, file));
    if (hash !== undefined) files.set(file, hash);
  }

  const removed: string[] = [];
  const current = new Set(written.map((file) => identity(join(root, file))));
  // Documents first, since a removed one no longer shows its images.
  const isDocument = (file: string): boolean => file.endsWith('.md');
  const listed = readManifest(root);
  let text: string | undefined;
  for (const [file, hash] of [...listed.filter(([name]) => isDocument(name)), ...listed.filter(([name]) => !isDocument(name))]) {
    const path = join(root, file);
    if (files.has(file) || !isPlainFile(path) || attempt(() => realpathSync(dirname(path))) !== dirname(path)) continue;
    const id = identity(path);
    if (current.has(id) || used.has(id) || contentHash(path) !== hash) continue;
    if (!isDocument(file) && (text ??= bundleText(root)).includes(basename(file))) {
      files.set(file, hash);
      continue;
    }
    try {
      unlinkSync(path);
      removed.push(file);
    } catch {
      // Still listed, so the next export tries again.
      files.set(file, hash);
    }
  }

  const path = join(root, MANIFEST_FILE);
  if (isPlainFile(path) || attempt(() => lstatSync(path)) === undefined) {
    writeFileSync(path, `${JSON.stringify({ version: VERSION, files: Object.fromEntries(files) }, null, 2)}\n`, 'utf8');
  }
  return removed.sort();
}
