// Line-based diff and three-way merge, used to fold changes made to the file on disk
// (by another program, typically an agent) into the document while it is being edited.

// Myers diff over arrays of lines. Returns the changed regions as hunks
// { aStart, aEnd, bStart, bEnd } (half-open line ranges in a and b).
export function diffLines(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
  const N = A.length, M = B.length;
  if (!N && !M) return [];
  const whole = [{ aStart: pre, aEnd: pre + N, bStart: pre, bEnd: pre + M }];
  if (!N || !M) return whole;

  const max = N + M, off = max + 1;
  const MAX_D = 2000;   // beyond this the diff is not worth computing; treat the middle as one hunk
  const trace = [];
  const v = new Int32Array(2 * max + 3);
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    if (d > MAX_D) return whole;
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { found = true; break; }
    }
  }
  // Walk the trace back, collecting the matched line pairs.
  const matches = [];
  let x = N, y = M;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d];
    const k = x - y;
    const prevK = (k === -d || (k !== d && vd[off + k - 1] < vd[off + k + 1])) ? k + 1 : k - 1;
    const prevX = vd[off + prevK], prevY = prevX - prevK;
    while (x > prevX && y > prevY) { x--; y--; matches.push([x, y]); }
    if (d > 0) { x = prevX; y = prevY; }
  }
  matches.reverse();
  const hunks = [];
  let pa = 0, pb = 0;
  for (const [ma, mb] of matches) {
    if (ma > pa || mb > pb) hunks.push({ aStart: pre + pa, aEnd: pre + ma, bStart: pre + pb, bEnd: pre + mb });
    pa = ma + 1; pb = mb + 1;
  }
  if (N > pa || M > pb) hunks.push({ aStart: pre + pa, aEnd: pre + N, bStart: pre + pb, bEnd: pre + M });
  return hunks;
}

// The markers are written into the file itself, where the other program (an agent) reads them
// with no other context, so each line says whose text follows and what to do about it.
export const CONFLICT_START = '<<<<<<< typed in the Literal editor';
export const CONFLICT_MID = '======= written to the file on disk';
export const CONFLICT_END = '>>>>>>> end of conflict: keep one version (or combine them) and delete these three marker lines';
export const isConflictMarker = (line) => line === CONFLICT_START || line === CONFLICT_MID || line === CONFLICT_END;

// Three-way merge of `theirs` into `ours`, both derived from `base` (arrays of lines).
// Returns edits against `ours` as { from, to, lines } line ranges, in ascending order.
// Where both sides changed the same lines, the edit wraps both versions in conflict markers
// so neither version is lost.
export function merge3(base, ours, theirs) {
  const ho = diffLines(base, ours).map((h) => ({ ...h, side: 'o' }));
  const ht = diffLines(base, theirs).map((h) => ({ ...h, side: 't' }));
  const all = [...ho, ...ht].sort((p, q) => p.aStart - q.aStart || p.aEnd - q.aEnd);
  // Hunks that change the same base lines form one cluster, as do two insertions at the
  // same point (their order would be ambiguous). Changes that merely touch are independent.
  const clusters = [];
  for (const h of all) {
    const c = clusters[clusters.length - 1];
    const empty = (r) => r.aStart === r.aEnd;
    if (c && (h.aStart < c.aEnd || (h.aStart === c.aEnd && empty(h) && empty(c)))) {
      c.aEnd = Math.max(c.aEnd, h.aEnd); c.hunks.push(h); h.cluster = c;
    } else {
      const nc = { aStart: h.aStart, aEnd: h.aEnd, hunks: [h] };
      clusters.push(nc); h.cluster = nc;
    }
  }
  const delta = (h) => (h.bEnd - h.bStart) - (h.aEnd - h.aStart);
  // Where base line L of cluster `c` sits in one side's lines: shift by every hunk of that
  // side that comes before it. The cluster's own hunks count only for its end position, and
  // an insertion sitting exactly at the cluster's end stays after it.
  const mapPos = (hunks, L, c, isEnd) => hunks.reduce((p, h) => {
    if (h.cluster === c) return isEnd ? p + delta(h) : p;
    return (h.aEnd < L || (h.aEnd === L && (h.aStart < L || !isEnd))) ? p + delta(h) : p;
  }, L);
  const edits = [];
  let conflicts = 0;
  for (const c of clusters) {
    const hasO = c.hunks.some((h) => h.side === 'o'), hasT = c.hunks.some((h) => h.side === 't');
    if (!hasT) continue;
    const oS = mapPos(ho, c.aStart, c, false), oE = mapPos(ho, c.aEnd, c, true);
    const tS = mapPos(ht, c.aStart, c, false), tE = mapPos(ht, c.aEnd, c, true);
    const theirLines = theirs.slice(tS, tE);
    if (!hasO) { edits.push({ from: oS, to: oE, lines: theirLines }); continue; }
    conflicts++;
    edits.push({ from: oS, to: oE, lines: [CONFLICT_START, ...ours.slice(oS, oE), CONFLICT_MID, ...theirLines, CONFLICT_END] });
  }
  return { edits, conflicts };
}

