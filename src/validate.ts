import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { FrontMatterError, splitFrontMatter } from './frontmatter.js';
import { RESERVED_FILES } from './import.js';
import { listMdFiles } from './files.js';
import { danglingLinks } from './links.js';

export type IssueSeverity = 'error' | 'warning';

export interface ValidationIssue {
  severity: IssueSeverity;
  /** Bundle file the issue is about, or null for a bundle-level issue. */
  file: string | null;
  code: string;
  message: string;
}

export interface ValidationReport {
  issues: ValidationIssue[];
  /** True when there are no error-severity issues. */
  ok: boolean;
}

function isReserved(file: string): boolean {
  return RESERVED_FILES.has(file);
}

/**
 * Validate an OKF bundle directory tree.
 *
 * Errors: front matter that cannot be read; a concept file missing the required
 * `type` front-matter key; a `.md`
 * link or reference definition that resolves to no file in the bundle. Warnings: a missing reserved
 * `index.md` / `log.md`. Reserved files are not required to carry a `type` or
 * to be link targets. Nested directories are supported; a relative link is
 * resolved against the referring file's directory.
 */
export function validateBundle(okfDir: string): ValidationReport {
  const issues: ValidationIssue[] = [];
  const files = listMdFiles(okfDir);
  const present = new Set(files);

  for (const reserved of RESERVED_FILES) {
    if (!present.has(reserved)) {
      issues.push({ severity: 'warning', file: null, code: 'missing-reserved', message: `bundle has no ${reserved}` });
    }
  }

  for (const file of files) {
    const dir = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    const src = readFileSync(join(okfDir, file), 'utf8');
    let body: string;
    try {
      const split = splitFrontMatter(src, 'markdown');
      body = split.body;
      if (!isReserved(file) && split.meta.type == null) {
        issues.push({ severity: 'error', file, code: 'missing-type', message: 'front matter is missing the required `type` key' });
      }
    } catch (error) {
      if (!(error instanceof FrontMatterError)) throw error;
      body = error.body;
      issues.push({ severity: 'error', file, code: 'invalid-frontmatter', message: error.message });
    }

    for (const target of danglingLinks(body, present, dir)) {
      issues.push({ severity: 'error', file, code: 'dangling-link', message: `link target ${target} is not in the bundle` });
    }
  }

  return { issues, ok: !issues.some((i) => i.severity === 'error') };
}
