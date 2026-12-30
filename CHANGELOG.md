# Changelog

All notable changes to this project are documented here.

## [Unreleased]

## [0.2.3] - 2026-12-31

### Breaking

- carve-okf needs Node.js 20.19 or later. Update Node.js first if you run 20.0 to 20.18 (#55).
- The commands refuse unknown options, options without a value and extra arguments, and exit with status 1 before they write anything. Correct scripts that pass one; until now it was ignored or misread (#43, #55).
- Export refuses an `index.crv` or `log.crv` in the root of the input directory, because the generated `index.md` and `log.md` overwrote it. Rename the source file (#46).

### Fixes

- Export no longer changes links, images and heading references inside code. File names with spaces, parentheses, `#` or `%` resolve, and a link to a heading in another file uses the anchor that heading has in the Markdown (#45).
- Import copies the images a document shows, and gives a link to a heading its Carve id back. Import and `validate` read reference definitions, and leave code and external URLs alone (#47).
- Strict mode keeps abbreviations, admonition titles, labels, captions and, with `--mode commonmark`, footnotes as text. It no longer stops on display math, line blocks and some snippets (#44).
- Front matter below an attribute line is read, and a Markdown body that starts with a thematic break stays text. Front matter that cannot be parsed is reported with its file name, and `validate` goes on with the other files (#49).
- The diagram report finds diagrams after a code fence that opens a list item (#48).
- A second export removes the documents and images that an earlier export of the same input wrote and that the input no longer gives. It lists its files in `.carve-okf.json` in the output directory; keep that file with the bundle (#51, #52, #54).
- `js-yaml` 4.3.3 or later is required, because crafted front matter can make older versions use quadratic CPU time or run out of memory (GHSA-52cp-r559-cp3m, GHSA-5p4m-2wfm-xmqj, GHSA-2883-xcg3-v3hh, GHSA-2xrw-5p2q-h55j) (#55, #56).
- The export report lists every loss of a document instead of only the first 100 (#56).
- OKF import and export are built on Carve 0.2.4, which updates `parse5` to 8.1.1 (GHSA-wp8c-jm64-5g84) (#56).

### Improvements

- Export expands includes such as `{{ part.crv }}` from files below the input directory. An include that cannot be read stays as its source line and is reported, and so does every include after the first 1,000 in a document (#50, #56).
- The library reports have new fields: `removed` for an export, and `assetsCopied` and `assetsMissing` for each imported document (#47, #51).

## [0.2.2] - 2026-12-15

### Improvements

- OKF import and export are built on Carve 0.2.2 (#42).

## [0.2.1] - 2026-12-12

### Fixes

- Require smol-toml 1.9.1 or later, so TOML front matter parses in linear time (GHSA-r4xh-jqrq-34v2) (#41).
- OKF import and export work with the published Carve 0.2.1 engine and its typed public API (#39).

### Improvements

- Require the published Carve 0.2.1 package instead of the release cut (#39).


## [0.2.0] - 2026-12-04
### Breaking

- Port to Carve 0.2: requires `@markup-carve/carve` 0.2 (#28). Markdown comes from `toMarkdown` of `@markup-carve/carve/export`, import from `importDocument` of `@markup-carve/carve/import`.
- `okfProfile()` returns a carve-okf profile (`isTypeAllowed`); Carve 0.2 has no custom `Profile`. Violations are `PortabilityViolation` objects with the node's `path`; `losses` are 0.2 `render-loss` diagnostics. New exports `portabilityViolations`, `degradeTree` and `formatViolation` (#28).
- Import writes YAML front matter with a bare `---`, the 0.2 canonical opener (#28).
- Examples use 0.2 syntax (braced highlight) (#28).

## [0.1.2] - 2026-11-12

Requires the Carve engine 0.1.16. Front matter follows the Carve opener rules, and import writes current canonical Carve.

### Fixes

- Export reads Carve front matter written with a format token (`---yaml`, `--- toml`, `---json`); import writes `---yaml` (#22).
- Import and validate read OKF Markdown front matter from a bare `---` or `+++` only, so a `---toml` first line stays body text (#24).

### Improvements

- Require `@markup-carve/carve` 0.1.16, from the npm registry (#23, #27).
- Export reads a first-line `---` with no closer as front matter to the end of the document (#23).
- Import turns GitHub alerts into admonitions and HTML comments into Carve comments, and writes `***` breaks, `|=` table headers and braced alignment (`|={>}`) (#23).
- Import no longer reads `data-djot-*` attribute carriers (markup-carve/carve#5735).

**Full Changelog**: https://github.com/markup-carve/carve-okf/compare/0.1.1...0.1.2

## [0.1.1] - 2026-10-24

OKF export reports denied destinations and current Markdown losses from the published Carve 0.1.14 renderer.

### Fixes

- Denied destinations appear in the export report instead of disappearing from its loss accounting (#18).

### Improvements

- Export reports current Markdown losses for containers, captions, attributes, and escaped raw HTML (#20).

**Full Changelog**: https://github.com/markup-carve/carve-okf/compare/0.1.0...0.1.1

## [0.1.0] - 2026-09-20

- Initial release: export a directory of Carve `.crv` documents to an Open
  Knowledge Format bundle (concept `.md` files with YAML front matter,
  `index.md`, git-derived `log.md`).
- Nested input directories are walked recursively and their structure is
  preserved in the bundle (and on import back to Carve) (#3).
- A heading cross-reference resolves to the bundle file that defines the
  heading (`[id](/other.md#id)`), falling back to a same-document anchor (#3).
- A heading reference is compared against the id exactly, so a case-only
  difference no longer resolves to another file's anchor (#9).
- Diagram fences (`mermaid`, `graphviz`, `d2`, ...) are detected and reported
  as source that a plain-Markdown consumer will not render (#3).
- `carve-okf export --report json` emits the full export report as JSON (#3).
- Reverse import: `carve-okf import` converts an OKF bundle back to Carve
  `.crv` documents, migrating each Markdown body through the engine's own
  Markdown importer and reporting import fidelity (#2).
- Bundle validation: `carve-okf validate` checks an OKF bundle for a required
  `type` on every concept, dangling internal links, and missing reserved files
  (#2).
- CLI subcommands `export`, `import`, and `validate` (the bare form remains an
  alias for `export`) (#2).
- Profile-based portability: non-portable constructs are reported from Carve's
  own feature profile combined with the Markdown renderer's raw-format loss
  report, with `gfm` and `commonmark` target modes.
- Lenient (HTML fallbacks) and `--strict` (degrade to text) rendering.
- YAML and TOML front-matter input, required `type` injection, cross-document
  link rewriting (dot-relative and titled forms), and collision-safe local
  asset copying.
