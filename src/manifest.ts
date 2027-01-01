import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { listMdFiles, toPosix } from './files.js';
import { RESERVED_FILES } from './import.js';
import { withLock } from './lock.js';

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

/** Undefined also for a pipe or a device, whose reading may never end. */
const contentHash = (path: string): string | undefined =>
  attempt(() => (statSync(path).isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : undefined));

const isDocument = (file: string): boolean => file.endsWith('.md');

/** Tells files apart by more than their path, since a file system may ignore case. */
function identity(path: string): string | undefined {
  const stats = attempt(() => statSync(path, { bigint: true }));
  return stats && `${stats.dev}:${stats.ino}`;
}

/** Changes with every write to the file, whatever the content. */
function stamp(path: string): string | undefined {
  const stats = attempt(() => lstatSync(path, { bigint: true }));
  return stats && `${stats.dev}:${stats.ino}:${stats.ctimeNs}`;
}

/** Stays the same when a directory is renamed. The birth time tells it from a later one that got the same inode. */
function folderId(path: string): string | undefined {
  const stats = attempt(() => statSync(path, { bigint: true }));
  return stats?.birthtimeNs ? `${stats.dev}:${stats.ino}:${stats.birthtimeNs}` : undefined;
}

/** Whether nothing stands at `path`, as opposed to something that cannot be looked at. */
function isGone(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
  }
}

/** Whether `path` is a file, not a link to one. */
const isPlainFile = (path: string): boolean => attempt(() => lstatSync(path).isFile()) ?? false;

const isLink = (path: string): boolean => attempt(() => lstatSync(path).isSymbolicLink()) ?? false;

/** False only where `file` is known to be no file below `dir`, not where it cannot be looked at or a link leads nowhere. */
function mayExist(dir: string, file: string): boolean {
  try {
    return statSync(join(dir, file)).isFile();
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return true;
    const parts = file.split('/');
    return parts.map((_, i) => join(dir, ...parts.slice(0, i + 1))).some((path) => isLink(path) && attempt(() => statSync(path)) === undefined);
  }
}

/** False only for what is known to be no file, such as a directory or a pipe, not for what cannot be looked at. */
const mayBeFile = (path: string): boolean => attempt(() => statSync(path).isFile()) ?? stamp(path) !== undefined;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function manifestText(outDir: string): string | undefined {
  const path = join(outDir, MANIFEST_FILE);
  return isPlainFile(path) ? attempt(() => readFileSync(path, 'utf8')) : undefined;
}

/** The listed files by input, and the id each input directory had at its last export. */
interface Manifest {
  inputs: Map<string, Map<string, string>>;
  folders: Map<string, unknown>;
}

/**
 * Takes the files that earlier exports of one input wrote out of the manifest. An input directory that
 * was renamed since, or whose bundle moved, is listed by its old path.
 */
function takeListed({ inputs, folders }: Manifest, input: string, key: string): [string, string][] {
  const id = folderId(input);
  const keys = [...inputs.keys()].filter((name) => name === key || (id !== undefined && folders.get(name) === id));
  const listed = keys.flatMap((name) => [...inputs.get(name)!]);
  for (const name of keys) inputs.delete(name);
  return listed;
}

/**
 * The listed files by input. A manifest that is missing or damaged in any place lists nothing, and
 * neither does one of version 1, which does not tell the inputs apart, so nothing is removed.
 */
