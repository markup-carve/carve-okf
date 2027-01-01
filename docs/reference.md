# carve-okf reference

Carve supports admonitions, highlight, underline, superscripts and subscripts,
definition lists, citations, and math. These constructs do not all have portable
Markdown forms. `carve-okf` reports portability from Carve tree node types.

## Other install methods

Run without installing:

```bash
npx @markup-carve/carve-okf export examples/input/ bundle/
```

For library use, run `npm install @markup-carve/carve-okf` and import from the package name.

## CLI

```bash
carve-okf export <input-dir> <output-dir> [options]   # Carve .crv -> OKF bundle
carve-okf import <okf-dir>  <output-dir> [options]     # OKF bundle -> Carve .crv
carve-okf validate <okf-dir>                           # check an OKF bundle
```

The bare form `carve-okf <input-dir> <output-dir>` is an alias for `export`.

Export options:

| Option | Meaning |
| --- | --- |
| `--mode <gfm\|commonmark>` | Target Markdown dialect (default `gfm`). |
| `--strict` | Degrade non-portable constructs to text. Default keeps HTML fallbacks and still reports them. |
| `--default-type <type>` | OKF `type` injected when a source has none (default `document`). |
| `--no-assets` | Do not copy referenced local images into the bundle. |
| `--report json` | Emit the full export report as JSON on stdout. |
| `--quiet` | Suppress the per-file portability report. |

An unknown option, an option without its value or an extra argument ends the command
with status 1 before anything is written.

`import` takes `--include-reserved` to also import the generated `index.md` and
`log.md`. Every `.crv` under the input directory becomes `<slug>.md` in the
output, preserving subdirectory structure, alongside a generated `index.md` and
`log.md`. The export stops before it writes a file when front matter cannot be read, or
when the input root holds an `index.crv` or `log.crv`, which those two would overwrite.

A second export of an input directory into the same output directory removes what the
first one wrote and the input no longer gives, such as the Markdown of a deleted
document or an image no document shows any more. The report names each removed file.
For this the export lists its files by input directory, with a hash of each, in `.carve-okf.json` in the
output directory; keep it with the bundle. These files stay:

- a file that is not listed for this input directory, or that changed since the export
  wrote it
- a symbolic link and everything behind one
- a file that a document includes, and an image whose name still stands in a Markdown
  file of the bundle
- a document whose source still exists, as in a linked folder, which the export does
  not read, or in another input directory of the list
- all files while it is not known what every document uses, see below
- all files when the input directory holds no document, or when another export into the
  same output directory ended meanwhile; the next export then removes what is left over
- all files when `.carve-okf.json` is missing or damaged, or comes from an older
  version, or when the output directory is the input directory or contains it

An export that fails removes nothing. It also fails where a directory of the bundle
stands in the place of a new file, or the reverse; delete that one first. Empty
directories stay. Several input directories can share an output
directory. A file that two of them write belongs to the one exported last, and
`index.md` and `log.md` describe that one.

An include that was not expanded can lead to files the export does not know of. This is the
case when a document reaches a limit of Carve, or when a file is found but cannot be included
and has includes of its own. An included file without read permission counts too, and so does
any existing file that cannot be included when more than 100 includes of the document fail.
From then on no export into this output directory removes a file,
also not one of another input directory. The report names each file that stays for this reason,
and the document. Correct the include, or delete the document, and export its input directory
again; the next exports then remove what is left over. An export that does not read the
document, as behind a symbolic link, changes nothing. If that input directory no longer exists, delete
`.carve-okf.json` and export the others again. Files that were left over by then stay until
you delete them.

Input directories are told apart by their path relative to the output directory. After you
rename or move one of them alone, the files of its old path stay, and the report names those
that did not change and were not written again. Delete them when you no longer need them.

While an export updates its list, it holds the lock `.carve-okf.json.lock` in the output
directory. Another export waits up to 10 seconds for it, then stops with status 1 and names
the file. When that export stops, the files it wrote stay, but nothing is removed and the
list is not updated. What to do with the lock:

- If an export into this directory is still running, also on another machine or in another
  container, leave the file alone and run your export again later.
- If none is running, an export that was killed left the file. Delete it, then run your
  export again. An empty file whose name goes on with a dot and 16 hexadecimal digits is a
  leftover of the same kind.

The next export removes the lock of a killed one itself when both ran on the same machine
and in the same container, and otherwise once the lock is an hour old.

`import` copies the bundle images a document shows to the same path in the output
and writes their destinations relative to the document. A local image the bundle
does not hold is reported. `validate` reads links, images and reference
definitions as Markdown does, so code and external URLs are not checked. Front
matter it cannot read is an error of that file, and the other files are still
checked.

