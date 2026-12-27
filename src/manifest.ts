import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { listMdFiles, toPosix } from './files.js';
import { RESERVED_FILES } from './import.js';

/** Lists the files the exports of each input wrote, with a hash of their content, in the root of the bundle. */
export const MANIFEST_FILE = '.carve-okf.json';

const VERSION = 2;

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

const isDocument = (file: string): boolean => file.endsWith('.md');

/** Tells files apart by more than their path, since a file system may ignore case. */
function identity(path: string): string | undefined {
  const stats = attempt(() => statSync(path, { bigint: true }));
  return stats && `${stats.dev}:${stats.ino}`;
}

/** Whether `path` is a file, not a link to one. */
const isPlainFile = (path: string): boolean => attempt(() => lstatSync(path).isFile()) ?? false;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The listed files by input. A manifest that is missing or damaged in any place lists nothing, and
 * neither does one of version 1, which does not tell the inputs apart, so nothing is removed.
 */
function readManifest(outDir: string): Map<string, Map<string, string>> {
  const path = join(outDir, MANIFEST_FILE);
  const stored = isPlainFile(path) ? attempt(() => JSON.parse(readFileSync(path, 'utf8')) as unknown) : undefined;
  const inputs = new Map<string, Map<string, string>>();
  if (!isRecord(stored) || stored.version !== VERSION || !isRecord(stored.inputs)) return inputs;
  for (const [input, listed] of Object.entries(stored.inputs)) {
    const files = isRecord(listed) ? Object.entries(listed) : undefined;
    if (!files?.every(([file, hash]) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && pathBelow(outDir, resolve(outDir, file)) === file)) return new Map();
    inputs.set(input, new Map(files as [string, string][]));
  }
  return inputs;
}

/**
 * The text of the documents left in the bundle, as written and with its escapes read in each way that
 * can name a file; undefined when one cannot be read.
 */
function documentReadings(root: string, written: string[]): string[] | undefined {
  return attempt(() => {
    // The listing skips links, which an export writes through.
    const files = new Set([...listMdFiles(root), ...written.filter(isDocument)]);
    // The log quotes commit messages, which can name any file.
    const text = [...files].filter((file) => !RESERVED_FILES.has(file)).map((file) => readFileSync(join(root, file), 'utf8')).join('\n');
    // CSS escapes a space, too; in Markdown the backslash before one is part of the name.
    const unescaped = [text, text.replace(/\\([!-/:-@[-`{-~])/g, '$1'), text.replace(/\\([ -/:-@[-`{-~])/g, '$1')];
    const source = [...unescaped, ...unescaped.map((reading) => reading.replace(/&amp;/g, '&'))];
    const decode = (escapes: string): string => attempt(() => decodeURIComponent(escapes)) ?? escapes;
    return [...new Set([...source, ...source.map((reading) => reading.replace(/(?:%[0-9a-f]{2})+/gi, decode))])];
  });
}

/** Whether `text` holds `name` other than as the end of a longer file name or within an escape. */
function names(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (!/[\p{L}\p{N}_.%-]$/u.test(text.slice(Math.max(0, at - 2), at))) return true;
  }
  return false;
}

/**
 * Removes the files an earlier export of the same input wrote and this one did not, and lists the
 * ones of this export. A file that several inputs write belongs to the last one. A file stays when it changed since, when it or a folder on its path is a symbolic link, or when it
 * is an image whose name still stands in a document of the bundle.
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

  const inputs = readManifest(root);
  // Relative to the bundle, so that both can move together.
  const key = toPosix(relative(root, input));
  const listed = [...(inputs.get(key) ?? [])];
  inputs.delete(key);
  const writtenPaths = new Set(written);
  const own = new Set(written.map((file) => identity(join(root, file))));
  for (const other of inputs.values()) {
    for (const file of other.keys()) {
      const id = identity(join(root, file));
      // A link stays listed, since it still leads to the file.
      if (writtenPaths.has(file) || (id !== undefined && isPlainFile(join(root, file)) && (own.has(id) || used.has(id)))) other.delete(file);
    }
  }

  const removed: string[] = [];
  const others = [...inputs.values()].flatMap((other) => [...other.keys()]);
  const current = new Set([...own, ...others.map((file) => identity(join(root, file)))]);
  // Documents first, since a removed one no longer shows its images.
  let readings: string[] | undefined;
  let isRead = false;
  for (const [file, hash] of [...listed.filter(([name]) => isDocument(name)), ...listed.filter(([name]) => !isDocument(name))]) {
    const path = join(root, file);
    if (files.has(file) || !isPlainFile(path) || attempt(() => realpathSync(dirname(path))) !== dirname(path)) continue;
    const id = identity(path);
    if (current.has(id) || used.has(id) || contentHash(path) !== hash) continue;
    if (!isDocument(file)) {
      if (!isRead) readings = documentReadings(root, [...written, ...others.filter((file) => attempt(() => statSync(join(root, file)).isFile()))]);
      isRead = true;
      if (!readings || readings.some((text) => names(text, basename(file)))) {
        files.set(file, hash);
        continue;
      }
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
    const stored = [...inputs.set(key, files)].filter(([, listing]) => listing.size > 0).sort(([a], [b]) => (a < b ? -1 : 1));
    const byInput = Object.fromEntries(stored.map(([name, listing]) => [name, Object.fromEntries(listing)]));
    writeFileSync(path, `${JSON.stringify({ version: VERSION, inputs: byInput }, null, 2)}\n`, 'utf8');
  }
  return removed.sort();
}