function readManifest(outDir: string): Manifest {
  const text = manifestText(outDir);
  const stored = attempt(() => JSON.parse(text ?? '') as unknown);
  const inputs = new Map<string, Map<string, string>>();
  const folders = new Map<string, unknown>();
  if (!isRecord(stored) || stored.version !== VERSION || !isRecord(stored.inputs)) return { inputs, folders };
  for (const [input, listed] of Object.entries(stored.inputs)) {
    const files = isRecord(listed) ? Object.entries(listed) : undefined;
    if (!files?.every(([file, hash]) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && pathBelow(outDir, resolve(outDir, file)) === file)) return { inputs: new Map(), folders };
    inputs.set(input, new Map(files as [string, string][]));
  }
  if (isRecord(stored.folders)) for (const [input, id] of Object.entries(stored.folders)) folders.set(input, id);
  return { inputs, folders };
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

/** Where the bundle and the input are; `key` leads from one to the other, so that both can move together. */
interface Place {
  root: string;
  input: string;
  key: string;
}

function locate(inDir: string, outDir: string): Place | undefined {
  const root = attempt(() => realpathSync(outDir));
  const input = attempt(() => realpathSync(inDir));
  // Exported into the input folder or one above it, a Markdown file may be the only copy left of its source.
  if (root === undefined || input === undefined || input === root || pathBelow(root, input) !== undefined) return undefined;
  return { root, input, key: toPosix(relative(root, input)) };
}

/** A file that stays although this export did not write it, and why. */
export interface KeptFile {
  file: string;
  reason: string;
}

/** The files of a bundle that earlier exports of one input wrote. Create it before the export reads its input. */
export class BundleFiles {
  /** The state at the start of the export; a file written since then belongs to an export that ran beside this one. */
  private readonly stamps = new Map<string, string | undefined>();
  private readonly listed: Map<string, string>;
  private readonly text: string | undefined;
  /** What the last `finish` could not prove to be unused. */
  kept: KeptFile[] = [];

  constructor(
    private readonly inDir: string,
    private readonly outDir: string,
  ) {
    const place = locate(inDir, outDir);
    this.text = place && manifestText(place.root);
    this.listed = new Map(place && takeListed(readManifest(place.root), place.input, place.key));
    if (place) for (const file of this.listed.keys()) this.stamps.set(file, stamp(join(place.root, file)));
  }

  /** Whether an earlier export wrote the file and nothing changed it, also not during this export. */
  private isUnchanged(root: string, file: string, hash: string): boolean {
    const path = join(root, file);
    const before = this.stamps.get(file);
    return before !== undefined && before === stamp(path) && isPlainFile(path) && attempt(() => realpathSync(dirname(path))) === dirname(path) && contentHash(path) === hash;
  }

  /**
   * Removes the files an earlier export of the same input wrote and this one did not, and lists the
   * ones of this export. A renamed input directory is still the same input. A file that several inputs write belongs to the last one. A file stays when
   * it changed since, when it or a folder on its path is a symbolic link, when its source still
   * exists, or when it is an image whose name still stands in a document of the bundle. An export
   * without any document removes nothing, since its input is more likely wrong than empty, and
   * neither does one during which another export changed the list.
   *
   * @param written Bundle paths this export wrote.
   * @param sources Files this export read; one that lies in the bundle stays.
   * @param incomplete A document that may include files this export does not know of; then an image
   *   stays, and so does a document of the bundle when the bundle lies in the input.
   * @returns The bundle paths of the removed files.
   */
  finish(written: string[], sources: Iterable<string>, incomplete?: string): string[] {
    const place = locate(this.inDir, this.outDir);
    if (!place) return [];
    return withLock(join(place.root, `${MANIFEST_FILE}.lock`), () => this.update(place, written, sources, incomplete));
  }

  private update({ root, input, key }: Place, written: string[], sources: Iterable<string>, incomplete?: string): string[] {
    const used = new Set([...sources].map(identity));
    const files = new Map<string, string>();
    for (const file of [...written].sort()) {
      const hash = used.has(identity(join(root, file))) ? undefined : contentHash(join(root, file));
      if (hash !== undefined) files.set(file, hash);
    }

    // Read again, since another export may have ended in the meantime.
    const manifest = readManifest(root);
    const listed = takeListed(manifest, input, key);
    const { inputs, folders } = manifest;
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
    const linked = new Set(others.filter((file) => !isPlainFile(join(root, file))).map((file) => identity(join(root, file))));
    const isKept = manifestText(root) !== this.text || written.every((file) => RESERVED_FILES.has(file));
    // Documents first, since a removed one no longer shows its images.
    let readings: string[] | undefined;
    let isRead = false;
    for (const [file, hash] of [...listed.filter(([name]) => isDocument(name)), ...listed.filter(([name]) => !isDocument(name))]) {
      const path = join(root, file);
      if (files.has(file)) continue;
      const id = identity(path);
      if (own.has(id) || used.has(id)) continue;
      const now = contentHash(path);
      // One that cannot be read now stays listed, so that a later export can tell.
      if (now === undefined && isPlainFile(path)) files.set(file, hash);
      if (now !== hash) continue;
      if (isKept || linked.has(id) || !this.isUnchanged(root, file, hash) || (isDocument(file) && mayExist(input, file.replace(/\.md$/, '.crv')))) {
        files.set(file, hash);
        continue;
      }
      if (current.has(id)) continue;
      if (!isDocument(file)) {
        if (!isRead) readings = documentReadings(root, [...written, ...others, ...listed.map(([name]) => name).filter(isDocument)].filter((name) => mayBeFile(join(root, name))));
        isRead = true;
        if (!readings || readings.some((text) => names(text, basename(file)))) {
          files.set(file, hash);
          continue;
        }
      }
      if (incomplete !== undefined && (!isDocument(file) || pathBelow(input, root) !== undefined)) {
        files.set(file, hash);
        this.kept.push({ file, reason: `${incomplete} has more includes than an export follows, and one of them may use it` });
        continue;
      }
      try {
        // Another export writes its files before it waits for the lock.
        if (stamp(path) !== this.stamps.get(file)) continue;
        unlinkSync(path);
        removed.push(file);
      } catch {
        // Still listed, so the next export tries again.
        files.set(file, hash);
      }
    }

    for (const [other, listing] of inputs) {
      if (!isGone(resolve(root, other))) continue;
      const reason = `its input directory ${other} is gone, and it is not certain that this one replaces it`;
      for (const [file, hash] of listing) if (isPlainFile(join(root, file)) && contentHash(join(root, file)) === hash) this.kept.push({ file, reason });
    }

    const path = join(root, MANIFEST_FILE);
    if (isPlainFile(path) || stamp(path) === undefined) {
      const stored = [...inputs.set(key, files)].filter(([, listing]) => listing.size > 0).sort(([a], [b]) => (a < b ? -1 : 1));
      const byInput = Object.fromEntries(stored.map(([name, listing]) => [name, Object.fromEntries(listing)]));
      const ids = stored.map(([name]) => [name, name === key ? folderId(input) : folders.get(name)] as const).filter(([, id]) => id !== undefined);
      // Replaced as a whole, so that no other export reads half of it.
      const temporary = `${path}.${randomUUID()}.tmp`;
      writeFileSync(temporary, `${JSON.stringify({ version: VERSION, inputs: byInput, folders: Object.fromEntries(ids) }, null, 2)}\n`, 'utf8');
      renameSync(temporary, path);
    }
    return removed.sort();
  }
}
