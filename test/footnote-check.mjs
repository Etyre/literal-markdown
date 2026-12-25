// Checks for src/footnote.js: the parser addition and the numbering. Run by `npm test`.
import assert from 'node:assert/strict';
import { parser, GFM } from '@lezer/markdown';
import { footnotes, numbering, relabel, renumber, noteSlot } from '../src/footnote.js';

const md = parser.configure([GFM, footnotes]);
// Every reference and note the parser finds, as the editor collects them.
function list(doc) {
  const refs = [], defs = [];
  md.parse(doc).iterate({ enter(n) {
    if (n.name !== 'FootnoteReference' && n.name !== 'FootnoteDefinition') return;
    const l = n.node.getChild('FootnoteLabel');
    (n.name === 'FootnoteReference' ? refs : defs).push({ label: doc.slice(l.from, l.to), from: l.from, to: l.to, start: n.from, end: n.to, text: doc.slice(n.from, n.to) });
  } });
  return { refs, defs };
}
const apply = (doc, changes) => [...changes].sort((a, b) => b.from - a.from).reduce((d, c) => d.slice(0, c.from) + c.insert + d.slice(c.to ?? c.from), doc);
const names = (doc) => { const out = []; md.parse(doc).iterate({ enter(n) { out.push(n.name); } }); return out; };

// ---- What is and is not a footnote
let l = list('A[^1] b[^note] [TODO] `[^2]` [a[^3]](http://x.y) [^ 4] [^] [^a^b]\n\n[^1]: word\n[^note]: Some *long* note\ncontinued\n\n    [^5]: code\n\n```\n[^6]: fenced\n```\n\nnot at the start [^7]: of a paragraph');
assert.deepEqual(l.refs.map((r) => r.label), ['1', 'note', '3', '7']);
assert.deepEqual(l.defs.map((d) => d.text), ['[^1]: word', '[^note]: Some *long* note\ncontinued']);
// A one-word note is not taken for a link definition, and a note keeps its inline markup.
assert.ok(!names('[^1]: word').includes('LinkReference'));
assert.ok(names('[^1]: *a*').includes('Emphasis'));
// In a quote and in a list item; a quoted note of two lines keeps the second line's marker.
l = list('> [^1]: quoted\n> more\n\n- [^2]: item');
assert.deepEqual(l.defs.map((d) => d.text), ['[^1]: quoted\n> more', '[^2]: item']);
assert.ok(names('> [^1]: quoted\n> more').filter((n) => n === 'QuoteMark').length === 2);
// A note of two lines is one note even when its first line could be a link definition.
assert.deepEqual(list('[^1]: word\nmore\n\nx').defs.map((d) => d.text), ['[^1]: word\nmore']);
assert.ok(!names('[^1]: word\nmore\n\nx').includes('LinkReference'));
// A note directly under a paragraph is still a note, and a rule under a note is a rule.
assert.deepEqual(list('text\n[^1]: note').defs.map((d) => d.text), ['[^1]: note']);
assert.ok(names('[^1]: note\n---').includes('HorizontalRule'));
// An empty note, and one that ends the document.
assert.deepEqual(list('[^1]:').defs.map((d) => d.text), ['[^1]:']);
assert.deepEqual(list('[^1]: ').defs.map((d) => d.label), ['1']);
// A very long label is not searched for ever.
assert.equal(list(`[^${'x'.repeat(5000)}]`).refs.length, 0);

// ---- Numbering
l = list('a[^2] b[^1] c[^2] d[^x]\n\n[^1]: one\n[^2]: two\n[^x]: named\n[^9]: orphan');
let n = numbering(l.refs, l.defs);
assert.deepEqual([...n.map], [['2', '1'], ['1', '2'], ['9', '3']]);
assert.equal(n.number, null);
assert.equal(apply('a[^2] b[^1] c[^2] d[^x]\n\n[^1]: one\n[^2]: two\n[^x]: named\n[^9]: orphan', relabel(l.refs, l.defs, n.map)),
  'a[^1] b[^2] c[^1] d[^x]\n\n[^2]: one\n[^1]: two\n[^x]: named\n[^3]: orphan');
// A new reference between two others takes the number of the one after it.
const D = 'a[^1] b c[^2]\n\n[^1]: one\n[^2]: two';
l = list(D);
n = numbering(l.refs, l.defs, 7);
assert.equal(n.number, 2);
assert.deepEqual([...n.map], [['1', '1'], ['2', '3']]);
assert.equal(numbering(l.refs, l.defs, 0).number, 1);
assert.equal(numbering(l.refs, l.defs, 13).number, 3);
// Right before a reference it comes first; a second reference to a note already counted does not count again.
assert.equal(numbering(l.refs, l.defs, 9).number, 2);
l = list('a[^1] b[^1] c\n\n[^1]: one');
assert.equal(numbering(l.refs, l.defs, 12).number, 2);
// A note nothing refers to is numbered after the new one.
l = list('a\n\n[^1]: orphan');
n = numbering(l.refs, l.defs, 1);
assert.equal(n.number, 1);
assert.deepEqual([...n.map], [['1', '2']]);
// No footnotes at all.
assert.deepEqual(numbering([], [], 0), { map: new Map(), number: 1 });
assert.deepEqual(relabel([], [], new Map()), []);