// Only the person may discard what the person typed. `edits` (from merge3) are about to be
// applied to `ours`; where one of them removes an open conflict block and the editor's side of
// that block is not all still there in the replacement, the edit is rewritten to keep both:
// the editor's side against whatever the disk now has. This is what stops a program that
// overwrites the file (without reading the conflict, or choosing its own side) from deleting
// text that undo could not bring back. Returns how many conflicts were kept open this way.
export function keepDroppedSides(ours, edits) {
  const blocks = [];   // { start, end } line range of each whole conflict block, and its editor side
  for (let i = 0, start = -1, mid = -1; i < ours.length; i++) {
    if (ours[i] === CONFLICT_START) { start = i; mid = -1; }
    else if (ours[i] === CONFLICT_MID && start >= 0) mid = i;
    else if (ours[i] === CONFLICT_END && mid >= 0) { blocks.push({ start, end: i + 1, mine: ours.slice(start + 1, mid) }); start = mid = -1; }
  }
  // A diff often removes one block as several small edits (lines inside it can match lines
  // elsewhere), so each block is judged on the whole of what its lines turn into: the edits
  // touching it are folded into one edit over their combined range.
  let kept = 0;
  const done = new Set();
  for (const first of blocks) {
    if (done.has(first)) continue;
    let lo = first.start, hi = first.end, group, touching;
    for (let grew = true; grew;) {
      grew = false;
      touching = edits.filter((e) => e.from < hi && e.to > lo);
      group = blocks.filter((b) => b.start < hi && b.end > lo);
      for (const r of [...touching.map((e) => [e.from, e.to]), ...group.map((b) => [b.start, b.end])]) {
        if (r[0] < lo) { lo = r[0]; grew = true; }
        if (r[1] > hi) { hi = r[1]; grew = true; }
      }
    }
    group.forEach((b) => done.add(b));
    if (!touching.length) continue;
    const out = [];
    let pos = lo;
    for (const e of touching) { out.push(...ours.slice(pos, e.from), ...e.lines); pos = e.to; }
    out.push(...ours.slice(pos, hi));
    if (out.includes(CONFLICT_START)) continue;   // the markers are still there, or this is a fresh conflict
    const have = new Set(out.map((l) => l.trim()));
    const dropped = group.filter((b) => b.mine.some((l) => l.trim() && !have.has(l.trim())));
    if (!dropped.length) continue;
    const merged = { from: lo, to: hi, lines: [CONFLICT_START, ...dropped.flatMap((b) => b.mine), CONFLICT_MID, ...out, CONFLICT_END] };
    edits.splice(edits.indexOf(touching[0]), touching.length, merged);
    kept += dropped.length;
  }
  return kept;
}

// Edits that touch (one ends on the line the next starts on) become one edit. They come out
// touching when the lines that separated two changes on disk were deleted in the editor, and
// the editor cannot apply them one by one: a deletion that runs to the end of the document also
// takes the line break before it, which the edit in front may already have removed.
export function joinTouching(edits) {
  const out = [];
  for (const e of edits) {
    const last = out[out.length - 1];
    if (last && e.from === last.to) { last.to = e.to; last.lines = [...last.lines, ...e.lines]; }
    else out.push({ ...e });
  }
  return out;
}

// Apply line edits to an array of lines (used for testing; the editor applies them as changes).
export function applyLineEdits(lines, edits) {
  const out = lines.slice();
  for (let i = edits.length - 1; i >= 0; i--) out.splice(edits[i].from, edits[i].to - edits[i].from, ...edits[i].lines);
  return out;
}
