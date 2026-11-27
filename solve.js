// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
//
// Same answer, byte for byte, on every input { old, new }: the same line
// splitting (cut after every "\n" only; "\r" is part of the line; a last line
// with no "\n" is a line too), the same Myers greedy edit script (common
// prefix, then common suffix, then Myers from the first lines; on a tie the
// DELETION wins), and the same patch format (header line, hunks with up to 3
// kept lines of context, runs at most 6 kept lines apart share a hunk, a
// line ending its text with no newline is written with one and followed by
// a "%" line; identical texts are the header line alone).
//
// Speed comes from doing the same search with no per-state allocation:
// lines are interned once to integer ids (two id spaces, so a line with a
// trailing "\n" never collides with the same text as a bare last line), the
// Myers frontier lives in flat Int32Array rows (one per edit distance d,
// kept for the backtrack), the snake-following loop compares integers, and
// the patch is emitted as small pieces joined once, with no per-line string
// concatenation. No caching across cases: every run() call interns fresh.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** Intern the lines of one text. Returns { parts, ids, n, bare }. */
function tokenize(text, mapNL, mapBare, bareBase) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const ids = new Int32Array(last + 1);
  let n = 0;
  for (let i = 0; i < last; i++) {
    const s = parts[i];
    let id = mapNL.get(s);
    if (id === undefined) {
      id = mapNL.size;
      mapNL.set(s, id);
    }
    ids[n++] = id;
  }
  let bare = false;
  if (parts[last] !== '') {
    const s = parts[last];
    let id = mapBare.get(s);
    if (id === undefined) {
      id = bareBase + mapBare.size;
      mapBare.set(s, id);
    }
    ids[n++] = id;
    bare = true;
  }
  return { parts, ids, n, bare };
}

/**
 * The runs of the edit script of a into b, [{ kind, count }] in order, by
 * makefun-diff's rule: Myers's greedy search, deletion winning every tie,
 * no candidate past either text's end, snakes followed to their end, the
 * first path to reach both ends. a and b are Int32Arrays of line ids.
 */
function editRuns(a, b, n, m) {
  if (n === 0 && m === 0) return [];
  const rows = [];
  // d = 0: the snake from (0, 0).
  let row0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) { x++; y++; }
  row0[0] = x;
  rows.push(row0);
  if (x >= n && y >= m) return x > 0 ? [{ kind: KEEP, count: x }] : [];

  const maxEdit = n + m;
  let D = -1;
  let kF = 0;
  outer: for (let d = 1; d <= maxEdit; d++) {
    const prev = rows[d - 1];
    const plen = prev.length;
    const row = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      // Deletion candidate: the (d-1)-path on diagonal k-1, index k+d-2.
      // Insertion candidate: the (d-1)-path on diagonal k+1, index k+d.
      // di is below range only at k=-d, ii above range only at k=d.
      const di = k + d - 2;
      const ii = k + d;
      const delX = di >= 0 ? prev[di] : -1;
      const insX = ii < plen ? prev[ii] : -1;
      const canDel = delX >= 0 && delX < n;
      const canIns = insX >= 0 && insX - k - 1 < m;
      if (!canDel && !canIns) { row[k + d] = -1; continue; }
      // Furthest into the old text wins; the deletion wins the tie.
      let xx = canDel && (!canIns || delX + 1 >= insX) ? delX + 1 : insX;
      let yy = xx - k;
      while (xx < n && yy < m && a[xx] === b[yy]) { xx++; yy++; }
      row[k + d] = xx;
      if (xx >= n && yy >= m) { rows.push(row); D = d; kF = k; break outer; }
    }
    rows.push(row);
  }

  // Backtrack from (D, kF), replaying the same choice at every step.
  const rev = [];
  let d = D;
  let k = kF;
  x = rows[D][kF + D];
  while (d > 0) {
    const prev = rows[d - 1];
    const plen = prev.length;
    const di = k + d - 2;
    const ii = k + d;
    const delX = di >= 0 ? prev[di] : -1;
    const insX = ii < plen ? prev[ii] : -1;
    const canDel = delX >= 0 && delX < n;
    const canIns = insX >= 0 && insX - k - 1 < m;
    let xPre;
    let kind;
    let kPrev;
    if (canDel && (!canIns || delX + 1 >= insX)) {
      xPre = delX + 1; kind = DELETE; kPrev = k - 1;
      x = delX;
    } else {
      xPre = insX; kind = INSERT; kPrev = k + 1;
      x = insX;
    }
    const snake = rows[d][k + d] - xPre;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind, count: 1 });
    k = kPrev;
    d--;
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // One shared id space per call: equal lines (code units, newline included)
  // share an id. Bare last lines live in a second space starting far above
  // any id the first space can reach, so "foo" (bare) never equals "foo\n".
  const mapNL = new Map();
  const mapBare = new Map();
  const bareBase = 1 << 30;
  const A = tokenize(input.old, mapNL, mapBare, bareBase);
  const B = tokenize(input.new, mapNL, mapBare, bareBase);
  const n = A.n;
  const m = B.n;
  const aIds = A.ids;
  const bIds = B.ids;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const mid = editRuns(
    aIds.subarray(prefix, n - suffix),
    bIds.subarray(prefix, m - suffix),
    n - prefix - suffix,
    m - prefix - suffix,
  );
  for (let i = 0; i < mid.length; i++) runs.push(mid[i]);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const aParts = A.parts;
  const bParts = B.parts;
  const aBare = A.bare;
  const bBare = B.bare;
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) {
        out.push('=', aParts[at], '\n');
        if (aBare && at === n - 1) out.push('%\n');
      }
      for (let i = 0; i < c.dels; i++) {
        const li = c.o + i;
        out.push('-', aParts[li], '\n');
        if (aBare && li === n - 1) out.push('%\n');
      }
      for (let i = 0; i < c.ins; i++) {
        const li = c.p + i;
        out.push('+', bParts[li], '\n');
        if (bBare && li === m - 1) out.push('%\n');
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      out.push('=', aParts[at], '\n');
      if (aBare && at === n - 1) out.push('%\n');
    }
  }
  return out.join('');
}