## Library

```javascript
import { exportBundle, renderBody } from '@markup-carve/carve-okf';

const report = exportBundle('docs', 'okf-out', { mode: 'gfm' });
for (const c of report.concepts) {
  if (c.violations.length) console.warn(c.slug, 'is not fully portable');
}
```

`renderBody(body, opts)` returns `{ markdown, violations, losses }` for a single
body. `violations` lists the non-portable constructs (`nodeType`, `reason`,
`reasonDescription` and the node's `path` in the tree); `losses` holds the
Markdown writer's `render-loss` diagnostics (`code`, `severity`, `message`,
`path`).

## How portability is decided

Portability is reported from two complementary, engine-backed sources:

1. A **portability profile** (`okfProfile(mode)`) that denies the Carve 0.2
   node types with no form in the target dialect. Walking the parsed tree with
   it (`portabilityViolations`) yields the structural violation list
   (admonition, highlight, sup/sub, definition list, ...) in the engine's own
   node vocabulary. Carve 0.2 has no custom profiles (its `profile` option names
   the four HTML profiles), so the deny lists live in `carve-okf`. In strict
   mode `degradeTree` replaces each denied node with its text before writing.
   Titles, group labels and captions stay as paragraphs, and a line block keeps
   its line breaks. In strict `commonmark` mode a footnote reference becomes its
   key in brackets and the notes stand at the end as `[key]: text` paragraphs.
2. The Markdown writer's **loss report** (`toMarkdown` of
   `@markup-carve/carve/export`). It records raw content the writer drops
   (`raw-format-dropped`) and destinations it refuses (`destination-denied`).
   The profile deliberately allows raw nodes, since a raw HTML block passes
   through Markdown. The loss report catches a raw fence the writer cannot emit
   (e.g. `{=latex}`) and a refused link or image URL.

> [!NOTE]
> The writer's loss report alone is not a full portability signal. It catches
> writer losses but not lossy conversions like an admonition flattened to a
> paragraph. The profile covers those. `carve-okf` uses both.

## Modes

- **`gfm`** (default): CommonMark plus the GitHub extensions OKF consumers
  understand - tables, task lists, strikethrough, footnotes.
- **`commonmark`**: strict CommonMark; the GFM extras above are also treated as
  non-portable.

## What it handles

- Carve front matter (`---yaml`, `---toml`, `---json`, or a bare `---` for
  YAML) and `+++` TOML front matter, mapped to OKF YAML front matter with the
  required `type` injected when absent. A block in any other format is dropped
  from the body without a mapping. A Carve block may stand below an attribute
  line. As in Carve, a first-line `---` with no
  closer is front matter through the end of the document. On import, OKF
  Markdown front matter opens with a bare `---` or `+++` and needs a closer;
  `carve-okf import` writes a bare `---`, the spelling `carve fmt` writes for YAML.
- Cross-document `foo.crv` links rewritten to root-relative `/foo.md`, with
  unresolved targets reported. A destination may be percent-encoded, and the
  written path is encoded where Markdown or a URL needs it. Code is never changed.
- Includes (`{{ part.crv }}`) expanded from files below the input directory. Links,
  images and footnotes of an included file keep their meaning in the including one.
  An include that cannot be read stays as its source line and is reported. One
  document expands at most 1,000 includes; further ones also stay. The report names the
  limit for the first ones; Carve gives the reason for at most 100 includes of a document.
- Local images copied into `assets/` and their paths rewritten. A fragment such as
  `diagram.svg#part` is kept.
- A git-derived `log.md` (a generated stub when the input is not under version
  control).

## Limitations

- **Admonition** (`::: note`) has no Markdown form: its callout wrapper is
  dropped (flattened to a paragraph in lenient mode, to text in strict mode). It
  is always reported, never preserved.
- Lenient mode's HTML fallbacks (`<mark>`, `<u>`, `<sup>`) are valid HTML in
  Markdown but will not survive an HTML-sanitizing consumer. Use `--strict` for a
  guaranteed-portable bundle.
- A heading cross-reference resolves to the bundle file that defines the heading
  (`[Widget-Basics](/other.md#widget-basics)`), falling back to a same-document
  anchor when no file defines it. The anchor is the slug GFM derives from the
  heading text, since Markdown headings carry no id; a consumer that derives
  another slug does not match it. A `</label>` reference by heading text (rather
  than id) is not resolved.
- Diagram fences (`mermaid`, `graphviz`, `d2`, ...) pass through as code fences
  and are reported: a plain-Markdown OKF consumer shows their source rather than
  a rendered diagram.
