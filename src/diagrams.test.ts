import { describe, it, expect } from 'vitest';
import { findDiagramFences } from './diagrams.js';

describe('findDiagramFences', () => {
  it('finds a mermaid fence and reports its language and line', () => {
    const md = '# T\n\n```mermaid\ngraph TD\nA-->B\n```\n\ntext\n';
    const found = findDiagramFences(md);
    expect(found).toEqual([{ lang: 'mermaid', line: 3 }]);
  });

  it('ignores a plain code fence and a language token inside a block body', () => {
    const md = '```js\nconst mermaid = 1;\n```\n';
    expect(findDiagramFences(md)).toEqual([]);
  });

  it('finds multiple diagram languages', () => {
    const md = '```graphviz\nx\n```\n\n```d2\ny\n```\n';
    expect(findDiagramFences(md).map((d) => d.lang)).toEqual(['graphviz', 'd2']);
  });

  it('matches tilde fences too', () => {
    const md = '~~~mermaid\nx\n~~~\n';
    expect(findDiagramFences(md)).toEqual([{ lang: 'mermaid', line: 1 }]);
  });

  it('recognizes the full bundled language set', () => {
    for (const lang of ['wavedrom', 'abc', 'puml', 'plantuml', 'vega-lite', 'chart', 'dot']) {
      expect(findDiagramFences('```' + lang + '\nx\n```\n')).toEqual([{ lang, line: 1 }]);
    }
  });

  it('finds a diagram fence inside a block quote', () => {
    const md = '> text\n>\n> ```mermaid\n> graph TD\n> ```\n';
    expect(findDiagramFences(md)).toEqual([{ lang: 'mermaid', line: 3 }]);
  });

  it('finds a diagram fence inside a list item', () => {
    const md = '- item\n\n  ```d2\n  x\n  ```\n';
    expect(findDiagramFences(md)).toEqual([{ lang: 'd2', line: 3 }]);
  });

  it.each([
    ['- ```js\n  a\n  ```\n\n```mermaid\nx\n```\n', 5],
    ['1. ```js\n   a\n\n   ```\n2. ```mermaid\n   x\n   ```\n', 5],
    ['> - ```js\n>   a\n>   ```\n>\n> ```mermaid\n> x\n> ```\n', 5],
    ['- ```js\n  a\n\n```mermaid\nx\n```\n', 4],
  ])('sees the end of a fence that opens a list item in %j', (md, line) => {
    expect(findDiagramFences(md)).toEqual([{ lang: 'mermaid', line }]);
  });

  it('sees the end of a fence in a text with CRLF line ends', () => {
    expect(findDiagramFences('~~~js\r\nx\r\n~~~\r\n~~~mermaid\r\ny\r\n~~~\r\n')).toEqual([{ lang: 'mermaid', line: 4 }]);
  });

  it('keeps the list indentation after a fence is closed', () => {
    const head = '10. ~~~js\n    ~~~\n\n';
    expect(findDiagramFences(`${head}    ~~~~md\n    - ~~~mermaid\n      x\n      ~~~\n    ~~~~\n`)).toEqual([]);
    expect(findDiagramFences(`${head}    ~~~mermaid\n    x\n    ~~~\n`)).toEqual([{ lang: 'mermaid', line: 4 }]);
  });

  it('reports a fence in a text the importer refuses', () => {
    expect(findDiagramFences(`${'- '.repeat(300)}~~~mermaid\n`)).toEqual([{ lang: 'mermaid', line: 1 }]);
  });

  it.each([
    ['\uFEFF# T\n\n> ~~~mermaid\n> x\n> ~~~\n', [3]],
    [`> ${'~'.repeat(300)}mermaid\n`, [1]],
    ['> ~~~mermaid\r> ~~~\r> ~~~d2\r> ~~~\r', [1, 3]],
    ['~~~js\nx\n~~~\n<!--\n~~~mermaid\n~~~\n-->\n', []],
    ['---\n\nDiagram: Example\n\n> ~~~mermaid\n> x\n> ~~~\n\n---\n', [5]],
    ['x[^1]\n\n[^1]: ~~~mermaid\n    x\n    ~~~\n', [3]],
    ['x[^a\\]b]\n\n[^a\\]b]: ~~~mermaid\n    x\n    ~~~\n', [3]],
    ['x[^a\u00a0b]\n\n[^a\u00a0b]: ~~~mermaid\n    x\n    ~~~\n', [3]],
    [`[^two words]: ~~~mermaid\n\n${'- '.repeat(300)}text\n`, []],
    [`Use ~~~mermaid here.\n\n${'- '.repeat(300)}text\n`, []],
    ['~~~md\n~~~\u00a0\n~~~mermaid\n~~~\n', []],
  ])('agrees with the parser on %j', (md, lines) => {
    expect(findDiagramFences(md).map((fence) => fence.line)).toEqual(lines);
  });

  it('measures a tab in columns', () => {
    expect(findDiagramFences('- ~~~~md\n\tcontent\n  ~~~mermaid\n  x\n  ~~~\n  ~~~~\n')).toEqual([]);
  });

  it('keeps a fence open past an indented fence of its own body', () => {
    expect(findDiagramFences('- ````md\n  ```mermaid\n  x\n  ```\n  ````\n')).toEqual([]);
  });
});
