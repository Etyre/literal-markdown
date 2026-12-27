// Markdown (GFM) tables as plain data: read the lines of a table into rows of cells, change
// them, and write them back with the columns lined up. No editor in here, so it can be
// tested with plain Node (test/table-check.mjs). renderer.js holds the commands.
//
// A table is { rows, prefixes, align }:
//   rows      rows[0] is the header; every row has the same number of cells, each trimmed
//   align     per column: '', 'left', 'right' or 'center' (the colons of the delimiter row)
//   prefixes  what each row's line starts with before the table (indentation, or `> ` in a
//             quote), kept exactly as it was; prefixes[0] is the delimiter line's, since
//             the header's own prefix belongs to the caller (the parser's Table node starts
//             after it). A new row copies its neighbour's.

// The indentation and quote markers a table line starts with, for callers that have no
// parser to ask. A guess: in a table that is not in a quote, a cell may itself start with `>`.
export const prefixOf = (line) => /^[ \t]*(?:>[ \t]?)*/.exec(line)[0];
// Only spaces and tabs are padding. String.trim() would also eat a non-breaking space that
// someone put in a cell on purpose.
const trim = (s) => s.replace(/^[ \t]+|[ \t]+$/g, '');

// A pipe splits cells unless a backslash escapes it. GFM does this even inside code spans.
function pipes(text) {
  const at = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '|') at.push(i);
  }
  return at;
}

export function splitRow(text) {
  let s = trim(text);
  if (s.startsWith('|')) s = s.slice(1);
  const at = pipes(s);
  if (at.length && trim(s.slice(at[at.length - 1] + 1)) === '') s = s.slice(0, at[at.length - 1]);   // the closing pipe
  const cells = [];
  let from = 0;
  for (const p of pipes(s)) { cells.push(trim(s.slice(from, p))); from = p + 1; }
  cells.push(trim(s.slice(from)));
  return cells;
}

// Which cell of a row a column of its text (after the prefix) falls in.
// Where a row's pipes and cells are, as offsets into its text (the row's own text, after any
// quote marker). A cell runs from one pipe to the next, padding included; what stands before
// an opening pipe or after a closing one is not a cell.
export function rowParts(text) {
  const at = pipes(text), cells = [];
  let from = 0;
  for (const p of [...at, text.length]) { cells.push({ from, to: p }); from = p + 1; }
  if (at.length && trim(text.slice(0, at[0])) === '') cells.shift();
  if (at.length && cells.length && trim(text.slice(at[at.length - 1] + 1)) === '') cells.pop();
  return { pipes: at, cells };
}

export function cellAt(text, col) {
  const lead = /^[ \t]*/.exec(text)[0].length;
  const n = pipes(text).filter((p) => p < col).length;
  return Math.max(0, text[lead] === '|' ? n - 1 : n);
}

const DELIM = /^:?-+:?$/;

// lines[0] must already be without its prefix. prefixLens[i] is how much of lines[i] is
// prefix, from the parser where there is one. Null if this is not a table.
export function parseTable(lines, prefixLens = lines.map((l, i) => (i ? prefixOf(l).length : 0))) {
  if (lines.length < 2) return null;
  const marks = splitRow(lines[1].slice(prefixLens[1]));
  if (!marks.every((m) => DELIM.test(m))) return null;
  const rows = [splitRow(lines[0])], prefixes = [lines[1].slice(0, prefixLens[1])];
  for (let i = 2; i < lines.length; i++) { rows.push(splitRow(lines[i].slice(prefixLens[i]))); prefixes.push(lines[i].slice(0, prefixLens[i])); }
  const align = marks.map((m) => (m.startsWith(':') && m.endsWith(':') && m.length > 1 ? 'center' : m.endsWith(':') ? 'right' : m.startsWith(':') ? 'left' : ''));
  return square({ rows, prefixes, align });
}

