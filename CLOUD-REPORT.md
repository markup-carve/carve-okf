# Report: carve-okf issues 57 and 53

Base: `origin/main` at 2b3b8ce, which is the same tree as the tag 0.2.3.

## What changed

1. **Keep files that an include past a limit can use** (issue 57, all three points). When Carve leaves an include out because of its limits (1,000 includes, 8 MB of included text, 16 levels), the export removes no image. It also removes no document when the bundle lies in the input directory. In every other place no include can reach a document of the bundle, so a deleted document is still removed. The search for files behind other failed includes reads the text of a file instead of its tree, so it also finds an include that only a selection of lines turns into one. It stops after 1,000 reads or 8 MB per document; then the same rule applies.
2. **Name the limit that keeps an include from being expanded** (issue 57). The loss keeps its code `include-unresolved`; only the message changes, to the one Carve has for it.
3. **Remove the leftover output of a renamed input directory** (issue 53). `.carve-okf.json` has a new field `folders` with the device, inode and birth time of each input directory. A rename keeps these three. When they match, the renamed directory counts as the same input, also after only the output directory moved. When they do not match and the old directory is gone, nothing is removed and the report names each file.
4. **Write an imported document once when only its links change** (issue 53, import time).

New in the library and in `--report json`: `kept`, a list of `{ file, reason }`. The command prints a line `Kept <file>, which an earlier export wrote: <reason>`. `docs/reference.md` is updated.

## Changelog lines

- Export keeps the images and documents that a document with more includes than Carve expands can still use, and the report names them as `kept`. Before, a second export removed them.
- The export report names the limit when a document has more than 1,000 includes, instead of saying that the include could not be resolved.
- After an input directory was renamed or moved on the same disk, the next export removes what it no longer gives. Where the rename is not certain, the files stay and the report names them.
- Import is faster for documents that link to other files of the bundle, because it no longer writes them twice.

## Repro of issue 57

`in/part.inc` holds `![p](assets/p.png)`, and `in/filler.inc` holds `F`.

```bash
echo '{{ part.inc }}' > in/a.crv
node dist/cli.js export in out
node -e 'require("fs").writeFileSync("in/a.crv", "{{ filler.inc }}\n\n".repeat(1000) + "{{ part.inc }}\n")'
node dist/cli.js export in out
```

Second export before:

```
  - dropped: Include "part.inc" could not be resolved.

Removed assets/p.png, which an earlier export wrote
```

Second export after; `out/assets/p.png` and `in/assets/p.png` are both there:

```
  - dropped: Include "part.inc" was not expanded: the document reaches the cap of 1000 includes.

Kept assets/p.png, which an earlier export wrote: a.crv has more includes than an export follows, and one of them may use it
```

Repro of the renamed directory: export `in`, rename `in` to `docs`, delete one document with an image, export `docs`. Before: `removed: []`. After: `removed: ["assets/p.png", "new/b.md"]`.

## Tests

- `npm run check`: passes. `npm run build`: passes. The repository has no lint script.
- All test files, run in two parts: 299 passed, 7 skipped. Base: 277 passed, 7 skipped. The skipped tests need a user other than root or another platform.
- `src/manifest.test.ts` and `src/lock.test.ts` once more as the user `nobody`: 64 passed, 0 skipped.
- New tests that fail on 0.2.3: 9 in `src/include-limits.test.ts`, 5 in `src/manifest.test.ts`, 3 of 9 in `src/import-write.test.ts`. The other 6 there pin that the output stays the same where the writer has to run again.
- Each change to the removal has tests that the source files and files of other origin stay.

**One expectation changed.** `takes a renamed input directory for another input` expected that the files of a renamed directory stay. The task asks for the opposite. It is replaced by tests for the certain case (removed), the uncertain case (kept and named), and changed or foreign files (kept).

## Output before and after

- All 1,322 `.md` and `.crv` files of the spec repository (1,310 imported, 12 exported, each on its own; the files a document links to were added as small stubs): 0 differences in written files and in reports. Not compared: the time stamp in `log.md`, `.carve-okf.json`, which has the new field, and the new report field `kept`.
- `docs` of the spec repository imported as one bundle, 104 documents: 0 differences in files and report.

## Time

Median of 15 runs in ms of processor time, versions in turn in one process, `node --single-threaded`, Node.js 22.24.0; the lowest run is in brackets. `perf` and `valgrind` are not in the container, so there are no instruction counts. The machine was noisy: differences under about 10 % mean nothing here.

Import:

| Input | 0.2.2 | 0.2.2 code with Carve 0.2.4 | 0.2.3 = main | now |
| --- | --- | --- | --- | --- |
| 128 KB ordinary, external links only | 342 (226) | 258 (194) | 272 (206) | 254 (197) |
| the same, links to another file | 358 (233) | 244 (193) | 325 (259) | 261 (211) |
| the same, links to headings of a second 128 KB file | 700 (471) | 509 (382) | 531 (451) | 487 (404) |
| 300 small files linked in a ring | 892 (576) | 583 (508) | 779 (721) | 654 (629) |
| one small section repeated to 128 KB | one run only | 783 (528) | 822 (559) | 830 (590) |

- Main is not slower than 0.2.2 in total; a newer Carve hides the cost. With the same Carve, 0.2.3 was 1.3 times slower for documents with links between files. The reason was the second write, and that is fixed.
- The 300 small files are still about 1.1 times slower than the 0.2.2 code with the same Carve. Import now looks up the heading ids behind each `#anchor`, which 0.2.2 did not do.
- The repeated section did not get faster.

Export:

| Input | 0.2.3 | now |
| --- | --- | --- |
| 128 KB ordinary | 50 (36) | 45 (38) |
| `{{ part.inc }}` of the issue repeated to 128 KB | 112 (90) | 119 (112) |
| 128 KB of includes of different missing files | 203 (185) | 84 (70) |

The last one is faster because the search stops at its limit. The second one walks the tree once more to name the limit.

## Points that did not match

- Issue 53, renamed source folder **inside** the input directory: does not reproduce. 0.2.3 removes its documents (`removed: ["old/b.md"]`). Only the empty directory stays, as the reference says. Only the renamed **input** directory was open.
- Issue 53, "1.1 to 1.9 times slower than in the last release": main and 0.2.3 are the same code, so 0.2.2 was measured too. The factor is not there against 0.2.2 as released; see above.
- Spec: C2-N-064, C2-N-065 and C2-N-067 name three limits. The issue names only the 1,000 includes, but the cause is the same for all three, so all are handled.

## Still open

- A document that fails more than 100 includes counts as one that passes a limit, because Carve lists only 100 failures. Its export then keeps images, and says so, although no limit may be involved.
- A list that 0.2.3 wrote holds no directory ids. Where a directory was renamed before the first export with this version, its files stay and are named. The same holds after a fresh checkout, a copy, or a file system without birth times.
- `folders` differs between machines, so a bundle kept in version control shows a changed line when another machine exports it.
- Not run: Node.js 20 and 24, which CI also uses, and Windows.

DONE
