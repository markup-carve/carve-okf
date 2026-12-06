# carve-okf

[![CI](https://img.shields.io/github/actions/workflow/status/markup-carve/carve-okf/ci.yml?branch=main&label=CI)](https://github.com/markup-carve/carve-okf/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@markup-carve/carve-okf)](https://www.npmjs.com/package/@markup-carve/carve-okf)
[![License](https://img.shields.io/github/license/markup-carve/carve-okf)](LICENSE)

`carve-okf` exports [Carve](https://markup-carve.github.io/carve/) documents to Open Knowledge Format (OKF) bundles for readers and tools that use Markdown. It reports Carve constructs that cannot be represented portably in Markdown.

## Install

Requires Node.js 20 or newer and `@markup-carve/carve` 0.2.

```bash
npm install -g @markup-carve/carve-okf
```

## Usage

Export the included Carve examples to an OKF bundle:

```bash
carve-okf export examples/input/ bundle/
```

The bundle contains Markdown concept files with YAML front matter, `index.md`, and `log.md`. The command reports constructs that may lose meaning in Markdown.

## Documentation

- [Carve documentation](https://markup-carve.github.io/carve/)
- [CLI, library, and portability reference](docs/reference.md)
