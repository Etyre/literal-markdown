// Footnotes: `[^1]` in the text and a `[^1]: the note` line, usually at the end of the file.
// Two things live here, neither of which needs the editor: the addition to the Markdown
// parser that recognises both forms, and the arithmetic of numbering them.

const LABEL = /^\[\^([^\]\s^]+)\]/;
const isNote = (text) => { const m = LABEL.exec(text); return !!m && text[m[0].length] === ':'; };

// The parser alone reads `[^1]` as a link with the text `^1`, and `[^1]: word` as the
// definition of a link called `^1`. Both parsers below run before the ones for links.
//   FootnoteReference  `[^1]` in running text; its FootnoteLabel child is the `1`.
//   FootnoteDefinition a paragraph that starts `[^1]:`; a FootnoteLabel child, then its text.
export const footnotes = {
  defineNodes: [{ name: 'FootnoteReference' }, { name: 'FootnoteDefinition', block: true }, { name: 'FootnoteLabel' }],
  parseInline: [{
    name: 'FootnoteReference',
    before: 'Link',
    parse(cx, next, pos) {
      if (next !== 91 /* [ */ || cx.char(pos + 1) !== 94 /* ^ */) return -1;
      const m = LABEL.exec(cx.slice(pos, Math.min(cx.end, pos + 200)));
      if (!m) return -1;
      const end = pos + m[0].length;
      return cx.addElement(cx.elt('FootnoteReference', pos, end, [cx.elt('FootnoteLabel', pos + 2, end - 1)]));
    },
  }],
  parseBlock: [{
    name: 'FootnoteDefinition',
    before: 'LinkReference',
    leaf(_cx, leaf) {
      if (!isNote(leaf.content)) return null;
      const head = LABEL.exec(leaf.content)[0].length + 1;
      const finish = (cx, leaf) => {
        cx.addLeafElement(leaf, cx.elt('FootnoteDefinition', leaf.start, leaf.start + leaf.content.length, [
          cx.elt('FootnoteLabel', leaf.start + 2, leaf.start + head - 2),
          ...cx.parser.parseInline(leaf.content.slice(head), leaf.start + head),
        ]));
        return true;
      };
      const me = {
        // Every parser that might want this paragraph is asked about each further line, and
        // the one for link definitions would take `[^1]: word` as soon as a second line came.
        // This one is asked first, and from then on it is the only one.
        // That also drops the one that reads `---` under a paragraph as a heading's underline,
        // so the note ends itself there, and at a link definition directly under it.
        nextLine(cx, line, leaf) {
          leaf.parsers.splice(0, leaf.parsers.length, me);
          return /^((-[ \t]*){3,}$|\[[^\]]+\]:)/.test(line.text.slice(line.pos)) ? finish(cx, leaf) : false;
        },
        finish,
      };
      return me;
    },
    // A note directly under a paragraph or another note, with no blank line between, starts
    // a note of its own.
    endLeaf(_cx, line) { return isNote(line.text.slice(line.pos)); },
  }],
};

const numeric = (label) => /^\d+$/.test(label);

// The number each numbered footnote should have: 1, 2, 3 in the order the text first refers
// to them, then any note nothing refers to. Footnotes with a name (`[^source]`) keep it and
// are not counted. `refs` and `defs` are in document order, with `label`, `from` and, for a
// note, its whole range (`start`, `end`); `at` is where a new reference is about to be put,
// and `number` is then the number it gets.
// A reference inside a note counts after everything in the text proper, in the order of the
// notes' own numbers and not of where the notes stand, so that sorting the notes afterwards
// does not change the answer.
export function numbering(refs, defs, at = null) {
  const map = new Map(), order = [];
  let number = null;
  const take = (label) => { if (numeric(label) && !map.has(label)) { map.set(label, String(map.size + (number === null ? 1 : 2))); order.push(label); } };
  const noteOf = (r) => defs.find((d) => d.start !== undefined && r.from >= d.start && r.from < d.end);
  const inner = new Map();   // note -> the references inside it
  for (const r of refs) {
    const d = noteOf(r);
    if (d) { inner.set(d, [...(inner.get(d) || []), r]); continue; }
    if (at !== null && number === null && r.from >= at) number = map.size + 1;
    take(r.label);
  }
  if (at !== null && number === null) number = map.size + 1;
  // After each number given out, the references inside that note are followed before
  // anything else, so no number ever depends on where a note that can move happens to stand.
  let i = 0;
  const follow = () => { for (; i < order.length; i++) for (const d of defs) if (d.label === order[i]) for (const r of inner.get(d) || []) take(r.label); };
  follow();
  for (const d of defs) if (!numeric(d.label)) { for (const r of inner.get(d) || []) take(r.label); follow(); }
  for (const d of defs) { take(d.label); follow(); }
  return { map, number };
}

// The changes that give every reference and definition its number. `refs` and `defs` carry
// the range of the label itself (`from`, `to`).
export function relabel(refs, defs, map) {
  const changes = [];
  for (const x of [...refs, ...defs]) {
    const next = map.get(x.label);
    if (next !== undefined && next !== x.label) changes.push({ from: x.from, to: x.to, insert: next });
  }
  return changes.sort((a, b) => a.from - b.from);
}

// The same for a whole renumbering, which also puts the numbered notes in order. The notes
// stay where notes already are: the first place a numbered note stands gets note 1, and so
// on. Each def carries its label range, the range of the whole note (`start`, `end`) and its
// `text`. A note that does not start its line (it is in a quote or a list item) is `fixed`:
// it is renamed where it stands, because its later lines carry the quote's `>` and would
// take it with them. A reference inside a note's text moves with the note, so it is renamed in the
// note's text and not by a change of its own (the two would overlap).
export function renumber(refs, defs, map) {
  const labels = relabel(refs, defs, map);
  const numbered = defs.filter((d) => map.has(d.label) && !d.fixed);
  const inNote = (c, d) => c.from >= d.start && c.to <= d.end;
  const changes = labels.filter((c) => !numbered.some((d) => inNote(c, d)));
  const renamed = numbered.map((d, i) => {
    let text = d.text;
    for (const c of labels.filter((c) => inNote(c, d)).reverse()) text = text.slice(0, c.from - d.start) + c.insert + text.slice(c.to - d.start);
    return { i, n: Number(map.get(d.label)), text };
  });
  const sorted = [...renamed].sort((a, b) => a.n - b.n || a.i - b.i);
  numbered.forEach((slot, i) => { if (sorted[i].text !== slot.text) changes.push({ from: slot.start, to: slot.end, insert: sorted[i].text }); });
  return changes.sort((a, b) => a.from - b.from);
}

// Where the note for a new footnote numbered `number` goes among the notes there already are:
// after the last one with a smaller number, else before the first with a larger one, else
// (null) at the end of the document. `defs` carry `label`, `start` and `end`, in document
// order, and `map` is the numbering they are about to get.
export function noteSlot(defs, map, number) {
  const n = (d) => (map.has(d.label) ? Number(map.get(d.label)) : null);
  let after = null, before = null;
  for (const d of defs) {
    const k = n(d);
    if (k === null) continue;
    if (k < number) after = d;
    else if (k > number && !before) before = d;
  }
  return after ? { after } : before ? { before } : null;
}
