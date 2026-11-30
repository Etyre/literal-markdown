// Checks for src/table.js, which is plain data and needs no editor. Run by `npm test`.
import assert from 'node:assert/strict';
import { splitRow, cellAt, parseTable, formatTable, emptyTable, rowsFromText, addRow, removeRow, width } from '../src/table.js';

assert.deepEqual(splitRow('| a | b |'), ['a', 'b']);
assert.deepEqual(splitRow('a | b'), ['a', 'b']);
assert.deepEqual(splitRow('| a \\| b | c |'), ['a \\| b', 'c']);
assert.deepEqual(splitRow('|  |  |'), ['', '']);
assert.deepEqual(splitRow('| a | b'), ['a', 'b']);
assert.deepEqual(splitRow('|'), ['']);

assert.equal(cellAt('| a | b |', 0), 0);
assert.equal(cellAt('| a | b |', 2), 0);
assert.equal(cellAt('| a | b |', 6), 1);
assert.equal(cellAt('| a | b |', 9), 1 + 1);   // past the closing pipe; the caller clamps
assert.equal(cellAt('a | b', 4), 1);

assert.equal(parseTable(['| a |', 'not a delimiter']), null);
assert.equal(parseTable(['| a |']), null);

const t = parseTable(['| Name | Qty |', '|:--|--:|', '| apple | 3 |', '| fig |']);
assert.deepEqual(t.rows, [['Name', 'Qty'], ['apple', '3'], ['fig', '']]);
assert.deepEqual(t.align, ['left', 'right']);
const f = formatTable(t);
assert.deepEqual(f.lines, ['| Name  | Qty |', '| :---- | --: |', '| apple |   3 |', '| fig   |     |']);
assert.deepEqual(f.cells[1][1], { line: 2, from: 12, to: 13 });
assert.deepEqual(f.cells[2][1], { line: 3, from: 10, to: 10 });
// Formatting what was just formatted changes nothing.
assert.deepEqual(formatTable(parseTable(f.lines)).lines, f.lines);

const c = formatTable(parseTable(['| a | b |', '| :-: | --- |', '| wider | x |']));
assert.deepEqual(c.lines, ['|   a   | b   |', '| :---: | --- |', '| wider | x   |']);

// In a quote: the first line's marker belongs to the caller, the rest carry it.
const q = formatTable(parseTable(['| a | b |', '> |---|---|', '> | 1 | 2 |']));
assert.deepEqual(q.lines, ['| a   | b   |', '> | --- | --- |', '> | 1   | 2   |']);
assert.deepEqual(q.cells[1][0], { line: 2, from: 4, to: 5 });

// An emoji counts as two columns, and offsets stay in UTF-16 units.
const e = formatTable(parseTable(['| 😀 | b |', '|---|---|', '| long | c |']));
assert.deepEqual(e.lines, ['| 😀   | b   |', '| ---- | --- |', '| long | c   |']);
assert.equal(e.cells[0][1].from, e.lines[0].indexOf('b'));

assert.deepEqual(formatTable(emptyTable(2, 1)).lines, ['| Column 1 | Column 2 |', '| -------- | -------- |', '|          |          |']);

assert.deepEqual(rowsFromText('a\tb\n\nc\td|e'), [['a', 'b'], ['c', 'd\\|e']]);
assert.deepEqual(rowsFromText('a\tb \\| c \\ d'), [['a', 'b \\| c \\ d']]);   // text that is already Markdown keeps its escapes
assert.equal(rowsFromText('First paragraph.\nSecond has a\ttab.'), null);

// Only spaces and tabs are padding: a non-breaking space in a cell is text.
assert.deepEqual(splitRow('| \u00a0 | \u3000x |'), ['\u00a0', '\u3000x']);
// Each line keeps its own prefix, and a new row copies its neighbour's.
const p = parseTable(['| a |', '> |---|', '>   | 1 |', '| 2 |'], [0, 2, 4, 0]);
addRow(p, 2);
assert.deepEqual(formatTable(p).lines, ['| a   |', '> | --- |', '>   | 1   |', '>   |     |', '| 2   |']);
assert.equal(removeRow(p, 2), '>   ');
// With the parser saying a row has no prefix, a cell may start with >.
assert.deepEqual(parseTable(['| a | b |', '|---|---|', '    > x | y'], [0, 0, 0]).rows[1], ['> x', 'y']);
assert.equal(width('日本語'), 6);
assert.equal(width('e\u0301e\u0301'), 2);
assert.equal(width('👨‍👩‍👧'), 2);
// Too many rows for Math.max(...rows).
const big = { prefixes: Array(200000).fill(''), align: ['', ''], rows: Array.from({ length: 200000 }, (_, i) => [String(i), 'x']) };
assert.equal(formatTable(big).lines.length, 200001);
assert.deepEqual(rowsFromText('a, b\nc, d'), [['a', 'b'], ['c', 'd']]);
assert.equal(rowsFromText('Hello, world'), null);
assert.equal(rowsFromText('one, two\nthree'), null);
assert.equal(rowsFromText('plain\nlines'), null);
console.log('table checks passed');
