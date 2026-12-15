# Changelog

All notable changes to this project are documented here.

## [Unreleased]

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
