import { describe, it, expect } from 'vitest';
import { parse } from '@markup-carve/carve';
import { toMarkdown } from '@markup-carve/carve/export';
import { okfProfile, degradeTree } from './profile.js';
import { renderBody } from './render.js';

const strict = (src: string, mode: 'gfm' | 'commonmark' = 'gfm') => renderBody(src, { mode, strict: true }).markdown;

describe('strict mode keeps the readable text', () => {
  it.each(['gfm', 'commonmark'] as const)('writes display math as its source text in %s mode', (mode) => {
    expect(strict('$$`x`\n', mode)).toBe('x\n');
  });

  it('writes a line block as one paragraph with hard breaks', () => {
    expect(strict('::: |\nOne {=a=}\nTwo\n:::\n')).toBe('One a\\\nTwo\n');
  });

  it('keeps the spelling of an abbreviation', () => {
    expect(strict('*[HTML]: Hyper Text\n\nUse HTML now.\n')).toBe('Use HTML now.\n');
    expect(strict('*[HTML]: Hyper Text\n\nHTML\n')).toBe('HTML\n');
  });

  it('keeps the title and the label of an admonition', () => {
    expect(strict('::: warning "Title {=x=}" [Hint]\nKeep\n:::\n')).toBe('**Title x**\n\n**Hint**\n\nKeep\n');
  });

  it('keeps a table caption in commonmark mode', () => {
    expect(strict('|= Name |= Value |\n| a | b |\n^ Table title\n', 'commonmark')).toBe('Name | Value\n\na | b\n\nTable title\n');
  });

  it('reads a block list past its leading comment', () => {
    expect(strict('%% c\n\n::: note\nBody\n:::\n')).toBe('Body\n');
  });

  it('degrades an inline node after a leading snippet use', () => {
    expect(strict('{$s}: a\n\n{{ $s }} and {=x=}\n')).toBe('a and x\n');
  });
});

describe('strict commonmark mode writes footnotes as text', () => {
  it('writes the reference as its key and the note at the end', () => {
    const src = 'Hi[^a].\n\n[^a]: Note\n\n    More\n\nLast.\n';
    expect(strict(src, 'commonmark')).toBe('Hi[a\\].\n\nLast.\n\n[a\\]: Note\n\nMore\n');
  });

  it('keeps a note that opens with another block', () => {
    expect(strict('Hi[^a].\n\n[^a]:\n    ```\n    x\n    ```\n', 'commonmark')).toContain('```\nx\n```');
  });

  it('writes an inline footnote in parentheses', () => {
    expect(strict('Hi^[Note].\n', 'commonmark')).toBe('Hi(Note).\n');
  });

  it('keeps a snippet that holds only a footnote reference', () => {
    const src = '{$s}: [^n]\n\n{{ $s }} and {{ $s }}.\n\n[^n]: Note\n';
    expect(strict(src, 'commonmark')).toBe('[n\\] and [n\\].\n\n[n\\]: Note\n');
  });

  it('leaves footnotes alone in gfm mode', () => {
    expect(strict('Hi[^a].\n\n[^a]: Note\n')).toBe('Hi[^a].\n\n[^a]: Note\n');
  });
});

describe('degradeTree with the strip action', () => {
  it('removes a snippet whose content is removed, with its uses', () => {
    const tree = parse('{$s}: {=x=}\n\nA {{ $s }}B\n');
    expect(toMarkdown(degradeTree(tree, okfProfile('gfm', 'strip'))).output).toBe('A B\n');
  });
});
