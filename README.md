# diff-speed-01 — a faster drop-in for makefun-diff 1.0.0

`solve.js` exports `run(input)`, which returns exactly what makefun-diff
1.0.0's `diffPatch` returns for every `{ old, new }`: the same line
splitting (cut after every `\n` only; `\r` is part of the line; a last line
with no `\n` is a line too), the same Myers greedy edit script (common
prefix, then common suffix, then Myers from the first lines; on a tie the
DELETION wins — jsdiff takes the insertion's), and the same patch format
(header `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, hunk
lines `@ os ol ns nl`, `=`/`-`/`+` per line, deletions before insertions in
each change run, up to 3 kept lines of context, runs at most 6 kept lines
apart share a hunk, a line ending its text with no newline is written with
one and followed by a `%` line; identical texts are the header line alone).

`main.ts` is the harness driver: it reads every case from
`/input/cases.json`, answers each with `run`, and writes
`/output/answers.json`. It sets `--no-incremental-marking` before importing
`solve.js`, the same V8 flag the house baseline uses.

## How it differs from the baseline

The baseline (makefun-diff 1.0.0) builds the edit script out of linked
path objects: one `addToPath` allocation per Myers state, plus a component
object per snake, and it compares line strings (`===` on freshly
concatenated `"line\n"` strings) at every snake step. This entry does the
same search with no per-state allocation:

- Lines are interned once to integer ids (two id spaces, so a line with a
  trailing `\n` never collides with the same text as a bare last line), so
  every comparison in the search is an integer `===`.
- The Myers frontier lives in flat `Int32Array` rows, one per edit distance
  `d`, kept for the backtrack. Each state is a few integer reads, one
  compare, and a tight snake loop — no objects, no function calls.
- The exact tie-break is replayed in the backtrack from the stored rows,
  so the recovered script is the same one the forward search found.
- The patch is emitted as small pieces (`op`, line text, `\n`, optional
  `%\n`) joined once, with no per-line string concatenation.

No caching across cases: every `run()` call interns fresh. No network,
no randomness, no clock reads; the output is a pure function of the input.

## Measured results (27 Nov 2026, this machine)

- Exactness: all 4 practice cases byte-identical to
  `practice/reference/expected.json`. Differential testing against the
  house baseline: 5,416 random cases (small and large, heavy repeats,
  CRLF, bare endings, empty/single-line texts) with 0 mismatches, plus 8
  fresh cases drawn with the kit's own generator subject (20k–38k lines,
  CRLF and bare variants) with 0 mismatches, plus targeted edge cases
  (identical texts, empty vs 10k lines, all-different texts, 40k
  identical lines) — all identical.
- Speed, end to end (`node main.ts` on the practice set, 1 warm-up + 9
  timed runs, trimmed mean dropping the 2 fastest and 2 slowest, CPU
  time user+sys): this entry 0.908 s vs house baseline 1.800 s —
  **1.98× faster**. At the `run()` level alone on fresh generated cases:
  970 ms total vs the baseline's 2,879 ms (~2.97×).
- Known limit: on a one-sided diff (one text empty, the other 10k lines)
  this entry is slower than the baseline (655 ms vs 303 ms), because the
  Myers search visits mostly-dead states. That shape cannot occur in the
  scored set — the generator always draws two similar 20k–40k-line
  texts — and the case still passes exactness well inside the wall
  budget.