// Every row and the alignment list brought to the same number of columns.
export function square(t) {
  let n = Math.max(1, t.align.length);
  for (const r of t.rows) n = Math.max(n, r.length);
  for (const r of t.rows) while (r.length < n) r.push('');
  while (t.align.length < n) t.align.push('');
  return t;
}

// An empty row at index `at` (1 or more: nothing goes above the header), and its removal.
export function addRow(t, at) {
  t.rows.splice(at, 0, Array(t.align.length).fill(''));
  t.prefixes.splice(at, 0, t.prefixes[Math.min(at, t.prefixes.length) - 1]);
}
export function removeRow(t, at) {
  t.rows.splice(at, 1);
  return t.prefixes.splice(at, 1)[0];
}

// How many columns of a fixed-width font a string takes, near enough: one per visible
// character (an accent written as a separate combining mark, or the parts of a joined emoji,
// add nothing), two for CJK and emoji.
const graphemes = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const WIDE = /^[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\p{Extended_Pictographic}]/u;
export function width(s) {
  if (/^[\x20-\x7e]*$/.test(s)) return s.length;
  let w = 0;
  for (const g of graphemes ? Array.from(graphemes.segment(s), (x) => x.segment) : [...s]) w += WIDE.test(g) ? 2 : 1;
  return w;
}

// The table's lines, and for each cell where its text sits: cells[row][col] = { line, from, to },
// with from and to as columns of that line. An empty cell is the one column after `| `.
export function formatTable(t) {
  square(t);
  const n = t.align.length;
  const w = t.align.map((_, c) => { let m = 3; for (const r of t.rows) m = Math.max(m, width(r[c])); return m; });
  const lines = [], cells = [];
  const delim = t.align.map((a, c) => (a === 'left' || a === 'center' ? ':' : '-') + '-'.repeat(w[c] - 2) + (a === 'right' || a === 'center' ? ':' : '-'));
  t.rows.forEach((row, r) => {
    let line = (r === 0 ? '' : t.prefixes[r]) + '|';
    const where = [];
    for (let c = 0; c < n; c++) {
      const gap = w[c] - width(row[c]);
      const left = t.align[c] === 'right' ? gap : t.align[c] === 'center' ? Math.floor(gap / 2) : 0;
      const from = line.length + 1 + (row[c] ? left : 0);
      where.push({ line: r === 0 ? 0 : r + 1, from, to: from + row[c].length });
      line += ` ${' '.repeat(left)}${row[c]}${' '.repeat(gap - left)} |`;
    }
    lines.push(line);
    cells.push(where);
    if (r === 0) lines.push(`${t.prefixes[0]}| ${delim.join(' | ')} |`);
  });
  return { lines, cells };
}

export function emptyTable(cols, bodyRows, prefix = '') {
  return {
    prefixes: Array(bodyRows + 1).fill(prefix),
    align: Array(cols).fill(''),
    rows: [Array.from({ length: cols }, (_, c) => `Column ${c + 1}`), ...Array.from({ length: bodyRows }, () => Array(cols).fill(''))],
  };
}

// Rows from selected text that is already a grid: lines that all have the same number of
// tabs (copied from a spreadsheet), or of commas. Null for anything else: one tab or comma
// somewhere in a few paragraphs is not a column. Pipes are escaped, unless they already are.
export function rowsFromText(text) {
  const lines = text.split('\n').filter((l) => l.trim());
  if (!lines.length) return null;
  const same = (sep) => { const n = lines.map((l) => l.split(sep).length - 1); return n[0] > 0 && n.every((c) => c === n[0]); };
  const sep = same('\t') ? '\t' : lines.length > 1 && same(',') ? ',' : null;
  if (!sep) return null;
  const escape = (c) => { let out = '', from = 0; for (const p of pipes(c)) { out += `${c.slice(from, p)}\\`; from = p; } return out + c.slice(from); };
  return lines.map((l) => l.split(sep).map((c) => escape(trim(c))));
}