// ---- Where a new note goes
l = list(D);
n = numbering(l.refs, l.defs, 7);
assert.equal(noteSlot(l.defs, n.map, 2).after.label, '1');
n = numbering(l.refs, l.defs, 0);
assert.equal(noteSlot(l.defs, n.map, 1).before.label, '1');
assert.equal(noteSlot([], new Map(), 1), null);
l = list('a\n\n[^x]: named');
assert.equal(noteSlot(l.defs, numbering(l.refs, l.defs, 1).map, 1), null);

// ---- Renumbering puts the notes in order too
const R = 'a[^3] b[^1] c[^x]\n\n[^1]: one\n[^x]: named\n[^3]: three\nmore\n[^7]: orphan';
l = list(R);
assert.equal(apply(R, renumber(l.refs, l.defs, numbering(l.refs, l.defs).map)),
  'a[^1] b[^2] c[^x]\n\n[^1]: three\nmore\n[^x]: named\n[^2]: one\n[^3]: orphan');
// Already in order: nothing to do, and doing it twice changes nothing more.
const once = apply(R, renumber(l.refs, l.defs, numbering(l.refs, l.defs).map));
l = list(once);
assert.deepEqual(renumber(l.refs, l.defs, numbering(l.refs, l.defs).map), []);
// A reference inside a note moves with the note and is renamed in it.
const N = 'a[^5] b[^2]\n\n[^2]: two, see[^5] and[^8]\n[^5]: five\n[^8]: eight';
l = list(N);
assert.equal(apply(N, renumber(l.refs, l.defs, numbering(l.refs, l.defs).map)),
  'a[^1] b[^2]\n\n[^1]: five\n[^2]: two, see[^1] and[^3]\n[^3]: eight');
// Two notes with the same number both keep it, in the order they stood.
const U = 'a[^2]\n\n[^2]: first\n[^1]: other\n[^2]: second';
l = list(U);
assert.equal(apply(U, renumber(l.refs, l.defs, numbering(l.refs, l.defs).map)), 'a[^1]\n\n[^1]: first\n[^1]: second\n[^2]: other');
// Numbers that swap do not collide on the way.
const S = 'a[^2] b[^1]\n\n[^1]: one\n[^2]: two';
l = list(S);
assert.equal(apply(S, renumber(l.refs, l.defs, numbering(l.refs, l.defs).map)), 'a[^1] b[^2]\n\n[^1]: two\n[^2]: one');

// A footnote referred to only from inside notes: the answer does not depend on where the notes stand.
const I = 'x[^2]\n\n[^1]: A[^3]\n[^2]: B[^4]\n';
l = list(I);
const i1 = apply(I, renumber(l.refs, l.defs, numbering(l.refs, l.defs).map));
assert.equal(i1, 'x[^1]\n\n[^1]: B[^2]\n[^3]: A[^4]\n');
l = list(i1);
assert.deepEqual(renumber(l.refs, l.defs, numbering(l.refs, l.defs).map), []);
// Two notes the text never reaches that refer to each other: settled after one run.
const M = 'text[^1]\n\n[^1]: one\n[^2]: orphan, see[^3]\n[^3]: other, see[^2]';
l = list(M);
const m1 = apply(M, renumber(l.refs, l.defs, numbering(l.refs, l.defs).map));
l = list(m1);
assert.deepEqual(renumber(l.refs, l.defs, numbering(l.refs, l.defs).map), []);
// A fixed note (in a quote) is renamed where it stands and the others are sorted around it.
const Q = 'a[^2] b[^1] c[^3]\n\n> [^1]: quoted\n> second\n\n[^3]: three\n[^2]: two';
l = list(Q); l.defs[0].fixed = true;
assert.equal(apply(Q, renumber(l.refs, l.defs, numbering(l.refs, l.defs).map)), 'a[^1] b[^2] c[^3]\n\n> [^2]: quoted\n> second\n\n[^1]: two\n[^3]: three');
// A link definition directly under a note is still a link definition.
assert.deepEqual(names('[^1]: one\n[foo]: http://x.y').filter((n) => /Definition|Reference$/.test(n)), ['FootnoteDefinition', 'LinkReference']);

console.log('footnote checks passed');
