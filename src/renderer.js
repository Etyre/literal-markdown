// Literal: a Markdown editor whose document IS the source text.
// Styling is applied to the text in place (headings, bold, bullets, ...), but every
// line in the file is a line on screen. Blank lines, whitespace-only lines and
// indentation are always visible, and saving writes the text back byte for byte.

import { EditorState, EditorSelection, Compartment, Transaction, StateField, StateEffect, MapMode } from '@codemirror/state';
import {
  EditorView, keymap, Decoration, ViewPlugin, WidgetType,
  drawSelection, dropCursor, highlightActiveLine, highlightTrailingWhitespace, lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, isolateHistory, indentLess, undo, redo } from '@codemirror/commands';
import { search, searchKeymap, openSearchPanel, closeSearchPanel, searchPanelOpen, findNext, findPrevious, setSearchQuery, SearchQuery } from '@codemirror/search';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree, ensureSyntaxTree, indentUnit } from '@codemirror/language';
import { merge3, keepDroppedSides, joinTouching, isConflictMarker, CONFLICT_START } from './merge.js';
import { footnotes, numbering, relabel, renumber, noteSlot } from './footnote.js';
import { listsFromHtml, DOCS_CLIP, FOOTNOTE_MARK } from './paste.js';
import { prefixOf, cellAt, rowParts, parseTable, formatTable, emptyTable, rowsFromText, addRow, removeRow } from './table.js';

const api = window.literal;
const INDENT = '  ';
// Widths of the pieces that stand in front of a list item's text, in em of the line's font.
// Wrapped lines of the item are indented by their sum, so the text never sits left of its bullet.
const QUOTE_PX = 15;     // width of one quote level: its bar and the gap after it (the same number is in .lm-quote)
const INDENT_EM = 1.6;   // one two-space indent level (also sets --indent in the stylesheet)
const BULLET_EM = 1.5;   // bullet plus the space after it
const CHECK_EM = 1.4;    // checkbox plus the space after it

// =====================================================================
// Rendered mode decorations
// =====================================================================
// The document is shown as the finished page: headings, bold, links, bullets,
// checkboxes and images are rendered and their markup is hidden. Inline markup
// (**, _, `, [..](..)) reappears only while the cursor is inside that span, so it
// can still be edited by hand. Line-level markup (#, >, fences, ---) stays hidden
// except on structural lines (fences, rules) when the cursor is on them.
class BulletWidget extends WidgetType {
  constructor(depth) { super(); this.depth = depth; }
  eq(o) { return o.depth === this.depth; }
  toDOM() {
    const s = document.createElement('span');
    s.className = `lm-bullet d${Math.min(this.depth, 4)}`;
    s.style.width = `${BULLET_EM}em`;
    s.textContent = ['•', '◦', '▪', '▫'][(this.depth - 1) % 4];
    return s;
  }
  ignoreEvent() { return false; }
}
// An ordered-list number, fixed-width so wrapped lines can line up under the text.
class NumberWidget extends WidgetType {
  constructor(text, em) { super(); this.text = text; this.em = em; }
  eq(o) { return o.text === this.text && o.em === this.em; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'lm-olmark';
    s.style.width = `${this.em}em`;
    s.textContent = this.text;
    return s;
  }
  ignoreEvent() { return false; }
}
const numberWidth = (text) => Math.max(BULLET_EM, 0.6 * text.length + 0.6);
class IndentWidget extends WidgetType {
  constructor(cols) { super(); this.cols = cols; }
  eq(o) { return o.cols === this.cols; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'lm-indent';
    const full = Math.floor(this.cols / 2), half = this.cols % 2;
    for (let i = 0; i < full; i++) { const l = document.createElement('span'); l.className = 'lvl'; s.appendChild(l); }
    if (half) { const l = document.createElement('span'); l.className = 'lvl half'; s.appendChild(l); }
    return s;
  }
  ignoreEvent() { return false; }
}
// The bar of a quote that is inside a list item, drawn in place of its `>`, after the bullet.
// (A quote that is not in a list has its bars drawn down the left edge of the line instead.)
class QuoteBarWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'lm-quotebar'; return s; }
  ignoreEvent() { return false; }
}
class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'lm-hr'; return s; }
  ignoreEvent() { return false; }
}
// A task checkbox. Clicking it rewrites the `[ ]` / `[x]` it stands for.
class TaskWidget extends WidgetType {
  constructor(checked) { super(); this.checked = checked; }
  eq(o) { return o.checked === this.checked; }
  toDOM(view) {
    const b = document.createElement('input');
    b.type = 'checkbox'; b.className = 'lm-check'; b.checked = this.checked; b.tabIndex = -1;
    b.style.marginRight = `${CHECK_EM - 1}em`;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(b);
      const cur = view.state.doc.sliceString(pos, pos + 3);
      if (!/^\[[ xX]\]$/.test(cur)) return;
      view.dispatch({ changes: { from: pos, to: pos + 3, insert: this.checked ? '[ ]' : '[x]' }, userEvent: 'input' });
    });
    return b;
  }
  ignoreEvent() { return true; }
}
// The language label that replaces an opening ``` line; the closing line becomes blank.
class FenceWidget extends WidgetType {
  constructor(info) { super(); this.info = info; }
  eq(o) { return o.info === this.info; }
  toDOM() { const s = document.createElement('span'); s.className = 'lm-fence-label'; s.textContent = this.info; return s; }
  ignoreEvent() { return false; }
}
class ImageWidget extends WidgetType {
  constructor(src, alt) { super(); this.src = src; this.alt = alt; }
  eq(o) { return o.src === this.src && o.alt === this.alt; }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'lm-image';
    const img = document.createElement('img');
    img.src = resolveImage(this.src); img.alt = this.alt; img.title = this.alt;
    img.addEventListener('error', () => { wrap.classList.add('broken'); wrap.textContent = `⚠ ${this.alt || 'image'} (${this.src})`; });
    wrap.appendChild(img);
    return wrap;
  }
  ignoreEvent() { return false; }
}

// The box of a table cell that has no text at all (`||`), so that the rest of its row stays in its columns.
class EmptyCellWidget extends WidgetType {
  constructor(style) { super(); this.style = style; }
  eq(o) { return o.style === this.style; }
  toDOM() { const s = document.createElement('span'); s.className = 'lm-tcell'; s.style.cssText = this.style; s.textContent = '\u200b'; return s; }
  ignoreEvent() { return false; }
}

// The small arrow after a footnote's note: one click goes back to where the text refers to it.
class BackWidget extends WidgetType {
  constructor(label) { super(); this.label = label; }
  eq(o) { return o.label === this.label; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'lm-fnback'; s.textContent = '↩'; s.title = 'Back to the text';
    s.addEventListener('mousedown', (e) => e.preventDefault());
    s.addEventListener('click', (e) => { e.preventDefault(); followLink(FN_BACK + this.label); });
    return s;
  }
  ignoreEvent() { return true; }
}

// Image paths are relative to the file (or the open folder for an unsaved file).
function resolveImage(src) {
  src = src.trim().replace(/^<|>$/g, '');
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return src;
  const base = current.file ? current.file.slice(0, current.file.lastIndexOf('/')) : current.folder;
  if (!base) return src;
  try { src = decodeURI(src); } catch {}   // Markdown paths are often written with %20
  const path = src.startsWith('/') ? src : `${base}/${src.replace(/^\.\//, '')}`;
  // Segment by segment: encodeURI leaves # and ? alone, which cut the path short.
  return 'file://' + path.split('/').map(encodeURIComponent).join('/');
}

// Square brackets are only a link when they lead somewhere. `[text](address)` does; `[text]`
// and `[text][label]` do only if the document defines that label (`[label]: address`). The
// parser calls every one of them a Link, so `[TODO]`, `[1]` or `[sic]` in ordinary prose would
// otherwise be drawn as links with their brackets hidden.
const defsCache = new WeakMap();   // per syntax tree, so the walk runs once per parse
const normLabel = (label) => label.trim().replace(/\s+/g, ' ').toLowerCase();
// The definitions the parser itself recognises (a look-alike line in a paragraph or in code is
// not one). In a long document still being parsed, definitions further down appear when the
// parser reaches them; the decorations are rebuilt then.
function linkDefs(state) {
  const tree = syntaxTree(state);
  let defs = defsCache.get(tree);
  if (!defs) {
    defs = new Map();
    tree.iterate({ enter(n) {
      if (n.name === 'LinkReference') {
        const label = n.node.getChild('LinkLabel'), url = n.node.getChild('URL');
        const key = label && normLabel(state.doc.sliceString(label.from + 1, label.to - 1));
        if (key && url && !defs.has(key)) defs.set(key, state.doc.sliceString(url.from, url.to).replace(/^<|>$/g, ''));
        return false;
      }
      // Definitions are blocks of their own; nothing below these can hold one.
      return !/^(Paragraph|ATXHeading\d|SetextHeading\d|FencedCode|CodeBlock|Table|HTMLBlock|CommentBlock|LinkReference|FootnoteDefinition)$/.test(n.name);
    } });
    defsCache.set(tree, defs);
  }
  return defs;
}
// The pieces of a Link or Image node. Only a URL after the closing bracket is its address: a
// bare address inside the brackets (`[see http://x.y]`) is part of the text.
function linkParts(node) {
  const marks = node.getChildren('LinkMark');
  const textTo = marks.length >= 2 ? marks[1].from : node.to;
  return { marks, textFrom: marks.length >= 2 ? marks[0].to : node.from, textTo, url: node.getChildren('URL').find((u) => marks.length >= 2 && u.from >= textTo) || null };
}
// The address a Link or Image node leads to, or null if it is just text in brackets.
function linkTarget(state, node) {
  const { marks, url, textFrom, textTo } = linkParts(node);
  if (url) return state.doc.sliceString(url.from, url.to);
  if (marks.length < 2) return null;
  const label = node.getChild('LinkLabel');
  let name = label ? state.doc.sliceString(label.from + 1, label.to - 1) : '';
  if (!name.trim()) {
    if (!label && marks.length !== 2) return null;   // `[text]()`: an address not filled in yet
    name = state.doc.sliceString(textFrom, textTo);
  }
  const target = linkDefs(state).get(normLabel(name));
  return target === undefined ? null : target;
}

// Every footnote reference and note in the document, in order. Each has its `label`, the
// range of the label (`from`, `to`) and the range of the whole thing (`start`, `end`).
// The range of a footnote node's label, or null if the node is not a footnote. Besides the
// two node types footnote.js adds there is a third shape: in `[sic][^1]` the parser has
// already taken `[^1]` as the label of a link `[sic]` before footnote.js is asked. No link
// can be called `^1` (its definition would be a note), so such a label is a reference.
function footnoteLabel(state, n) {
  if (n.name === 'FootnoteReference' || n.name === 'FootnoteDefinition') { const l = n.getChild('FootnoteLabel'); return l && { from: l.from, to: l.to }; }
  if (n.name === 'LinkLabel' && n.parent && (n.parent.name === 'Link' || n.parent.name === 'Image') && n.to - n.from <= 200
    && /^\[\^[^\]\s^]+\]$/.test(state.doc.sliceString(n.from, n.to))) return { from: n.from + 2, to: n.to - 1 };
  return null;
}
const notesCache = new WeakMap();   // per syntax tree, like linkDefs
function footnoteList(state, tree = syntaxTree(state)) {
  let list = notesCache.get(tree);
  if (!list) {
    list = { refs: [], defs: [] };
    tree.iterate({ enter(n) {
      const l = footnoteLabel(state, n.node);
      if (l) (n.name === 'FootnoteDefinition' ? list.defs : list.refs).push({ label: state.doc.sliceString(l.from, l.to), from: l.from, to: l.to, start: n.from, end: n.to });
    } });
    notesCache.set(tree, list);
  }
  return list;
}
// A footnote is followed like a link, so it travels as an address of its own kind.
const FN_NOTE = 'literal-footnote:', FN_BACK = 'literal-footnote-back:';

const hide = Decoration.replace({});
// A mark over nothing is skipped: CodeMirror throws on an empty mark decoration, and one throw
// switches the whole Rendered plugin off (`[](url)` and `![](pic.png)` have empty text).
const markDeco = (cls) => Decoration.mark({ class: cls });
const mark = (cls) => ({ range: (from, to) => (to > from ? markDeco(cls).range(from, to) : null) });
const lineCls = (cls) => Decoration.line({ class: cls });

// Quotes are drawn in one of two ways. One that is not inside a list item gets a bar down the
// left edge of its lines (and its text is padded clear of it). One inside a list item cannot:
// the edge is where the bullet is, so its `>` is replaced by a bar in the text instead.
const inListItem = (node) => { for (let a = node.parent; a; a = a.parent) if (a.name === 'ListItem') return true; return false; };
// How many edge-drawn quotes a node is in (itself included).
function edgeQuotes(node) {
  let n = 0;
  for (let a = node; a; a = a.parent) if (a.name === 'Blockquote' && !inListItem(a)) n++;
  return n;
}

// How wide a piece of text is in the document's font, for sizing table columns. Measured on
// a canvas, so it costs no layout; the font is read from the editor once per zoom level.
const measure = { ctx: null, font: '', key: '', cache: new Map() };
function textWidth(view, text, bold) {
  if (!measure.ctx) measure.ctx = document.createElement('canvas').getContext('2d');
  const key = `${window.devicePixelRatio}|${document.documentElement.style.zoom || ''}`;
  if (!measure.font || measure.key !== key) {
    const cs = getComputedStyle(view.contentDOM);
    measure.font = `${cs.fontSize} ${cs.fontFamily}`; measure.key = key; measure.cache.clear();
  }
  const id = (bold ? 'b' : 'n') + text;
  let w = measure.cache.get(id);
  if (w === undefined) {
    measure.ctx.font = `${bold ? '600' : '400'} ${measure.font}`;
    w = measure.ctx.measureText(text).width;
    if (measure.cache.size > 5000) measure.cache.clear();
    measure.cache.set(id, w);
  }
  return w;
}

function buildDecorations(view) {
  const { state } = view;
  const doc = state.doc;
  const quoteDepth = new Map();   // line start -> how many quotes deep
  const decos = [];   // all decorations
  decos.push = (...items) => Array.prototype.push.apply(decos, items.filter(Boolean));   // skipped marks arrive as null
  const atomic = [];  // replaced ranges the cursor should skip over
  const sel = state.selection.ranges;
  // Strictly inside a span: a cursor right before or after it does not count.
  const inside = (from, to) => sel.some((r) => r.from < to && r.to > from);
  // On or next to a range, inclusive.
  const touches = (from, to) => sel.some((r) => r.from <= to && r.to >= from);
  const lineTouched = (pos) => { const l = doc.lineAt(pos); return touches(l.from, l.to); };
  const linesOf = (from, to, cls) => {
    for (let p = from; p <= to;) { const l = doc.lineAt(p); decos.push(lineCls(cls).range(l.from)); p = l.to + 1; }
  };
  // A plugin may not replace a line break (CodeMirror throws), so markup that runs over one,
  // such as an image whose alt text is on two lines, is left as dimmed source text.
  const replace = (from, to, deco) => {
    if (to <= from) return;
    if (doc.lineAt(from).to < to) { decos.push(mark('lm-mark').range(from, to)); return; }
    decos.push(deco.range(from, to)); atomic.push(deco.range(from, to));
  };
  const hideMark = (from, to, shown) => { if (shown) decos.push(mark('lm-mark').range(from, to)); else replace(from, to, hide); };
  const hideWithSpace = (from, to, shown) => {
    const end = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
    hideMark(from, end, shown);
  };
  const restOfLine = (pos) => { const l = doc.lineAt(pos); return l.text.slice(pos - l.from); };

  // A table is drawn as a grid without changing a character of it. Each cell (the text
  // between two pipes, padding and all) becomes a box as wide as the widest cell of its
  // column, so the columns line up whether or not the source is padded to line up, and each
  // pipe is drawn as the one-pixel rule between two boxes: it is still there to step over
  // and delete. The `|---|` line is a thin band under the heading until the cursor is on it.
  const drawn = new Set();   // a table in two visible ranges is drawn once
  const drawTable = (table) => {
    if (drawn.has(table.from)) return;
    drawn.add(table.from);
    const rows = [];
    for (let ch = table.firstChild; ch; ch = ch.nextSibling) {
      if (!/^Table(Header|Delimiter|Row)$/.test(ch.name)) continue;   // a quoted table's `>` marks are children too
      const line = doc.lineAt(ch.from), text = line.text.slice(ch.from - line.from);
      rows.push({ kind: ch.name, line, from: ch.from, text, ...rowParts(text) });
    }
    const rule = rows.find((r) => r.kind === 'TableDelimiter');
    if (!rule || rows.length > 2000) return;
    const align = rule.cells.map((c) => { const m = rule.text.slice(c.from, c.to).trim(); return m.startsWith(':') && m.endsWith(':') && m.length > 1 ? 'center' : m.endsWith(':') ? 'right' : 'left'; });
    const widths = [];
    for (const r of rows) {
      if (r === rule) continue;
      // Measured as bold, the widest the text can be drawn; inline code is in a wider font
      // again and has padding of its own.
      r.cells.forEach((c, i) => { const t = r.text.slice(c.from, c.to); widths[i] = Math.max(widths[i] || 0, textWidth(view, t, true) * (t.includes('`') ? 1.3 : 1) + (t.includes('`') ? 8 : 0)); });
    }
    for (const r of rows) {
      const shown = r === rule && touches(r.line.from, r.line.to);
      decos.push(lineCls(`lm-trow${r.kind === 'TableHeader' ? ' lm-thead' : ''}${r === rule ? (shown ? ' lm-trule lm-tshown' : ' lm-trule') : ''}`).range(r.line.from));
      for (const p of r.pipes) decos.push(mark('lm-tpipe').range(r.from + p, r.from + p + 1));
      r.cells.forEach((c, i) => {
        const style = `${r === rule ? 'width' : 'min-width'}:${Math.ceil(widths[i] || 0) + 2}px;text-align:${align[i] || 'left'}`;
        // A cell with nothing at all between its pipes cannot carry a mark; an empty box stands in.
        if (c.to <= c.from) { decos.push(Decoration.widget({ widget: new EmptyCellWidget(style), side: -1 }).range(r.from + c.from)); return; }
        decos.push(Decoration.mark({ class: 'lm-tcell', attributes: { style } }).range(r.from + c.from, r.from + c.to));
      });
    }
  };

  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) {
    // Indentation guides on every visible line that starts with whitespace but isn't blank.
    for (let p = from; p <= to;) {
      const l = doc.lineAt(p);
      if (isConflictMarker(l.text)) decos.push(lineCls('lm-conflict').range(l.from));
      const m = /^[ \t]+/.exec(l.text);
      if (m && m[0].length < l.text.length) {
        let cols = 0; for (const ch of m[0]) cols += ch === '\t' ? 2 : 1;
        replace(l.from, l.from + m[0].length, Decoration.replace({ widget: new IndentWidget(cols) }));
      }
      p = l.to + 1;
    }

    tree.iterate({
      from, to,
      enter(node) {
        const n = node.name;
        if (/^ATXHeading[1-6]$/.test(n)) {
          const level = +n.slice(-1);
          linesOf(node.from, node.to, `lm-h${level}`);
          // A heading with no text yet keeps its # visible, so an empty line can't be a secret heading.
          const empty = /^#+[ \t]*(#+[ \t]*)?$/.test(doc.sliceString(node.from, node.to));
          // The #s also show while the cursor is on the heading's line, so its level can be seen and changed.
          const show = empty || lineTouched(node.from);
          for (let c = node.node.firstChild; c; c = c.nextSibling) {
            if (c.name === 'HeaderMark') c.from === node.from ? hideWithSpace(c.from, c.to, show) : hideMark(c.from, c.to, show);
          }
        } else if (/^SetextHeading[12]$/.test(n)) {
          const level = +n.slice(-1);
          const first = doc.lineAt(node.from);
          decos.push(lineCls(`lm-h${level}`).range(first.from));
          for (let c = node.node.firstChild; c; c = c.nextSibling) if (c.name === 'HeaderMark') decos.push(mark('lm-mark').range(c.from, c.to));
        } else if (n === 'StrongEmphasis' || n === 'Emphasis' || n === 'Strikethrough' || n === 'InlineCode') {
          const cls = { StrongEmphasis: 'lm-strong', Emphasis: 'lm-em', Strikethrough: 'lm-strike', InlineCode: 'lm-code' }[n];
          const shown = inside(node.from, node.to);
          const ranges = [];
          for (let c = node.node.firstChild; c; c = c.nextSibling) {
            if (c.name === 'EmphasisMark' || c.name === 'StrikethroughMark' || c.name === 'CodeMark') ranges.push([c.from, c.to]);
          }
          // style the content between the marks
          if (ranges.length >= 2) decos.push(mark(cls).range(ranges[0][1], ranges[ranges.length - 1][0]));
          else decos.push(mark(cls).range(node.from, node.to));
          for (const [a, b] of ranges) hideMark(a, b, shown);
        } else if (n === 'Link' || n === 'Image') {
          const target = linkTarget(state, node.node);
          if (target === null) return;   // brackets that lead nowhere stay as typed; what is inside is still styled
          const { textFrom, textTo } = linkParts(node.node);
          const marks = [];   // everything that is not the text: brackets, address, title, label
          for (let c = node.node.firstChild; c; c = c.nextSibling) {
            if ((c.name === 'LinkMark' || c.name === 'URL' || c.name === 'LinkTitle' || c.name === 'LinkLabel') && (c.to <= textFrom || c.from >= textTo)) marks.push([c.from, c.to, c.name]);
          }
          if (n === 'Image') {
            // The whole image is one atomic widget, so it is revealed when the cursor is next to it.
            if (!touches(node.from, node.to)) {
              replace(node.from, node.to, Decoration.replace({ widget: new ImageWidget(target, doc.sliceString(textFrom, textTo)) }));
              return false;
            }
            decos.push(mark('lm-em').range(textFrom, textTo));
            for (const [a, b, name] of marks) decos.push(mark(name === 'URL' ? 'lm-url' : 'lm-mark').range(a, b));
            return false;
          }
          const shown = inside(node.from, node.to);
          decos.push(mark('lm-link').range(textFrom, textTo));
          for (const [a, b, name] of marks) {
            if (shown) decos.push(mark(name === 'URL' ? 'lm-url' : 'lm-mark').range(a, b));
            else replace(a, b, hide);
          }
          // Keep descending: bold, italic or code inside the link text get their own marks hidden.
        } else if (n === 'FootnoteReference' || n === 'FootnoteDefinition' || n === 'LinkLabel') {
          // `[^1]` is drawn as a raised 1, in the text and at the start of its note. The
          // brackets come back while the cursor is in them, as a link's do.
          const label = footnoteLabel(state, node.node);
          if (!label) return;
          const def = n === 'FootnoteDefinition';
          const markTo = def ? label.to + 2 : node.to;   // `]:` after a note's label
          const shown = def ? touches(node.from, markTo) : inside(node.from, node.to);
          hideMark(node.from, label.from, shown);
          decos.push(mark(shown ? 'lm-fnlabel' : 'lm-fnref').range(label.from, label.to));
          hideMark(label.to, markTo, shown);
          if (def) {
            const text = doc.sliceString(label.from, label.to);
            if (footnoteList(state).refs.some((r) => r.label === text && (r.start < node.from || r.start >= node.to))) {
              decos.push(Decoration.widget({ widget: new BackWidget(text), side: 1 }).range(node.to));
            }
          }
          // Keep descending into a note: its text has bold, links and references of its own.
        } else if (n === 'Autolink' || (n === 'URL' && !/^(Link|Image)$/.test(node.node.parent?.name))) {
          decos.push(mark('lm-link').range(node.from, node.to));
        } else if (n === 'Escape') {
          hideMark(node.from, node.from + 1, inside(node.from, node.to));
        } else if (n === 'ListMark') {
          const item = node.node.parent;                 // ListItem
          const list = item && item.parent;              // BulletList / OrderedList
          const line = doc.lineAt(node.from);
          const spaceAfter = (to) => (doc.sliceString(to, to + 1) === ' ' ? to + 1 : to);
          // Width of everything in front of the text: indent guides, marker, checkbox.
          let cols = 0;
          for (const ch of /^[ \t]*/.exec(line.text)[0]) cols += ch === '\t' ? 2 : 1;
          let prefix = Math.floor(cols / 2) * INDENT_EM + (cols % 2) * (INDENT_EM / 2);
          if (list && list.name === 'BulletList') {
            let depth = 0;
            for (let a = item; a; a = a.parent) if (a.name === 'ListItem') depth++;
            replace(node.from, spaceAfter(node.to), Decoration.replace({ widget: new BulletWidget(depth) }));
            prefix += BULLET_EM;
          } else {
            const text = doc.sliceString(node.from, node.to);
            const em = numberWidth(text);
            replace(node.from, spaceAfter(node.to), Decoration.replace({ widget: new NumberWidget(text, em) }));
            prefix += em;
          }
          const task = item && item.getChild('Task');
          const marker = task && task.getChild('TaskMarker');
          if (marker) {
            const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
            replace(marker.from, spaceAfter(marker.to), Decoration.replace({ widget: new TaskWidget(checked) }));
            prefix += CHECK_EM;
          }
          const quotes = edgeQuotes(item);
          // The quote bars take QUOTE_PX each (see .lm-quote); this padding replaces the one that rule sets.
          decos.push(Decoration.line({ attributes: { style: `padding-left:calc(${quotes * QUOTE_PX}px + ${prefix.toFixed(2)}em);text-indent:-${prefix.toFixed(2)}em` } }).range(line.from));
        } else if (n === 'Blockquote') {
          // How deep in quotes each line is: a quote inside a quote draws two bars.
          const depth = edgeQuotes(node.node);
          if (inListItem(node.node)) return;   // drawn by its `>` marks instead, see QuoteMark
          for (let p = node.from; p <= node.to;) { const l = doc.lineAt(p); quoteDepth.set(l.from, Math.max(depth, quoteDepth.get(l.from) || 0)); p = l.to + 1; }
        } else if (n === 'QuoteMark') {
          // The bare > that joins two paragraphs of one quote is hidden like any other; the bar
          // down the side shows the line is part of the quote. It shows while the cursor is on
          // the line, so it is clear what Backspace there will remove.
          const bare = /^[> \t]*$/.test(doc.lineAt(node.from).text);
          // Its quote is the nearest one above it: on a quote's later lines the mark sits inside the paragraph.
          let quote = node.node.parent;
          while (quote && quote.name !== 'Blockquote') quote = quote.parent;
          if (quote && inListItem(quote) && !(bare && lineTouched(node.from))) {
            const end = doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to;
            replace(node.from, end, Decoration.replace({ widget: new QuoteBarWidget() }));
          } else hideWithSpace(node.from, node.to, bare && lineTouched(node.from));
        } else if (n === 'FencedCode' || n === 'CodeBlock') {
          linesOf(node.from, node.to, 'lm-codeblock');
          // The walk stops at a code block, so the `>` of a quoted one is hidden from here.
          for (let c = node.node.firstChild; c; c = c.nextSibling) if (c.name === 'QuoteMark') hideWithSpace(c.from, c.to, false);
          if (n === 'FencedCode') {
            const info = node.node.getChild('CodeInfo');
            let i = 0;
            for (let c = node.node.firstChild; c; c = c.nextSibling) {
              if (c.name !== 'CodeMark') continue;
              const l = doc.lineAt(c.from);
              decos.push(lineCls(i === 0 ? 'lm-fence-open' : 'lm-fence-close').range(l.from));
              if (lineTouched(c.from)) {
                decos.push(mark('lm-fence').range(c.from, c.to));
                if (i === 0 && info) decos.push(mark('lm-fence').range(info.from, info.to));
              } else if (i === 0) {
                replace(c.from, l.to, Decoration.replace({ widget: new FenceWidget(info ? doc.sliceString(info.from, info.to) : '') }));
              } else {
                replace(c.from, c.to, hide);
              }
              i++;
            }
          }
          return false;
        } else if (n === 'Table') {
          drawTable(node.node);   // and keep descending: cells have bold, links and code of their own
        } else if (n === 'HorizontalRule') {
          const l = doc.lineAt(node.from);
          if (touches(l.from, l.to)) decos.push(mark('lm-hr-line').range(node.from, node.to));
          else replace(node.from, node.to, Decoration.replace({ widget: new HrWidget() }));
        } else if (n === 'HTMLTag' || n === 'HTMLBlock' || n === 'Comment' || n === 'CommentBlock') {
          decos.push(mark('lm-mark').range(node.from, node.to));
        }
      },
    });
  }
  for (const [from, depth] of quoteDepth) decos.push(Decoration.line({ class: 'lm-quote', attributes: { style: `--qd:${depth}` } }).range(from));
  return { decorations: Decoration.set(decos, true), atomic: Decoration.set(atomic, true) };
}

const rendered = ViewPlugin.fromClass(class {
  constructor(view) { Object.assign(this, buildDecorations(view)); }
  // The tree comparison catches the parser finishing more of a long document in the background:
  // nothing else changes then, and the newly parsed part would stay unstyled until the next keystroke.
  update(u) {
    if (u.docChanged || u.viewportChanged || u.selectionSet || syntaxTree(u.startState) !== syntaxTree(u.state)) Object.assign(this, buildDecorations(u.view));
  }
}, {
  decorations: (v) => v.decorations,
  provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic || Decoration.none),
});

// A selection across lines that starts at the visible start of a heading or list item takes the
// hidden marker with it (`## `, `- `, the indentation), and one that ends there stops short of
// the next marker, so cutting or deleting a section removes it whole instead of leaving `##`.
// Single-line selections (a double-clicked word in a heading) are left alone.
const selectHiddenPrefix = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !view) return tr;
  const plugin = view.plugin(rendered);
  if (!plugin) return tr;   // Raw mode: nothing is hidden
  const doc = tr.startState.doc;
  const prefixEnd = (lineFrom) => {
    let p = lineFrom, moved = true;
    while (moved) { moved = false; plugin.atomic.between(p, p, (a, b) => { if (a === p && b > p) { p = b; moved = true; } }); }
    return p;
  };
  const fix = (pos) => { const line = doc.lineAt(pos); const end = prefixEnd(line.from); return end > line.from && pos === end ? line.from : pos; };
  // A cursor that arrives at the very start of a line stands in front of the hidden marker,
  // and what is typed there lands before it: `x# Title`, `x> quote`, `x- item`. It is put after
  // the marker, at the visible start. Arriving from that visible start (Left was pressed there)
  // is let through, so the cursor can still get in front of the marker and out of the line.
  const main = tr.newSelection.main;
  if (tr.newSelection.ranges.length === 1 && main.empty) {
    const line = doc.lineAt(main.head), end = prefixEnd(line.from);
    if (main.head === line.from && end > line.from && tr.startState.selection.main.head !== end) return [tr, { selection: EditorSelection.cursor(end, 1) }];
    return tr;
  }
  let changed = false;
  const ranges = tr.newSelection.ranges.map((r) => {
    if (r.empty || doc.lineAt(r.from).number === doc.lineAt(r.to).number) return r;
    const anchor = fix(r.anchor), head = fix(r.head);
    if (anchor === r.anchor && head === r.head) return r;
    changed = true;
    return EditorSelection.range(anchor, head);
  });
  return changed ? [tr, { selection: EditorSelection.create(ranges, tr.newSelection.mainIndex) }] : tr;
});

// =====================================================================
// Editing commands
// =====================================================================
const LIST_RE = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)(\[[ xX]\][ \t]+)?(.*)$/;

// Whether a line that looks like a list item is one. `- x` inside a code block is code, and
// `- - -` or `* * *` is a rule; neither should grow a new bullet on Enter. With no syntax tree
// to ask (a huge file still being parsed) the look of the line decides.
function isListLine(state, line) {
  const parsed = ensureSyntaxTree(state, line.to, 50);
  if (!parsed) return true;
  let item = false;
  for (let nd = parsed.resolveInner(line.from + /^[ \t]*/.exec(line.text)[0].length, 1); nd; nd = nd.parent) {
    if (/^(FencedCode|CodeBlock|HTMLBlock|CommentBlock|HorizontalRule)$/.test(nd.name)) return false;
    if (nd.name === 'ListItem') item = true;
  }
  return item;
}

// Enter: continue a list item, exit an empty one, otherwise a bare newline.
// Never auto-indents, so the editor never creates whitespace-only lines.
function insertNewline(view) {
  const { state } = view;
  const tr = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head);
    const m = LIST_RE.exec(line.text);
    if (m && range.empty && isListLine(state, line)) {
      const [, indent, marker, space, task, rest] = m;
      const contentStart = line.from + indent.length + marker.length + space.length + (task || '').length;
      if (range.head >= contentStart) {
        if (rest.trim() === '' && range.head === line.to) {
          // empty item: remove the marker and leave the list
          return { changes: { from: line.from, to: line.to, insert: '' }, range: EditorSelection.cursor(line.from) };
        }
        const num = /^(\d+)([.)])$/.exec(marker);
        const next = num ? `${+num[1] + 1}${num[2]}` : marker;
        const insert = `\n${indent}${next}${space}${task ? '[ ] ' : ''}`;
        return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + insert.length) };
      }
    }
    return { changes: { from: range.from, to: range.to, insert: '\n' }, range: EditorSelection.cursor(range.from + 1) };
  });
  view.dispatch(tr, { scrollIntoView: true, userEvent: 'input' });
  return true;
}

// Each formatting command is its own undo step. Without this CodeMirror's history joins it to
// whatever is typed in the next half second, and one ⌘Z removes both.
const ONE_UNDO = isolateHistory.of('full');

// The part of a selection that markers go around. Not the line break a whole-line selection
// (a triple-click) ends with, and not the block marker the first line starts with: wrapping
// those gives `[line\n]()` and `**# Title**`. In Rendered mode a selection that starts at the
// visible start of a heading or list item includes its hidden marker (see selectHiddenPrefix),
// so the second case is the usual one there.
// Whether a line is code (fenced or indented), where `- ` and `# ` are not markers.
function inCode(state, line) {
  const parsed = ensureSyntaxTree(state, line.to, 50);
  if (!parsed) return false;
  for (let nd = parsed.resolveInner(line.from + /^[ \t]*/.exec(line.text)[0].length, 1); nd; nd = nd.parent) if (nd.name === 'FencedCode' || nd.name === 'CodeBlock') return true;
  return false;
}
const blockPrefix = (text) => /^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)*/.exec(text)[0].length;
function wrapRange(state, range) {
  let { from, to } = range;
  if (from === to) return { from, to };
  // An end at the start of a line, or part-way into that line's marker, belongs to the line before.
  const last = state.doc.lineAt(to);
  if (last.from > from && !inCode(state, last) && to < last.from + blockPrefix(last.text)) to = last.from - 1;
  else if (to === last.from) to -= 1;
  const first = state.doc.lineAt(from);
  const prefix = first.from + (inCode(state, first) ? 0 : blockPrefix(first.text));
  if (from < prefix) from = Math.min(prefix, to);
  return { from, to };   // may be empty: the selection was only a marker or a line break
}

// ⌘B and its kind with nothing to wrap put down an empty pair to type into. Left empty and
// walked away from, the pair is not harmless: `****` on its own line is a rule and `~~~~` opens
// a code block that swallows the rest of the document. So an empty pair is remembered, and
// taken out again the moment the cursor leaves it without anything having been typed in it.
// The pair is followed for as long as it holds nothing but marker characters, so a second
// command inside it (`**__**`) and a Backspace in it (`***`) are still it. Redo puts a pair
// back without the command running, so a pair that an undo or redo inserts is picked up too.
const setEmptyPair = StateEffect.define();
const ONLY_MARKERS = /^[*_~`]+$/;
const PAIR_TEXTS = new Set(['****', '__', '~~~~', '``']);
const mapPair = (pair, tr) => ({ from: tr.changes.mapPos(pair.from, 1), to: tr.changes.mapPos(pair.to, -1) });
const emptyPair = StateField.define({
  create: () => null,
  update(pair, tr) {
    if (pair) {
      pair = mapPair(pair, tr);
      if (!ONLY_MARKERS.test(tr.newDoc.sliceString(pair.from, pair.to))) pair = null;   // typed into, or gone
    }
    for (const ef of tr.effects) if (ef.is(setEmptyPair) && !pair) pair = ef.value;
    if (!pair && (tr.isUserEvent('undo') || tr.isUserEvent('redo'))) {
      tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => { if (fromA === toA && PAIR_TEXTS.has(inserted.toString())) pair = { from: fromB, to: toB }; });
    }
    return pair;
  },
});
const removeAbandonedPair = EditorState.transactionFilter.of((tr) => {
  const old = tr.startState.field(emptyPair, false);
  if (!old) return tr;
  const { from, to } = mapPair(old, tr);
  if (!ONLY_MARKERS.test(tr.newDoc.sliceString(from, to))) return tr;
  const sel = tr.newSelection.main;
  if (sel.empty && sel.head > from && sel.head < to) return tr;   // still in it
  // Kept out of the undo history: recorded, one ⌘Z would bring the pair back with nothing
  // watching it. (The transaction it joins is the cursor move, which is not history either.)
  return [tr, { changes: { from, to }, sequential: true, annotations: Transaction.addToHistory.of(false) }];
});

function toggleWrap(view, wrap) {
  const { state } = view;
  const n = wrap.length;
  const [type, markName] = { '**': ['StrongEmphasis', 'EmphasisMark'], '_': ['Emphasis', 'EmphasisMark'], '~~': ['Strikethrough', 'StrikethroughMark'], '`': ['InlineCode', 'CodeMark'] }[wrap];
  const tr = state.changeByRange((range) => {
    let { from, to } = wrapRange(state, range);
    if (!range.empty && from === to) return { range };   // only a marker or a line break was selected
    // Already inside text of this kind (bold, italic, struck, code), anywhere in it: take that pair of markers off.
    const parsed = ensureSyntaxTree(state, to, 100) || syntaxTree(state);
    for (const side of [1, -1]) {
      for (let nd = parsed.resolveInner(from, side); nd; nd = nd.parent) {
        if (nd.name !== type || nd.from > from || nd.to < to) continue;
        const marks = nd.getChildren(markName);
        if (marks.length < 2) continue;
        const first = marks[0], last = marks[marks.length - 1];
        const cs = state.changes([{ from: first.from, to: first.to }, { from: last.from, to: last.to }]);
        return { changes: cs, range: range.map(cs) };
      }
    }
    if (range.empty) {
      // select the word under the cursor, without any markers stuck to its ends
      const line = state.doc.lineAt(from);
      let a = from, b = from;
      while (a > line.from && /\S/.test(line.text[a - line.from - 1])) a--;
      while (b < line.to && /\S/.test(line.text[b - line.from])) b++;
      while (a < from && /[*_~`]/.test(line.text[a - line.from])) a++;
      while (b > to && /[*_~`]/.test(line.text[b - line.from - 1])) b--;
      from = a; to = b;
    }
    const text = state.doc.sliceString(from, to);
    // Already wrapped, possibly inside other emphasis markers (`_**word**_` with `word` selected):
    // look for the marker just outside any run of other markers and remove that pair.
    const onlyMarks = (str) => /^[*_]*$/.test(str);
    for (let k = 0; k <= 4; k++) {
      const a = from - k - n, b = to + k;
      if (a < 0 || b + n > state.doc.length) break;
      if (!onlyMarks(state.doc.sliceString(from - k, from)) || !onlyMarks(state.doc.sliceString(to, b))) break;
      if (state.doc.sliceString(a, a + n) === wrap && state.doc.sliceString(b, b + n) === wrap) {
        return { changes: [{ from: a, to: a + n }, { from: b, to: b + n }], range: EditorSelection.range(from - n, to - n) };
      }
    }
    if (text.startsWith(wrap) && text.endsWith(wrap) && text.length >= 2 * n) {
      return { changes: { from, to, insert: text.slice(n, -n) }, range: EditorSelection.range(from, to - 2 * n) };
    }
    // Code that itself contains backticks needs a longer fence, and a space where it would touch one.
    let open = wrap, close = wrap;
    if (wrap === '`' && text.includes('`')) {
      const fence = '`'.repeat(Math.max(...text.match(/`+/g).map((run) => run.length)) + 1);
      // Padded on both sides or neither: Markdown only strips the spaces when there is a pair.
      const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
      open = fence + pad; close = pad + fence;
    }
    return {
      changes: [{ from, insert: open }, { from: to, insert: close }], range: EditorSelection.range(from + open.length, to + open.length),
      // In the document after this change. Nothing to wrap: an empty pair with the cursor in it.
      effects: from === to ? setEmptyPair.of({ from, to: from + open.length + close.length }) : [],
    };
  });
  view.dispatch(tr, { userEvent: 'input', annotations: ONE_UNDO });
  return true;
}

// The lines a command applies to. A selection that ends at the very start of a line (the usual
// result of selecting whole lines) does not include that line.
function selectedLines(state) {
  const lines = [];
  for (const r of state.selection.ranges) {
    for (let p = r.from; p <= r.to;) {
      const l = state.doc.lineAt(p);
      if (r.empty || p === r.from || l.from < r.to) lines.push(l);
      p = l.to + 1;
    }
  }
  return lines;
}

// ---- Tables. The table under the cursor is read into rows of cells (table.js), changed, and
// written back whole with its columns lined up; every command here is that one move.

// The table the selection is inside, or null: its range in the document, its cells, and the
// row and column the cursor is in. The delimiter line (`| --- |`) counts as the header row.
function tableAt(state) {
  const sel = state.selection.main;
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, sel.to + 2000), 50) || syntaxTree(state);
  let node = null;
  // Also from the end of the line: the cursor may be in the indentation or `>` before the table.
  for (const [pos, side] of [[sel.head, -1], [sel.head, 1], [state.doc.lineAt(sel.head).to, -1]]) {
    for (let n = tree.resolveInner(pos, side); n && !node; n = n.parent) if (n.name === 'Table') node = n;
  }
  if (!node) return null;
  const first = state.doc.lineAt(node.from), last = state.doc.lineAt(node.to);
  if (sel.from < first.from || sel.to > last.to) return null;   // the first line's own prefix counts as in the table
  // Where each row's text starts on its line, from the parser: it knows a quote's `>` from a
  // cell that happens to start with one.
  const starts = new Map();
  for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
    if (!/^Table(Header|Delimiter|Row)$/.test(ch.name)) continue;   // a quoted table's `>` marks are children too
    const n = state.doc.lineAt(ch.from).number;
    if (!starts.has(n)) starts.set(n, ch.from);
  }
  const lines = [], prefixLens = [];
  for (let n = first.number; n <= last.number; n++) {
    const l = state.doc.line(n);
    if (n === first.number) { lines.push(state.doc.sliceString(node.from, l.to)); prefixLens.push(0); continue; }
    lines.push(l.text);
    prefixLens.push(starts.has(n) ? starts.get(n) - l.from : /^[ \t]*/.exec(l.text)[0].length);
  }
  const model = parseTable(lines, prefixLens);
  if (!model) return null;
  const line = state.doc.lineAt(sel.head), at = line.number - first.number;
  const start = at === 0 ? node.from : line.from + prefixLens[at];
  const col = Math.min(model.align.length - 1, cellAt(state.doc.sliceString(start, line.to), Math.max(0, sel.head - start)));
  return { from: node.from, to: last.to, model, row: at <= 1 ? 0 : at - 1, col, onDelimiter: at === 1 };
}
// Write the table back and put the selection on one cell's text.
function setTable(view, t, row, col) {
  const { lines, cells } = formatTable(t.model);
  const text = lines.join('\n');
  const c = cells[row][col];
  const lineStart = t.from + lines.slice(0, c.line).reduce((sum, l) => sum + l.length + 1, 0);
  const same = view.state.doc.sliceString(t.from, t.to) === text;
  view.dispatch({ changes: same ? undefined : { from: t.from, to: t.to, insert: text }, selection: { anchor: lineStart + c.from, head: lineStart + c.to }, annotations: ONE_UNDO, scrollIntoView: true, userEvent: same ? 'select' : 'input' });
  return true;
}
// Tab and Shift-Tab: the next or previous cell, with its text selected. Tab in the last cell
// adds a row.
function tableTab(view, dir) {
  const t = tableAt(view.state);
  if (!t) return false;
  const n = t.model.align.length;
  let i = t.row * n + (t.onDelimiter ? (dir > 0 ? n - 1 : 0) : t.col) + dir;
  if (i < 0) i = 0;
  if (i >= t.model.rows.length * n) addRow(t.model, t.model.rows.length);
  return setTable(view, t, Math.floor(i / n), i % n);
}
// Enter: the same column of the row below, adding a row at the end. Enter on an empty last
// row removes it and leaves the table, as it does for an empty list item. Leaving means a
// blank line and then the cursor: a line directly under a table is read as one more row.
function tableEnter(view) {
  const t = tableAt(view.state);
  if (!t) return false;
  const rows = t.model.rows, doc = view.state.doc;
  if (t.row === rows.length - 1 && t.row > 0 && rows[t.row].every((c) => !c)) {
    const prefix = removeRow(t.model, t.row);
    let to = t.to;
    const next = doc.lineAt(t.to).number + 1;
    if (next <= doc.lines && !/[^ \t>]/.test(doc.line(next).text)) to = doc.line(next).to;   // a blank line already there is reused
    const text = `${formatTable(t.model).lines.join('\n')}\n${prefix.trimEnd()}\n${prefix}`;
    view.dispatch({ changes: { from: t.from, to, insert: text }, selection: { anchor: t.from + text.length }, annotations: ONE_UNDO, scrollIntoView: true, userEvent: 'input' });
    return true;
  }
  if (t.row === rows.length - 1) addRow(t.model, rows.length);
  return setTable(view, t, t.row + 1, t.col);
}
// The Format > Table commands that change the table under the cursor.
function editTable(view, cmd) {
  const t = tableAt(view.state);
  if (!t) { notice('Put the cursor in a table first'); return; }
  const { rows, align } = t.model;
  let { row, col } = t;
  if (cmd === 'row-above' || cmd === 'row-below') {
    row = Math.max(1, cmd === 'row-above' && !t.onDelimiter ? row : row + 1);   // nothing goes above the header
    addRow(t.model, row);
  } else if (cmd === 'col-left' || cmd === 'col-right') {
    if (cmd === 'col-right') col++;
    for (const r of rows) r.splice(col, 0, '');
    align.splice(col, 0, '');
  } else if (cmd === 'delete-row') {
    if (row === 0) { notice('The header row cannot be deleted'); return; }
    removeRow(t.model, row);
    row = Math.min(row, rows.length - 1);
  } else if (cmd === 'delete-col') {
    if (align.length === 1) { notice('A table needs at least one column'); return; }
    for (const r of rows) r.splice(col, 1);
    align.splice(col, 1);
    col = Math.min(col, align.length - 1);
  } else if (cmd === 'align-left' || cmd === 'align-center' || cmd === 'align-right') {
    const to = cmd.slice(6);
    align[col] = align[col] === to ? '' : to;
  }
  setTable(view, t, row, col);
}
// Format > Table > Insert Table. On an empty line the table goes there, otherwise below the
// current line, with a blank line either side where the neighbours are not blank (a table
// touching a paragraph is read as part of it). Selected lines that are already a grid
// (tab-separated, or the same number of commas on each) become the table.
function insertTable(view) {
  const state = view.state, sel = state.selection.main;
  if (tableAt(state)) { notice('The cursor is already in a table'); return; }
  const firstLine = state.doc.lineAt(sel.from);
  let lastLine = state.doc.lineAt(sel.to);
  if (!sel.empty && sel.to === lastLine.from && lastLine.number > firstLine.number) lastLine = state.doc.line(lastLine.number - 1);
  for (let n = firstLine.number; n <= lastLine.number; n++) if (inCode(state, state.doc.line(n))) { notice('A table cannot go inside a code block'); return; }
  // Inside a quote the table's lines carry the quote's marker.
  let quote = (/^[ \t]*(?:>[ \t]?)+/.exec((sel.empty ? lastLine : firstLine).text) || [''])[0];
  if (quote && !/[ \t]$/.test(quote)) quote += ' ';
  const body = (l) => l.text.slice(prefixOf(l.text).length);
  const blank = (l) => !body(l).trim();
  const grid = sel.empty ? null : rowsFromText(Array.from({ length: lastLine.number - firstLine.number + 1 }, (_, i) => body(state.doc.line(firstLine.number + i))).join('\n'));
  const model = grid ? { prefixes: Array(grid.length).fill(quote), rows: grid, align: [] } : emptyTable(3, 2, quote);
  const { lines, cells } = formatTable(model);
  const replace = grid || (sel.empty && blank(lastLine));   // these lines become the table
  const from = replace ? (grid ? firstLine.from : lastLine.from) : lastLine.to, to = lastLine.to;
  const before = replace ? (firstLine.number > 1 ? state.doc.line((grid ? firstLine : lastLine).number - 1) : null) : lastLine;
  const after = lastLine.number < state.doc.lines ? state.doc.line(lastLine.number + 1) : null;
  const gap = quote.trimEnd();
  let lead = replace ? '' : '\n';
  if (before && !blank(before)) lead += `${gap}\n`;
  const text = `${lead}${quote}${lines.join('\n')}${after && !blank(after) ? `\n${gap}` : ''}`;
  const tableFrom = from + lead.length + quote.length;
  const c = cells[0][0];
  const selection = grid ? { anchor: tableFrom + lines.join('\n').length } : { anchor: tableFrom + c.from, head: tableFrom + c.to };
  view.dispatch({ changes: { from, to, insert: text }, selection, annotations: ONE_UNDO, scrollIntoView: true, userEvent: 'input' });
  view.focus();
}

// ---- Pasting a list. A list copied from another program (a web page, Google Docs, Notes,
// Word) arrives as plain text without its bullets or nesting, and as HTML with them. The paste
// is taken over only when that HTML has a list in it (src/paste.js); the lines go in at the
// cursor, each under the indent or quote marker of the line they land on. On an empty list
// item the first pasted item takes that item's place instead of nesting a second marker in it.
// Returns false for the places where the plain text is what belongs: code, tables, a link's
// address and HTML.
function pasteLists(view, lines) {
  const state = view.state, doc = state.doc, sel = state.selection.main;
  const line = doc.lineAt(sel.from);
  if (inCode(state, line) || tableAt(state)) return false;
  for (let nd = wholeTree(state).resolveInner(sel.from, -1); nd; nd = nd.parent) {
    if (/^(LinkReference|HTMLBlock|CommentBlock)$/.test(nd.name)) return false;
    // (Strictly inside: the cursor just after a link or a piece of code is not in it.)
    if (/^(InlineCode|URL|LinkTitle|LinkLabel|HTMLTag|Comment|Link|Image)$/.test(nd.name) && sel.from > nd.from && sel.from < nd.to) return false;
  }
  const QUOTE = /^(?:[ \t]*>)*[ \t]*/, ITEM = /^(?:[-*+]|\d+[.)])(?:[ \t]|$)/;
  const text = (l) => l.text.slice(QUOTE.exec(l.text)[0].length);   // a line without its indent and quote markers
  const inNote = (n) => footnoteList(state, wholeTree(state)).defs.some((d) => doc.line(n).from >= d.start && doc.line(n).from <= d.end);
  const before = line.text.slice(0, sel.from - line.from);
  const listFirst = !!lines.listFirst, listLast = !!lines.listLast;   // whether it starts, and ends, with a list item
  const m = /^((?:[ \t]*>)*[ \t]*)((?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?$/.exec(before);
  let from = sel.from, lead, head = '', marker = '';
  if (m) {
    lead = m[1];
    if (m[2] && listFirst) { from = line.from + lead.length; marker = m[2]; }
    else if (m[2]) lead += ' '.repeat(m[2].length);
    else if (line.number > 1 && (listFirst || lines.length > 1 || lines.notes?.length)) {
      // A list straight under a line of text is not always a list: "5." cannot interrupt a
      // paragraph, and "- " under one makes it a heading when the item is empty.
      const prev = text(doc.line(line.number - 1));
      // Under a footnote's note anything pasted would be read as more of the note.
      if (prev.trim() && (inNote(line.number - 1) || (listFirst && !ITEM.test(prev)))) { from = line.from + lead.trimEnd().length; head = `\n${lead}`; }   // (the line left empty keeps no trailing space)
    }
  } else {
    lead = QUOTE.exec(line.text)[0];
    // (A heading needs a line of its own as a list does.)
    if (listFirst || lines.headFirst || ((lines.length > 1 || lines.notes?.length) && inNote(line.number))) head = listFirst && ITEM.test(text(line)) ? `\n${lead}` : `\n${lead.trimEnd()}\n${lead}`;
  }
  const gap = lead.trimEnd();
  let body = lines.map((l, i) => (i === 0 ? l : l ? lead + l : gap)).join('\n');
  // Footnotes that came with the paste (Google Docs). They get numbers after the ones in use,
  // their notes go at the end of the document, and then all are renumbered by where they are.
  let notes = '';
  if (lines.notes && lines.notes.length) {
    const { refs, defs } = footnoteList(state, wholeTree(state));
    let top = 0;
    for (const f of [...refs, ...defs]) if (/^\d+$/.test(f.label)) top = Math.max(top, +f.label);
    const label = new Map(lines.notes.map((x, i) => [String(x.n), top + 1 + i]));
    body = body.replace(new RegExp(`${FOOTNOTE_MARK}(\\d+)${FOOTNOTE_MARK}`, 'g'), (_, k) => label.get(k));
    notes = lines.notes.map((x) => `[^${label.get(String(x.n))}]:${x.lines.length ? ` ${x.lines.join('\n    ')}` : ''}`).join('\n');
  }
  // Text after the pasted list, on this line or the next, would be read as more of the last
  // item if it came straight under it: it gets a blank line first. What was after the cursor
  // on an empty item keeps that item's marker.
  const lastLine = doc.lineAt(sel.to), rest = lastLine.text.slice(sel.to - lastLine.from);
  let tail = '';
  if (!listLast && !lines.headLast && lines.length === 1) tail = '';   // a phrase pasted into a sentence stays in it
  else if (rest.trim()) tail = marker ? `\n${lead}${marker}` : ITEM.test(rest.trimStart()) ? `\n${lead}` : `\n${gap}\n${lead}`;
  else if (listLast && lastLine.number < doc.lines) { const next = text(doc.line(lastLine.number + 1)); if (next.trim() && !ITEM.test(next)) tail = `\n${gap}`; }
  const cursor = from + head.length + body.length;
  // The notes go after the last text of the document, straight under its notes if it ends in them.
  const end = doc.length - /\s*$/.exec(doc.sliceString(Math.max(0, doc.length - 2000)))[0].length;
  const underNotes = notes && footnoteList(state, wholeTree(state)).defs.some((d) => d.end >= end);
  const atEnd = sel.to >= end;
  const changes = [{ from, to: sel.to, insert: head + body + tail + (notes && atEnd ? `\n\n${notes}` : '') }];
  if (notes && !atEnd) changes.push({ from: end, insert: (underNotes ? '\n' : '\n\n') + notes });
  let tr = state.update({ changes, selection: { anchor: cursor } });
  if (notes) {
    // Renumbering is worked out on the document as pasted and made part of the same change, so the paste is one undo.
    const after = tr.state, list = footnoteList(after, wholeTree(after));
    const again = renumber(list.refs, list.defs.map((d) => ({ ...d, text: after.doc.sliceString(d.start, d.end), fixed: after.doc.lineAt(d.start).from !== d.start })), numbering(list.refs, list.defs).map);
    if (again.length) { const more = after.changes(again); tr = state.update({ changes: tr.changes.compose(more), selection: { anchor: more.mapPos(cursor, 1) } }); }
  }
  view.dispatch({ changes: tr.changes, selection: tr.selection, scrollIntoView: true, userEvent: 'input.paste' });
  return true;
}

// ---- Footnotes. Insert Footnote puts `[^n]` at the cursor and an empty `[^n]: ` note among
// the notes at the end, with the cursor in it, and gives every numbered footnote the number
// its place in the text calls for. With the cursor in a note it goes back to the text, and
// on a reference it goes to the note, so the same key makes the round trip.
const wholeTree = (state) => ensureSyntaxTree(state, state.doc.length, 500) || syntaxTree(state);
function jumpTo(pos) {
  view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) }, effects: EditorView.scrollIntoView(pos, { y: 'center' }), userEvent: 'select' });
  view.focus();
}
// Where a footnote address leads: the start of a note's text, or just after the first
// reference to it (a reference inside the note itself does not count). null if nowhere.
function footnoteTarget(url) {
  const state = view.state, back = url.startsWith(FN_BACK);
  const label = url.slice((back ? FN_BACK : FN_NOTE).length);
  const { refs, defs } = footnoteList(state, wholeTree(state));
  const note = defs.find((d) => d.label === label);
  if (!back) return note ? Math.min(note.to + (state.doc.sliceString(note.to + 2, note.to + 3) === ' ' ? 3 : 2), note.end) : null;
  const ref = refs.find((r) => r.label === label && !(note && r.start >= note.start && r.start < note.end)) ;
  return ref ? ref.end : null;
}
function insertFootnote(view) {
  const state = view.state, doc = state.doc, at = state.selection.main.to;
  const { refs, defs } = footnoteList(state, wholeTree(state));
  const note = defs.find((d) => doc.lineAt(d.start).from <= at && at <= d.end);
  if (note) {
    const pos = footnoteTarget(FN_BACK + note.label);
    if (pos === null) notice(`Nothing in the text refers to footnote ${note.label}`); else jumpTo(pos);
    return;
  }
  const ref = refs.find((r) => r.start < at && at <= r.end);
  if (ref) {
    const pos = footnoteTarget(FN_NOTE + ref.label);
    if (pos === null) notice(`Footnote ${ref.label} has no note`); else jumpTo(pos);
    return;
  }
  if (inCode(state, doc.lineAt(at))) { notice('A footnote cannot go inside a code block'); return; }
  // Not inside a piece of markup, where it would break the markup and leave a note that
  // nothing refers to. An address counts from its first character to just after its last,
  // and a link from its closing bracket on (`[text]|(address)`).
  for (const side of [-1, 1]) for (let n = wholeTree(state).resolveInner(at, side); n; n = n.parent) {
    const within = n.from < at && at < n.to;
    const bad = (within && /^(InlineCode|LinkLabel|HTMLTag|HTMLBlock|Comment|CommentBlock|ProcessingInstruction|ProcessingInstructionBlock|EmphasisMark|StrikethroughMark|CodeMark|HeaderMark|LinkMark|ListMark|TaskMarker|TableDelimiter|Escape|Entity)$/.test(n.name))
      || (n.from <= at && at <= n.to && /^(URL|Autolink|LinkTitle)$/.test(n.name))
      || (n.from < at && at <= n.to && n.name === 'LinkReference')
      || (within && (n.name === 'Link' || n.name === 'Image') && linkParts(n).marks.length >= 2 && at > linkParts(n).textTo);
    if (bad) { notice('A footnote cannot go here'); return; }
  }
  const { map, number } = numbering(refs, defs, at);
  const changes = relabel(refs, defs, map);
  // On an empty line (or an empty quote line) directly under a note the reference would read as more of that note.
  const here = doc.lineAt(at);
  const underNote = !here.text.replace(/^[ \t>]*/, '').trim() && here.number > 1 && defs.some((d) => doc.lineAt(d.end).number === here.number - 1);
  changes.push({ from: underNote ? here.to : at, insert: `${underNote ? '\n' : ''}[^${number}]` });   // after the line's `>`, if it has one
  const text = `[^${number}]: `;
  const slot = noteSlot(defs, map, number);
  // A note beside another starts its line the way that one does (inside a quote, say).
  const lead = (d) => doc.sliceString(doc.lineAt(d.start).from, d.start);
  let pos, insert, back = 0;   // the cursor goes `back` characters before the end of what is inserted
  if (slot && slot.after) {
    pos = doc.lineAt(slot.after.end).to; insert = `\n${lead(slot.after)}${text}`;
  } else if (slot) {
    pos = doc.lineAt(slot.before.start).from; insert = `${lead(slot.before)}${text}\n`; back = 1;
  } else {
    // At the end of the document, a blank line below what is there, keeping a final line break.
    const last = doc.line(doc.lines), open = last.text === '' && at < last.from;
    pos = doc.length;
    if (!open) insert = `\n\n${text}`;
    else { insert = `${doc.line(doc.lines - 1).text.trim() ? '\n' : ''}${text}\n`; back = 1; }
  }
  changes.push({ from: pos, insert });
  const set = state.changes(changes);
  const anchor = (slot && slot.before ? set.mapPos(pos, -1) + insert.length : set.mapPos(pos, 1)) - back;
  view.dispatch({ changes: set, selection: { anchor }, annotations: ONE_UNDO, effects: EditorView.scrollIntoView(anchor, { y: 'center' }), userEvent: 'input' });
  view.focus();
}
// Format > Renumber Footnotes: for after footnotes were typed by hand, deleted or moved.
function renumberFootnotes(view) {
  const state = view.state;
  const { refs, defs } = footnoteList(state, wholeTree(state));
  const { map } = numbering(refs, defs);
  const changes = renumber(refs, defs.map((d) => ({ ...d, text: state.doc.sliceString(d.start, d.end), fixed: state.doc.lineAt(d.start).from !== d.start })), map);
  if (!changes.length) { notice(map.size ? 'The footnotes are already in order' : 'There are no numbered footnotes'); return; }
  view.dispatch({ changes, annotations: ONE_UNDO, userEvent: 'input' });
  view.focus();
}

// Tab. CodeMirror's own indentMore also indents blank lines inside the selection, which is how
// whitespace-only lines get made; this leaves them alone unless the blank line is all there is.
function indentLines(view) {
  const { state } = view;
  const lines = new Map();
  for (const l of selectedLines(state)) lines.set(l.from, l);
  const changes = state.changes([...lines.values()].filter((l) => lines.size === 1 || l.text.trim() !== '').map((l) => ({ from: l.from, insert: INDENT })));
  view.dispatch({ changes, selection: state.selection.map(changes, 1), userEvent: 'input.indent' });
  return true;
}

// The lines a list or heading command changes: the selected ones, without the blank lines of a
// multi-line selection and without lines of code. `at` is where the line's own text starts,
// after any `>` of a quote it is in, so a heading or list can be made inside a quote.
function commandLines(state) {
  const lines = new Map();
  for (const l of selectedLines(state)) lines.set(l.from, l);
  return [...lines.values()].filter((l) => (lines.size === 1 || l.text.trim() !== '') && !inCode(state, l)).map((l) => {
    const quote = /^(?:[ \t]{0,3}>[ \t]?)*/.exec(l.text)[0].length;
    return { at: l.from + quote, text: l.text.slice(quote), line: l };
  });
}

// Bullet, numbered and check lists (Format menu). If every selected line already is that kind
// of item the marker comes off; otherwise every line that is not becomes one, whatever it was
// before. Bullets and boxes that are already there are kept as written (a ticked box stays
// ticked). Numbers count separately at each depth of indentation and carry on from a numbered
// item just above the selection; an item that already has a number keeps its `.` or `)`.
function toggleList(view, kind) {
  const { state } = view;
  const items = commandLines(state).map(({ at, text, line }) => {
    const m = LIST_RE.exec(text);   // indent, marker, space, task box
    const is = !m ? null : m[4] ? 'task' : /\d/.test(m[2]) ? 'number' : 'bullet';
    const indent = m ? m[1] : /^[ \t]*/.exec(text)[0];
    return { from: at + indent.length, to: at + (m ? m[1].length + m[2].length + m[3].length + (m[4] || '').length : indent.length), is, depth: indent.length, quote: at - line.from, line, delim: is === 'number' ? m[2].slice(-1) : '.' };
  });
  const remove = items.every((it) => it.is === kind);
  // The number of the nearest item above `it` at its own depth, looking past blank lines and
  // deeper (nested) lines only.
  const numberAbove = (it) => {
    for (let n = it.line.number - 1; n >= 1 && n > it.line.number - 200; n--) {
      const text = state.doc.line(n).text.slice(it.quote);
      if (text.trim() === '') continue;
      const m = LIST_RE.exec(text), depth = /^[ \t]*/.exec(text)[0].length;
      if (depth > it.depth) continue;
      return m && depth === it.depth && /^\d+[.)]$/.test(m[2]) ? parseInt(m[2], 10) : 0;
    }
    return 0;
  };
  // counts: the last number used at each depth of indentation; delims: that list's `.` or `)`.
  const counts = new Map(), delims = new Map();
  const leave = (depth) => { for (const d of [...counts.keys()]) if (d > depth) { counts.delete(d); delims.delete(d); } };
  const changes = [];
  for (const it of items) {
    leave(it.depth);
    if (!counts.has(it.depth)) counts.set(it.depth, numberAbove(it));
    if (remove) { changes.push({ from: it.from, to: it.to }); continue; }
    if (kind === 'number') {
      counts.set(it.depth, counts.get(it.depth) + 1); delims.set(it.depth, it.delim);
      changes.push({ from: it.from, to: it.to, insert: `${counts.get(it.depth)}${it.delim} ` });
    } else if (it.is !== kind) changes.push({ from: it.from, to: it.to, insert: kind === 'bullet' ? '- ' : '- [ ] ' });
  }
  // The numbered items that follow are renumbered to carry on, at every depth the selection
  // touched, so adding an item does not leave two 3s and removing one leaves no gap. A list
  // ends at a line that is not a numbered item, at a change of `.` to `)`, and at the edge of a quote.
  const lastItem = items[items.length - 1];
  if (kind === 'number' && lastItem) {
    const quoteOf = (text) => /^(?:[ \t]{0,3}>[ \t]?)*/.exec(text)[0].length;
    for (let ln = lastItem.line.number + 1; ln <= state.doc.lines && counts.size; ln++) {
      const line = state.doc.line(ln);
      if (line.text.trim() === '') continue;
      if (quoteOf(line.text) !== lastItem.quote) break;
      const text = line.text.slice(lastItem.quote);
      if (text.trim() === '') continue;
      const m = LIST_RE.exec(text), depth = /^[ \t]*/.exec(text)[0].length;
      leave(depth);
      const numbered = m && /^\d+[.)]$/.test(m[2]);
      if (!numbered || (delims.has(depth) && delims.get(depth) !== m[2].slice(-1))) { counts.delete(depth); delims.delete(depth); leave(depth - 1); continue; }
      if (!counts.has(depth)) continue;   // a list the selection did not touch
      counts.set(depth, counts.get(depth) + 1); delims.set(depth, m[2].slice(-1));
      const want = `${counts.get(depth)}${m[2].slice(-1)}`, at = line.from + lastItem.quote + m[1].length;
      if (m[2] !== want) changes.push({ from: at, to: at + m[2].length, insert: want });
    }
  }
  const cs = state.changes(changes);
  // Mapped forwards, so a cursor at the start of the line ends up after the new marker.
  view.dispatch({ changes: cs, selection: state.selection.map(cs, 1), userEvent: 'input', annotations: ONE_UNDO });
  return true;
}

// Heading 1 to 6, or 0 for body text. Choosing the level a line already has turns it back
// into body text.
function setHeading(view, level) {
  const { state } = view;
  const items = commandLines(state).map(({ at, text, line }) => {
    // Inside a bullet or checklist item the heading goes after the marker (`- ## item`): nobody
    // wants a heading that reads "- item". A number is left in the heading's text, because
    // `1. Introduction` is far more often a numbered title than a list.
    const bullet = isListLine(state, line) && /^[ \t]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/.exec(text);   // not a `- - -` rule
    if (bullet) { at += bullet[0].length; text = text.slice(bullet[0].length); }
    const m = /^( {0,3})(#{1,6})([ \t]+|$)/.exec(text);
    return { from: at + (m ? m[1].length : 0), to: at + (m ? m[0].length : 0), level: m ? m[2].length : 0 };
  });
  const off = level === 0 || items.every((it) => it.level === level);
  const cs = state.changes(items.map((it) => ({ from: it.from, to: it.to, insert: off ? '' : `${'#'.repeat(level)} ` })));
  view.dispatch({ changes: cs, selection: state.selection.map(cs, 1), userEvent: 'input', annotations: ONE_UNDO });
  return true;
}

// ⌘K. Selected text becomes the link's text and the cursor lands between the parentheses,
// ready for the address. A selected address goes in the parentheses instead and the cursor
// lands in the brackets, as it does with nothing selected. Inside a link or image that already
// exists its address is selected for editing; a new link is never started inside one.
// A bare www. address in a link would be read as a file next to this one.
const withScheme = (url) => (/^www\./i.test(url) ? `https://${url}` : url);
function insertLink(view) {
  const { state } = view;
  const parsed = ensureSyntaxTree(state, state.selection.main.to, 100) || syntaxTree(state);
  const tr = state.changeByRange((range) => {
    const { from, to } = wrapRange(state, range);
    if (!range.empty && from === to) return { range };   // only a marker or a line break was selected
    for (const side of [1, -1]) {
      for (let nd = parsed.resolveInner(from, side); nd; nd = nd.parent) {
        // A bare address in the text (not one inside a link) becomes the link's address.
        if (nd.name === 'URL' && !/^(Link|Image|Autolink)$/.test(nd.parent ? nd.parent.name : '') && nd.from <= from && nd.to >= to) {
          return { changes: { from: nd.from, to: nd.to, insert: `[](${withScheme(state.doc.sliceString(nd.from, nd.to))})` }, range: EditorSelection.cursor(nd.from + 1) };
        }
        // Strictly inside: a cursor right after one link is the place to start the next.
        if (!/^(Link|Image|Autolink)$/.test(nd.name) || nd.from >= from || nd.to <= to) continue;
        if (nd.name === 'Autolink') { const u = nd.getChild('URL'); return { range: u ? EditorSelection.range(u.from, u.to) : range }; }
        const { marks, url } = linkParts(nd);
        if (url) return { range: EditorSelection.range(url.from, url.to) };
        if (marks.length === 4) return { range: EditorSelection.cursor(marks[3].from) };   // [ ] ( ) : an empty address sits before the last one
        if (linkTarget(state, nd) !== null) return { range };   // a reference link: its address is in its definition
        // Otherwise these are brackets that lead nowhere, drawn as plain text: treat them as text.
      }
    }
    const text = state.doc.sliceString(from, to);
    if (/^(https?:\/\/|mailto:|www\.)\S+$/i.test(text)) {
      return { changes: { from, to, insert: `[](${withScheme(text)})` }, range: EditorSelection.cursor(from + 1) };
    }
    return {
      changes: [{ from, insert: '[' }, { from: to, insert: ']()' }],
      range: EditorSelection.cursor(from === to ? from + 1 : to + 3),
    };
  });
  view.dispatch(tr, { scrollIntoView: true, userEvent: 'input', annotations: ONE_UNDO });
  view.focus();
  return true;
}

// Typing over a selection is done here, on the document, instead of being left to the browser.
// Left alone, the browser edits the page and CodeMirror reads the result back; when the
// selection ends at a line whose marker is drawn as a widget (a bullet, a hidden #) that
// reading goes wrong: the marker is lost and the widget's own text, the bullet glyph, is
// written into the file.
// An opening character wraps the selection instead of replacing it. The text stays selected,
// so a second * makes bold and a ( after a [ nests. With nothing selected nothing here applies:
// the character is typed as usual and no closing half is ever added on its own.
// No apostrophe: over a selected word it is far more often the start of 'tis or '90s than a quote.
const SURROUND = { '(': ')', '[': ']', '{': '}', '<': '>', '"': '"', '`': '`', '*': '*', '_': '_', '~': '~', '“': '”' };
// Where the closing halves added by a wrap are, so that typing the closer by hand afterwards
// (select a word, type "bye") steps over the one already there instead of doubling it. A
// position is forgotten when its character is deleted or the cursor is moved away from it.
const addCloser = StateEffect.define();
const closers = StateField.define({
  create: () => [],
  update(value, tr) {
    if (tr.docChanged) value = value.map((p) => tr.changes.mapPos(p, 1, MapMode.TrackDel)).filter((p) => p !== null);
    for (const ef of tr.effects) if (ef.is(addCloser)) value = [...value, ef.value];
    if (tr.selection && value.length) {
      // Keep only the run of closers that starts right at the cursor: `"])` after `(["x`.
      let next = tr.newSelection.main.head;
      value = [...value].sort((a, b) => a - b).filter((p) => (p === next ? (next++, true) : false));
    }
    return value;
  },
});
function typeOverSelection(v, text) {
  const { state } = v;
  const close = SURROUND[text];
  const inner = close && wrapRange(state, state.selection.main);
  // Nothing to go around (the selection was only a marker or a line break): a plain replacement.
  if (!close || inner.from === inner.to) { v.dispatch(state.replaceSelection(text), { userEvent: 'input.type', scrollIntoView: true }); return; }
  const added = [];
  v.dispatch(state.changeByRange((r) => {
    const { from, to } = wrapRange(state, r);
    added.push(addCloser.of(to + 1));   // where the closer is once the opener is in front of it
    return {
      changes: [{ from, insert: text }, { from: to, insert: close }],
      range: r.anchor <= r.head ? EditorSelection.range(from + 1, to + 1) : EditorSelection.range(to + 1, from + 1),
    };
  }), { effects: added, userEvent: 'input.type', scrollIntoView: true, annotations: ONE_UNDO });
}
// The closer typed by hand just before one a wrap put there: move over it.
function typeThroughCloser(v, text) {
  const head = v.state.selection.main.head;
  if (!v.state.field(closers).includes(head) || v.state.doc.sliceString(head, head + 1) !== text) return false;
  v.dispatch({ selection: { anchor: head + 1 }, scrollIntoView: true });
  return true;
}

// =====================================================================
// Editor setup
// =====================================================================
const viewMode = new Compartment();
// Spell checking is the browser's (on macOS, the system spellchecker); View > Check Spelling switches it.
const spell = new Compartment();
const spellAttrs = (on) => EditorView.contentAttributes.of({ spellcheck: on ? 'true' : 'false', autocorrect: 'off', autocapitalize: 'off' });
let spellOn = true;
// View > Line Numbers: a gutter of file line numbers, in Rendered and Raw alike. Every line of
// the file is a line on screen, so the numbers are the ones an agent or an error message uses.
const gutter = new Compartment();
let lineNumbersOn = false;
let view;
let pressed = null;   // the link under the first press of a possible double-click
// A click in the empty space after a line that ends in a link. The link's `](address)` is
// hidden, so the nearest place to the click is inside the link (it landed after the hidden
// `(`), and what was typed next went into the address. The end of the line is what was
// clicked: the cursor goes after the `)`. Set at the press (see linkEndAt), used by the filter
// below when the editor places the cursor for that press.
let endJump = null;
// The end of the hidden pieces `pos` is among, when it is strictly among them: { lo, to }, or null.
// Hidden means Rendered mode with the selection not in the link, which is when its markup shows.
function hiddenTail(state, pos, withNotes) {
  if (view.dom.classList.contains('raw-mode')) return null;
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    // A footnote's `[^1]` is the same: the click lands before its hidden `]`.
    const note = withNotes && n.name !== 'FootnoteDefinition' && !!footnoteLabel(state, n);
    if (n.name !== 'Link' && !note) continue;
    if (!note && linkTarget(state, n) === null) continue;   // (`[sic][^1]`: the footnote is found above, the brackets before it are text)
    const lo = note ? n.from + 1 : linkParts(n).textTo;
    if (pos < lo || pos >= n.to) return null;
    if (state.selection.ranges.some((r) => r.from <= n.to && r.to >= n.from)) return null;
    return { lo, to: n.to };
  }
  return null;
}
function linkEndAt(x, y) {
  const state = view.state, pos = view.posAtCoords({ x, y });
  if (pos == null || pos === 0) return null;
  const tail = hiddenTail(state, pos, true);
  if (!tail) return null;
  // Past the end of what is drawn, not on it. (Where the drawn text ends, not the box of its
  // last character: that character can be hidden markup or a picture, and its box is not as tall as the line.)
  const end = view.coordsAtPos(tail.lo, -1);
  if (!end || x <= end.left + 1) return null;
  // Only at the end of the line: closing `**` and the like may follow the link, text may not.
  return /^[*_~\s]*$/.test(state.doc.sliceString(tail.to, state.doc.lineAt(pos).to)) ? { ...tail, doc: state.doc } : null;
}
// Either end of the selection the press (or a drag or shift-click from it) makes, when it is
// among the hidden pieces, is moved past them: a selection that ended there cut the link in two.
// The same for any click or drag whose end lands inside a link's hidden address.
const clickPastLink = EditorState.transactionFilter.of((tr) => {
  if (endJump && (tr.docChanged || tr.startState.doc !== endJump.doc)) endJump = null;
  if (tr.docChanged || !tr.isUserEvent('select.pointer') || tr.newSelection.ranges.length > 1) return tr;
  const sel = tr.newSelection.main;
  const fix = (p) => {
    if (endJump && p >= endJump.lo && p < endJump.to) return endJump.to;
    const tail = hiddenTail(tr.startState, p, false);
    return tail && p > tail.lo ? tail.to : p;
  };
  const anchor = fix(sel.anchor), head = fix(sel.head);
  if (anchor === sel.anchor && head === sel.head) return tr;
  return [tr, { selection: anchor === head ? EditorSelection.cursor(head, -1) : EditorSelection.range(anchor, head) }];
});

// Fonts and the active line are set here rather than in styles.css because
// CodeMirror's base theme would otherwise win on specificity.
const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '17px', backgroundColor: 'transparent' },
  '.cm-scroller': { fontFamily: 'var(--prose-font)', lineHeight: '1.6', padding: '20px 0 40vh' },
  '.cm-content': { maxWidth: '720px', margin: '0 auto', padding: '0 48px', caretColor: 'var(--fg)' },
  '.cm-line': { padding: '0' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--muted)', fontFamily: 'var(--mono-font)', fontSize: '11.5px' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 14px', minWidth: '3ch', opacity: '0.75', lineHeight: '27.2px' },   // 17px x 1.6: level with the first row of an ordinary line
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--fg)', borderLeftWidth: '2px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--selection)' },
  '.cm-panels': { backgroundColor: 'var(--sidebar-bg)', color: 'var(--fg)' },
  // The Find panel's fields and buttons. CodeMirror's own are a light gradient and a white
  // field in every colour scheme, and they inherit this theme's text colour: in dark mode
  // that was pale text on pale buttons.
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--faint)' },
  '.cm-panel.cm-search': { padding: '6px 10px 8px', fontFamily: 'var(--prose-font)', fontSize: '13px' },
  '.cm-panel.cm-search label': { color: 'var(--fg)', fontSize: '13px' },
  '.cm-textfield': { backgroundColor: 'var(--bg)', color: 'var(--fg)', border: '1px solid var(--guide)', borderRadius: '4px', fontSize: '13px', padding: '3px 6px' },
  '.cm-textfield::placeholder': { color: 'var(--muted)', opacity: '1' },
  '.cm-textfield:focus': { outline: '2px solid var(--accent)', outlineOffset: '-1px' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--code-bg)', color: 'var(--fg)', border: '1px solid var(--guide)', borderRadius: '4px', fontSize: '13px', padding: '3px 10px' },
  '.cm-button:active': { backgroundImage: 'none', backgroundColor: 'var(--faint)' },
  '.cm-panel.cm-search [name=close]': { color: 'var(--fg)', fontSize: '16px' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--accent) 25%, transparent)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--accent) 50%, transparent)' },
  '&.raw-mode .cm-scroller': { fontFamily: 'var(--mono-font)', fontSize: '0.9em' },
});
let current = { file: null, folder: null, savedText: '', eol: '\n' };
let preferRaw = false;   // the last Rendered / Raw choice made on a Markdown file
let dirty = false;

// ---------- Find / Replace draft ----------
// The Find panel's fields are the only text inputs besides the document itself (which is
// the file, not a draft). Whatever is typed there is saved on every change and put back
// into the editor state before the panel can be shown, so it survives switching files,
// closing the panel and relaunching. One draft for the whole app: a search term is not
// specific to a file. Selecting text and pressing ⌘F replaces it on purpose, as in any editor.
const FIND_DRAFT_KEY = 'literal.find';
function loadFindDraft() {
  try { const s = localStorage.getItem(FIND_DRAFT_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
}
function saveFindDraft(q) {
  const draft = { search: q.search, replace: q.replace, caseSensitive: q.caseSensitive, regexp: q.regexp, wholeWord: q.wholeWord };
  try { localStorage.setItem(FIND_DRAFT_KEY, JSON.stringify(draft)); } catch {}
}
function withFindDraft(state) {
  const draft = loadFindDraft();
  if (!draft || typeof draft.search !== 'string') return state;
  return state.update({ effects: setSearchQuery.of(new SearchQuery(draft)) }).state;
}

// Keys the menu owns but CodeMirror's stock keymaps also bind. The editor sees a key first and
// the menu only gets what the editor leaves, so with these left in, ⇧⌘L selected every match
// instead of switching line numbers and ⇧⌘\ jumped to a bracket instead of showing the outline.
const MENU_KEYS = new Set(['Mod-Shift-l', 'Shift-Mod-\\']);
const withoutMenuKeys = (bindings) => bindings.filter((b) => !MENU_KEYS.has(b.key));

// ⌘F opens the Find panel, and closes it when it is already open (Escape closes it too).
const toggleFind = (v) => (searchPanelOpen(v.state) ? closeSearchPanel(v) : openSearchPanel(v));

function makeState(text) {
  return withFindDraft(EditorState.create({
    doc: text,
    extensions: [
      theme,
      history(),
      clickPastLink,
      search(),
      drawSelection(),
      dropCursor(),
      highlightActiveLine(),
      highlightTrailingWhitespace(),
      EditorView.lineWrapping,
      indentUnit.of(INDENT),
      EditorState.tabSize.of(2),
      markdown({ base: markdownLanguage, addKeymap: false, extensions: [footnotes] }),
      viewMode.of(rendered),
      spell.of(spellAttrs(spellOn)),
      gutter.of(lineNumbersOn ? lineNumbers() : []),
      selectHiddenPrefix,
      closers,
      emptyPair,
      removeAbandonedPair,
      keymap.of([
        { key: 'Enter', run: (v) => tableEnter(v) || insertNewline(v) },
        // Ctrl-b / Ctrl-i alongside the menu's ⌘B / ⌘I (listed before defaultKeymap, which binds Ctrl-b to cursor-left on macOS).
        // The menu's ⌘B / ⌘I / ⌘/ are bound here too: CodeMirror's defaultKeymap gives Mod-i to
        // selectParentSyntax (which selected the whole paragraph) and Mod-/ to toggleComment, and a key
        // the editor handles never reaches the menu.
        { key: 'Mod-b', run: (v) => { toggleWrap(v, '**'); return true; } },
        { key: 'Mod-i', run: (v) => { toggleWrap(v, '_'); return true; } },
        { key: 'Mod-/', run: () => { toggleRaw(); return true; } },
        { key: 'Ctrl-b', run: (v) => { toggleWrap(v, '**'); return true; } },
        { key: 'Ctrl-i', run: (v) => { toggleWrap(v, '_'); return true; } },
        // In a table Tab moves between cells; everywhere else it indents.
        { key: 'Tab', run: (v) => tableTab(v, 1) || indentLines(v) },
        { key: 'Shift-Tab', run: (v) => tableTab(v, -1) || indentLess(v) },
        // Before searchKeymap, whose Mod-f only ever opens. The scope makes it work from the panel's own fields.
        { key: 'Mod-f', run: toggleFind, scope: 'editor search-panel' },
        // ⌘] like Tab (CodeMirror's own would indent blank lines); ⌘[ is its indentLess already.
        { key: 'Mod-]', run: indentLines },
        ...withoutMenuKeys(searchKeymap),
        ...historyKeymap,
        ...withoutMenuKeys(defaultKeymap),
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) setDirty(u.state.doc.toString() !== current.savedText);
        if (u.docChanged || u.selectionSet) updateStatus();
        // A table wider than the window scrolls the editor sideways while the cursor is in it.
        // Nothing scrolls it back when the cursor leaves, and every other line would stay cut
        // off on the left.
        if (u.selectionSet && u.view.scrollDOM.scrollLeft > 0) {
          let inTable = false;
          for (let n = syntaxTree(u.state).resolveInner(u.state.selection.main.head, 0); n; n = n.parent) if (n.name === 'Table') inTable = true;
          if (!inTable) requestAnimationFrame(() => { u.view.scrollDOM.scrollLeft = 0; });
        }
        if (u.docChanged) scheduleOutline(); else if (u.selectionSet) markOutlineActive();
        for (const tr of u.transactions) for (const ef of tr.effects) if (ef.is(setSearchQuery)) saveFindDraft(ef.value);
      }),
      EditorView.domEventHandlers({
        // See typeOverSelection. Composition (accents, CJK input) is left to the browser: it
        // cannot be taken over part-way.
        beforeinput(e, v) {
          if (e.inputType !== 'insertText' || !e.data || e.isComposing || v.composing) return false;
          if (v.state.selection.main.empty) {
            if (!typeThroughCloser(v, e.data)) return false;
          } else typeOverSelection(v, e.data);
          e.preventDefault();
          return true;
        },
        // See pasteLists. Anything that goes wrong here leaves the ordinary paste to happen.
        paste(e, v) {
          try {
            const cd = e.clipboardData, html = cd && cd.getData('text/html');
            if (!html || (cd.files && cd.files.length)) return false;
            const lines = listsFromHtml(new DOMParser().parseFromString(html, 'text/html'), cd.getData('text/plain'), cd.getData(DOCS_CLIP));
            if (!lines || !pasteLists(v, lines)) return false;
          } catch (err) { console.error('paste as list failed', err); return false; }
          e.preventDefault();
          return true;
        },
        click(e) {
          if (!(e.metaKey || e.ctrlKey)) return false;
          const link = linkAtPoint(e.clientX, e.clientY, e.target);
          if (link) { followLink(link.url); return true; }
          return false;
        },
        // A double-click on a link's text opens it. The link is looked up at the first press,
        // not here: that press puts the cursor somewhere, which can show or hide markup and
        // slide a different link under the pointer before the second press lands.
        mousedown(e) {
          if (e.button !== 0) { pressed = null; return false; }
          // (A second press of a double-click keeps what the first found: by then the markup is showing and the point means something else.)
          if (e.detail <= 1) endJump = e.altKey || e.metaKey || e.ctrlKey ? null : linkEndAt(e.clientX, e.clientY);
          if (e.detail <= 1) {
            const link = e.shiftKey || e.altKey || e.metaKey || e.ctrlKey ? null : linkAtPoint(e.clientX, e.clientY, e.target);
            pressed = link && !link.onAddress ? { url: link.url, x: e.clientX, y: e.clientY } : null;
          }
          return false;
        },
        dblclick(e) {
          const p = pressed;
          pressed = null;
          // A pointer that has moved is a drag to select by word, not a double-click.
          if (!p || Math.abs(e.clientX - p.x) > 4 || Math.abs(e.clientY - p.y) > 4) return false;
          followLink(p.url);
          return true;
        },
      }),
    ],
  }));
}

// ⌘-click, double-click or Open Link from the right-click menu. Web and mail links go to the browser; a link with no scheme is a path
// relative to this file and opens here like a click in the sidebar. Anything else is ignored:
// handing an arbitrary scheme from a document to the OS can launch programs.
// `www.example.com` and a bare mail address are drawn as links without a scheme.
function fullUrl(url) {
  url = url.trim().replace(/^<|>$/g, '');
  if (/^www\./i.test(url)) return `https://${url}`;
  if (/^[^\s/:@]+@[^\s/:@]+\.[^\s/:@]+$/.test(url)) return `mailto:${url}`;
  return url;
}
// Whether followLink would do anything with it, so that a link that leads nowhere is not offered.
function canFollow(url) {
  if (url.startsWith(FN_NOTE) || url.startsWith(FN_BACK)) return footnoteTarget(url) !== null;
  url = fullUrl(url);
  if (/^(https?|mailto):/i.test(url)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(url) && !!current.file && !!url.replace(/#.*$/, '');
}
function followLink(url) {
  if (url.startsWith(FN_NOTE) || url.startsWith(FN_BACK)) { const pos = footnoteTarget(url); if (pos !== null) jumpTo(pos); return; }
  url = fullUrl(url);
  if (/^(https?|mailto):/i.test(url)) { api.openExternal(url); return; }
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || !current.file) return;
  let rel = url.replace(/#.*$/, '');
  if (!rel) return;
  try { rel = decodeURI(rel); } catch {}
  const parts = rel.startsWith('/') ? [''] : current.file.split('/').slice(0, -1);   // [''] is the root
  for (const seg of rel.split('/')) {
    if (seg === '..') { if (parts.length > 1) parts.pop(); }
    else if (seg && seg !== '.') parts.push(seg);
  }
  openLinked(parts.join('/'));
}
// A path from a link opens only as a document in this window. openFile hands anything that is
// not text to the OS, which is right for a row the person picked in the sidebar and wrong for
// a link: a document could point at a program, and macOS would run it.
async function openLinked(file) {
  if (file === current.file) return;
  const kind = await api.probeFile(file);
  const name = file.split('/').pop();
  if (kind === 'text') return openFile(file);
  notice(kind === 'missing' ? `Link not followed: ${name} does not exist` : kind === 'encoding' ? `Not opened: ${name} is not UTF-8 text` : `Link not followed: ${name} is not a text document`);
}

// The link that the character at a document position belongs to: its address, and whether
// the character is in the address rather than the text (the part in parentheses, or a
// `[label]: address` definition). A Link above wins over a URL inside it, so
// `[https://a.example](https://b.example)` leads to b from anywhere. An image's source is
// not a link, but an image inside a link belongs to that link.
function linkUrlAt(pos) {
  let bare = null, image = false, def = false;
  for (let n = syntaxTree(view.state).resolveInner(pos, 1); n; n = n.parent) {
    // A footnote: the reference leads to its note, and the number in front of a note back.
    const label = footnoteLabel(view.state, n);
    if (label || n.name === 'FootnoteDefinition') {
      const def = n.name === 'FootnoteDefinition';
      if (label && (!def || pos < label.to + 2)) return { url: (def ? FN_BACK : FN_NOTE) + view.state.doc.sliceString(label.from, label.to), onAddress: false };
      if (!def) break;
    }
    if (n.name === 'Link') {
      const url = linkTarget(view.state, n);
      if (url) return { url, onAddress: pos >= linkParts(n).textTo };
      break;
    }
    if (n.name === 'Image') image = true;
    if (n.name === 'LinkReference') def = true;
    if (!bare && (n.name === 'Autolink' || n.name === 'URL')) bare = view.state.doc.sliceString(n.from, n.to).replace(/^<|>$/g, '');
  }
  return bare && !image ? { url: bare, onAddress: def } : null;
}
// The link under a point of the window, or null; only one that followLink can follow.
// posAtCoords answers with the nearest position even for a point in the empty space beside
// or below the text, so the point must be inside the box of a character next to it.
function linkAtPoint(x, y, target) {
  if (!target || !target.closest || !target.closest('.cm-content')) return null;
  let link = null;
  const img = target.closest('.lm-image');
  if (img) link = linkUrlAt(view.posAtDOM(img));
  else {
    const pos = view.posAtCoords({ x, y });
    if (pos == null) return null;
    for (const p of [pos, pos - 1]) {
      const box = p >= 0 && p < view.state.doc.length ? view.coordsForChar(p) : null;
      if (box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) { link = linkUrlAt(p); break; }
    }
  }
  return link && canFollow(link.url) ? link : null;
}
// The link that was just right-clicked. The main process builds the right-click menu and asks
// for this; the page's contextmenu event always comes first.
// It also says whether the click was in the document, where Insert Footnote makes sense
// (the sidebar and the Find field are in the same page).
let contextLink = null, contextInDoc = false, contextInTable = false, contextPos = null;
document.addEventListener('contextmenu', (e) => {
  const link = view && linkAtPoint(e.clientX, e.clientY, e.target);
  contextLink = link ? link.url : null;
  contextInDoc = !!(view && e.target && e.target.closest && e.target.closest('.cm-content'));
  contextInTable = false;
  const pos = contextInDoc ? view.posAtCoords({ x: e.clientX, y: e.clientY }) : null;
  contextPos = pos;
  if (pos != null) for (let n = syntaxTree(view.state).resolveInner(pos, 0); n; n = n.parent) if (n.name === 'Table') contextInTable = true;
}, true);
// A command chosen from that menu is about the place that was clicked. A right-click usually
// leaves the cursor there, but not always (a click inside a selection keeps the selection,
// and a click on empty space may not move it), and a table command on a cursor somewhere
// else would change a different table. `always` is for those: they take the clicked cell
// even from inside a selection.
window.literalAtClick = (always) => {
  if (!view || contextPos == null) return;
  const pos = Math.min(contextPos, view.state.doc.length), s = view.state.selection.main;
  if (always) { if (!(s.empty && s.head === pos)) view.dispatch({ selection: { anchor: pos }, userEvent: 'select' }); return; }
  if (pos >= s.from && pos <= s.to) return;
  // Not in the middle of the word that was clicked: after it, where macOS's own right-click
  // selection of the word would have left the end of the selection.
  const word = view.state.wordAt(pos);
  view.dispatch({ selection: { anchor: word ? word.to : pos }, userEvent: 'select' });
};
window.literalContext = () => { const c = { link: contextLink, inDoc: contextInDoc, inTable: contextInTable }; contextLink = null; contextInDoc = contextInTable = false; return c; };

// =====================================================================
// Files, sidebar, status
// =====================================================================
const $ = (id) => document.getElementById(id);

function setDirty(d) {
  if (d === dirty) return;
  dirty = d;
  api.setDirty(dirty, current.file);
  updateTitle();
}
function updateTitle() {
  const name = current.file ? current.file.split('/').pop() : 'Untitled';
  document.title = `${name}${dirty ? ' — Edited' : ''}`;
  $('status-file').textContent = current.file || 'Untitled';
  const d = $('status-dirty');
  d.textContent = dirty ? 'Unsaved changes' : 'Saved';
  d.className = dirty ? 'dirty' : 'clean';
}
function updateStatus() {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  $('status-pos').textContent = `Ln ${line.number}, Col ${head - line.from + 1}`;
}

// ---------- line endings ----------
// The editor works in \n. A file that uses \r\n throughout is converted on the way in and back
// on the way out, so it round-trips byte for byte. A file with mixed endings cannot: it is read
// as \n and saved as \n. Everything compared with `current.savedText` is in the editor's form.
async function readDoc(file) {
  const raw = await api.readFile(file);
  const crlf = raw.includes('\r\n') && !/(^|[^\r])\n/.test(raw) && !/\r(?!\n)/.test(raw);
  return { text: raw.replace(/\r\n?/g, '\n'), eol: crlf ? '\r\n' : '\n' };
}
const toDisk = (text) => (current.eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text);
// What an IPC failure says, without Electron's "Error invoking remote method" preamble.
const errText = (err) => String(err && err.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

async function loadFile(file) {
  const { text, eol } = await readDoc(file);
  current.file = file;
  current.eol = eol;
  current.savedText = text;
  notice('');
  view.setState(makeState(text));
  dirty = false;
  api.setDirty(false, file);
  api.watchFile(file);
  applyRaw(isMarkdown(file) ? preferRaw : true);
  updateTitle(); updateStatus(); markActive(); updateOutline();
  api.setState({ file });
  // The sidebar always shows the folder the open file is in.
  const folder = file.slice(0, file.lastIndexOf('/'));
  if (!current.folder || !file.startsWith(current.folder + '/')) await loadFolder(folder);
  await revealInTree(file);
}

const notOpened = (file, kind) => notice(`Not opened: ${file.split('/').pop()} ${{ encoding: 'is not UTF-8 text', binary: 'is not a text file', large: 'is too large', missing: 'is no longer there' }[kind] || 'cannot be read'}`, true);

// `newWindow` opens the file in a window of its own instead of replacing this one.
async function openFile(file, newWindow = false) {
  if (file === current.file && !newWindow) return;
  const kind = await api.probeFile(file);
  if (kind === 'dir') { await loadFolder(file); return; }   // a folder dropped or opened from Finder
  if (kind === 'missing') { await refreshFolder(); return; }
  if (kind === 'encoding') { notOpened(file, kind); return; }
  if (kind !== 'text') { api.openPath(file); return; }   // binary or huge: hand it to the OS
  if (newWindow) { api.openInNewWindow(file); return; }
  if (dirty && !(await api.confirmDiscard())) return;
  await loadFile(file);
}

async function save() {
  if (!current.file) return saveAs();
  const file = current.file;
  try {
    // Another program may have written the file a moment ago (the watcher reports after 150 ms).
    // Fold that in first, or this write would silently replace it.
    const merged = await mergeFromDisk(file);
    if (file !== current.file) return false;
    const text = view.state.doc.toString();
    await api.writeFile(file, toDisk(text));
    current.savedText = text;
    setDirty(view.state.doc.toString() !== text);   // anything typed while the write was in flight is still unsaved
    api.notifySaved();
    if (!merged) notice('');   // a merge has just said something worth reading
    return true;
  } catch (err) {
    // Reported as not saved, so a window that was closing stays open with the text in it.
    notice(`Could not save: ${errText(err)}`, true);
    return false;
  }
}
async function saveAs() {
  const def = current.file || (current.folder ? `${current.folder}/Untitled.md` : 'Untitled.md');
  const file = await api.saveAsDialog(def);
  if (!file) return false;
  const text = view.state.doc.toString();
  try { await api.writeFile(file, toDisk(text)); }
  catch (err) { notice(`Could not save: ${errText(err)}`, true); return false; }
  current.file = file;
  current.savedText = text;
  dirty = view.state.doc.toString() !== text;
  api.setDirty(dirty, file);   // sent even when unchanged: it also moves the window's proxy icon to the new file
  api.watchFile(file);
  api.setState({ file });   // or the next launch reopens the old file, and Open would not find this window
  api.notifySaved();
  notice('');
  updateTitle(); updateOutline();   // the new name may or may not be Markdown
  if (!current.folder || !file.startsWith(current.folder + '/')) await loadFolder(file.slice(0, file.lastIndexOf('/'))); else await refreshFolder();
  await revealInTree(file);
  return true;
}

// ---------- changes made on disk while the file is open ----------
// Another program (typically an agent) wrote the file. Its changes are folded into the
// document in place: a three-way merge of what was loaded, what is in the editor and what
// is now on disk. Edits to different lines all survive; the cursor, scroll and undo history
// stay put. Where both changed the same lines, both versions are kept between conflict
// markers so nothing is lost silently. A merge that leaves new conflicts is written straight
// back to the file: the disk is the only place the other program can see them, and it
// resolves them the way the person does, by editing those lines (which arrives here as an
// ordinary change on disk). This is the one time the file is written without a Save.
// A change on disk that closes a conflict by dropping the editor's side does not get to: both
// versions stay in the window (keepDroppedSides), unsaved, and the person decides. That one is
// not written back, or a program that keeps choosing its own side would be answered forever.
// Merges run one at a time, in order; the promise resolves to true if that merge changed the
// document. Save waits on it, so a change the watcher has not reported yet is never overwritten.
let mergeChain = Promise.resolve();
function mergeFromDisk(file) {
  mergeChain = mergeChain.then(() => mergeOnce(file)).catch((err) => { console.error('merge from disk failed', err); return false; });
  return mergeChain;
}
async function mergeOnce(file, round = 0) {
  let disk;
  try { disk = await readDoc(file); } catch { return false; }
  if (file !== current.file) return false;
  current.eol = disk.eol;
  const text = disk.text;
  if (text === current.savedText) return false;
  const base = current.savedText.split('\n');
  const ours = view.state.doc.toString().split('\n');
  const theirs = text.split('\n');
  const { edits, conflicts } = merge3(base, ours, theirs);
  const kept = keepDroppedSides(ours, edits);
  const changes = joinTouching(edits).map((e) => lineEditToChange(view.state.doc, e));
  current.savedText = text;
  view.dispatch({ changes, annotations: Transaction.addToHistory.of(false), userEvent: 'disk' });
  const merged = view.state.doc.toString();
  let written = false;
  if (conflicts) {
    // Not if the file moved on while we merged: merge that first.
    let now = null;
    try { now = (await readDoc(file)).text; } catch {}
    if (file !== current.file) return true;
    if (now === text) {
      try { await api.writeFile(file, toDisk(merged)); current.savedText = merged; written = true; }
      catch (err) { console.error('could not write conflicts to disk', err); }
    } else if (now !== null && round < 5) { await mergeOnce(file, round + 1); return true; }
  }
  setDirty(view.state.doc.toString() !== current.savedText);
  const open = merged.split('\n').filter((l) => l === CONFLICT_START).length;   // counts ones left from earlier merges too
  if (kept) notice(`A change on disk dropped your text in ${kept} conflict${kept > 1 ? 's' : ''}: both versions kept here, not saved`, true);
  else if (open) notice(`Changed on disk: ${open} conflict${open > 1 ? 's' : ''} marked in the text${written ? ' and saved to the file' : ''}`, true);
  else notice(dirty ? 'Changed on disk: merged with your edits' : 'Reloaded from disk');
  return true;
}
// A line-range edit (0-based, half-open) as a CodeMirror change on `doc`.
function lineEditToChange(doc, e) {
  const text = e.lines.join('\n');
  const n = doc.lines;
  if (e.from === e.to) {
    if (e.from >= n) return { from: doc.length, insert: '\n' + text };
    return { from: doc.line(e.from + 1).from, insert: text + '\n' };
  }
  const from = doc.line(e.from + 1).from, to = doc.line(e.to).to;
  if (!e.lines.length) {
    if (e.to < n) return { from, to: doc.line(e.to + 1).from };
    if (e.from > 0) return { from: doc.line(e.from).to, to };
    return { from, to };
  }
  return { from, to, insert: text };
}
let noticeTimer = null;
function notice(text, sticky = false) {
  const el = $('status-notice');
  el.textContent = text;
  el.classList.toggle('warn', sticky);
  clearTimeout(noticeTimer);
  if (!sticky) noticeTimer = setTimeout(() => { el.textContent = ''; }, 6000);
}

// ---------- folder tree ----------
// The sidebar shows every file under the open folder as a tree. Each folder's contents
// are fetched when it is first expanded and cached until the next refresh.
const tree = { cache: new Map(), expanded: new Set() };
const isMarkdown = (f) => /\.(md|markdown|mdown)$/i.test(f);   // the extensions the app registers for

async function loadDir(dir) {
  const r = await api.listFolder(dir);
  tree.cache.set(dir, r);
  return r;
}
async function toggleDir(dir) {
  if (tree.expanded.has(dir)) tree.expanded.delete(dir);
  else { tree.expanded.add(dir); if (!tree.cache.has(dir)) await loadDir(dir); }
  renderTree();
  api.setState({ expanded: [...tree.expanded] });
}
function renderTree() {
  if (renaming) return;   // redrawing would throw away the name being typed; finishing the rename redraws
  const ul = $('file-list');
  ul.innerHTML = '';
  if (filter.query.trim()) renderMatches(ul);
  else if (current.folder) renderDir(current.folder, ul, 0);
  markActive();
}
function row(li, depth, onClick) {
  li.style.setProperty('--depth', depth);
  const r = document.createElement('div');
  r.className = 'row';
  r.addEventListener('click', onClick);
  li.appendChild(r);
  return r;
}
function renderDir(dir, ul, depth) {
  const r = tree.cache.get(dir);
  if (!r) return;
  for (const d of r.dirs) {
    const li = document.createElement('li');
    const open = tree.expanded.has(d.path);
    li.className = 'dir' + (open ? ' open' : '');
    li.dataset.path = d.path;
    li.title = d.path;
    const rw = row(li, depth, () => toggleDir(d.path));
    rw.addEventListener('contextmenu', (e) => { e.preventDefault(); rowMenu(d.path, true); });
    const chev = document.createElement('span'); chev.className = 'chev'; rw.appendChild(chev);
    const name = document.createElement('span'); name.className = 'name'; name.textContent = d.name; rw.appendChild(name);
    if (open) { const sub = document.createElement('ul'); renderDir(d.path, sub, depth + 1); li.appendChild(sub); }
    ul.appendChild(li);
  }
  for (const f of r.files) {
    const li = document.createElement('li');
    li.className = 'file' + (isMarkdown(f.name) ? ' md' : '');
    li.dataset.path = f.path;
    li.title = f.path;
    const rw = row(li, depth, (e) => openFile(f.path, e.metaKey || e.ctrlKey));
    rw.addEventListener('contextmenu', (e) => { e.preventDefault(); rowMenu(f.path, false); });
    const name = document.createElement('span'); name.className = 'name'; name.textContent = f.name; rw.appendChild(name);
    ul.appendChild(li);
  }
}
// ---------- find a file (the box above the tree) ----------
// While the box has text, the tree is replaced by a flat list of the files, anywhere under the
// folder, whose path contains every word typed. The tree only knows the folders that have
// been expanded, so the whole folder is listed once by the main process and kept until the
// next refresh. The text is saved with the window's state as it is typed.
const filter = { query: '', all: null, more: false, sel: 0, selPath: null, shown: [], loading: null, again: false };
const MATCH_ROWS = 300;
// One listing at a time: letters typed while one is on its way wait for it. `fresh` asks for
// another once it lands, for when the folder is known to have changed meanwhile.
function loadAll(fresh) {
  if (filter.loading) { if (fresh) filter.again = true; return filter.loading; }
  filter.loading = (async () => {
    try {
      do {
        filter.again = false;
        const folder = current.folder;
        if (!folder) break;
        const r = await api.listAll(folder);
        if (folder === current.folder) { filter.all = r.files; filter.more = r.more; }
        else if (filter.query.trim()) filter.again = true;   // the window moved to another folder meanwhile
      } while (filter.again);
    } catch (err) { console.error(err); }
    filter.loading = null;
  })();
  return filter.loading;
}
function setFilter(q) {
  if (q === filter.query) return;
  const was = filter.query.trim();
  filter.query = q; filter.sel = 0; filter.selPath = null;
  if ($('file-filter').value !== q) $('file-filter').value = q;
  api.setState({ filter: q });
  // A search that starts from an empty box reads the folder again: files come and go while
  // the window stays in front, and the last listing may be from long ago.
  if (!q.trim()) filter.all = null;
  else if (current.folder && (!was || !filter.all)) loadAll(!was).then(renderTree);
  renderTree();
}
// Compared in one Unicode form: macOS can hand back an accented name as letter + accent,
// and the keyboard types the single character.
const fold = (s) => s.normalize('NFC').toLowerCase();
function matchingFiles() {
  const words = fold(filter.query).split(/\s+/).filter(Boolean);
  const base = current.folder.length + 1, whole = words.join(' ');
  const out = [];
  for (const f of filter.all || []) {
    const rel = fold(f.path.slice(base)), name = fold(f.name);
    if (!words.every((w) => rel.includes(w))) continue;
    // A name that starts with what was typed, then a name that holds it, then a match that needs the folder's name.
    out.push({ f, rank: name.startsWith(whole) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2 });
  }
  out.sort((a, b) => a.rank - b.rank || a.f.name.localeCompare(b.f.name, undefined, { numeric: true, sensitivity: 'base' }) || a.f.path.localeCompare(b.f.path));
  return out.map((o) => o.f);
}
function renderMatches(ul) {
  const note = (text) => { const li = document.createElement('li'); li.className = 'note'; li.textContent = text; ul.appendChild(li); };
  filter.shown = [];
  if (!current.folder) { note('Open a folder to search it'); return; }
  if (!filter.all) { note('Looking…'); return; }
  const found = matchingFiles();
  filter.shown = found.slice(0, MATCH_ROWS);
  // The highlight stays on its file when the list is re-read, not on its place in the list.
  const kept = filter.selPath ? filter.shown.findIndex((f) => f.path === filter.selPath) : -1;
  filter.sel = kept >= 0 ? kept : Math.max(0, Math.min(filter.sel, filter.shown.length - 1));
  const base = current.folder.length + 1;
  filter.shown.forEach((f, i) => {
    const li = document.createElement('li');
    li.className = 'file match' + (isMarkdown(f.name) ? ' md' : '') + (i === filter.sel ? ' sel' : '');
    li.dataset.path = f.path;
    li.title = f.path;
    const rw = row(li, 0, (e) => openFile(f.path, e.metaKey || e.ctrlKey));
    rw.addEventListener('contextmenu', (e) => { e.preventDefault(); rowMenu(f.path, false); });
    const name = document.createElement('span'); name.className = 'name'; name.textContent = f.name; rw.appendChild(name);
    const dir = f.path.slice(base, f.path.length - f.name.length - 1);
    if (dir) { const where = document.createElement('span'); where.className = 'where'; where.textContent = dir; rw.appendChild(where); }
    ul.appendChild(li);
  });
  if (!found.length) note('No file matches');
  else if (found.length > MATCH_ROWS) note(`${found.length - MATCH_ROWS} more; type more to narrow it down`);
  if (filter.more) note('This folder is too large to search all of it');
}
function moveMatch(by) {
  if (!filter.shown.length) return;
  filter.sel = Math.max(0, Math.min(filter.shown.length - 1, filter.sel + by));
  filter.selPath = filter.shown[filter.sel].path;
  const rows = $('file-list').querySelectorAll('li.match');
  rows.forEach((li, i) => li.classList.toggle('sel', i === filter.sel));
  if (rows[filter.sel]) rows[filter.sel].scrollIntoView({ block: 'nearest' });
}
function filterKey(e) {
  if (e.isComposing || e.keyCode === 229) return;   // an input method is choosing a character: its Enter and arrows are not ours
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveMatch(e.key === 'ArrowDown' ? 1 : -1); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const f = filter.shown[filter.sel];
    if (f) openFile(f.path, e.metaKey || e.ctrlKey);
  }
  else if (e.key === 'Escape') { e.preventDefault(); setFilter(''); view.focus(); }
}
function focusFilter() {
  setSidebar(true);
  const box = $('file-filter');
  box.focus(); box.select();
}

// Expand every folder between the open folder and `file`, so the active file is visible.
async function revealInTree(file) {
  if (!current.folder || !file.startsWith(current.folder + '/')) return;
  const parts = file.slice(current.folder.length + 1).split('/');
  parts.pop();
  let dir = current.folder, changed = false;
  for (const p of parts) {
    dir = `${dir}/${p}`;
    if (!tree.expanded.has(dir)) { tree.expanded.add(dir); changed = true; }
    if (!tree.cache.has(dir)) await loadDir(dir);
  }
  if (changed) api.setState({ expanded: [...tree.expanded] });
  renderTree();
  const li = $('file-list').querySelector('li.active');
  if (li) li.scrollIntoView({ block: 'nearest' });
}

async function loadFolder(folder, expanded = [], restoring = false) {
  // What was typed was about the folder before (or about none). At launch it is this folder's.
  if (current.folder !== folder) { filter.all = null; if (!restoring) setFilter(''); }
  current.folder = folder;
  tree.expanded = new Set(expanded.filter((d) => d.startsWith(folder + '/')));
  $('folder-name').textContent = folder.split('/').pop();
  $('folder-name').title = folder;
  await refreshFolder();
  api.setState({ folder, expanded: [...tree.expanded] });
}
async function refreshFolder() {
  if (!current.folder) return;
  tree.cache.clear();
  await loadDir(current.folder);
  for (const d of tree.expanded) await loadDir(d);
  // The old list stays on screen until the new one arrives, so the matches do not blink.
  if (filter.query.trim()) await loadAll(true); else filter.all = null;
  renderTree();
}
// ---------- rename in place ----------
// Rename… (File menu, or right-click a row) turns the row's name into a text field, the way
// Finder does. Enter or clicking away commits; Escape cancels. The main process does the
// rename and tells every window, so the open document follows its file to the new name.
let renaming = null;
async function rowMenu(p, isDir) {
  const choice = await api.sidebarMenu(p, isDir);
  if (choice === 'rename') startRename(p);
  else if (choice === 'new-window') api.openInNewWindow(p);
  else if (choice === 'reveal') api.reveal(p);
}
function startRename(p, done) {
  if (renaming) return;
  const li = $('file-list').querySelector(`li[data-path="${CSS.escape(p)}"]`);
  const nameEl = li && li.querySelector(':scope > .row > .name');
  if (!nameEl) return;
  const old = nameEl.textContent;
  const input = document.createElement('input');
  input.className = 'rename';
  input.value = old;
  input.spellcheck = false;
  nameEl.replaceWith(input);
  renaming = { path: p, input };
  const dot = old.lastIndexOf('.');
  input.focus();
  input.setSelectionRange(0, dot > 0 ? dot : old.length);   // select the name, not the extension
  const finish = async (commit) => {
    if (!renaming || renaming.input !== input) return;
    renaming = null;
    const name = input.value.trim();
    if (commit && name && name !== old) await renameEntry(p, name);
    else renderTree();
    if (done) done();
  };
  // Keys and clicks must not reach the row (which would open the file) or the editor.
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;   // an input method's Enter picks a character, it does not finish the name
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  for (const ev of ['click', 'mousedown', 'dblclick', 'contextmenu']) input.addEventListener(ev, (e) => e.stopPropagation());
}
// ---------- new document ----------
// The + at the bottom of the sidebar. The file is created on disk straight away, next to the
// open file (or at the top of the sidebar's folder), opened in this window, and its name is
// put into rename so it can be typed over; Enter or Escape then lands in the empty document.
// With no folder open there is nowhere obvious to put it, so the save dialog asks.
async function newDocument() {
  if (renaming) return;
  if (dirty && !(await api.confirmDiscard())) return;
  setFilter('');   // the new file's row has to be in the list for its name to be typed
  let file;
  if (current.folder) {
    const inTree = current.file && current.file.startsWith(current.folder + '/');
    const r = await api.createFile(inTree ? current.file.slice(0, current.file.lastIndexOf('/')) : current.folder);
    if (r.error) { notice(r.error); return; }
    file = r.path;
  } else {
    file = await api.saveAsDialog('Untitled.md');
    if (!file) return;
    await api.writeFile(file, '');
  }
  await loadFile(file);   // also refreshes the tree, which was listed before the file existed
  if (current.folder) {
    setSidebar(true);   // the name is typed in the sidebar row, so it has to be on screen
    await refreshFolder(); await revealInTree(file); startRename(file, () => view.focus());
  }
  else view.focus();
}
async function renameEntry(from, name) {
  const to = `${from.slice(0, from.lastIndexOf('/'))}/${name}`;
  const err = await api.renamePath(from, to);
  if (err) { notice(err); renderTree(); }
  // On success the main process sends path-renamed to every window, including this one.
}
const remap = (p, from, to) => (p === from ? to : p && p.startsWith(from + '/') ? to + p.slice(from.length) : p);
async function onPathRenamed(from, to) {
  const file = remap(current.file, from, to);
  if (file !== current.file) {
    current.file = file;
    api.watchFile(file);
    api.setDirty(dirty, file);   // keeps the window's proxy icon on the file
    api.setState({ file });
    updateTitle(); updateOutline();   // a new extension can make it Markdown, or stop it being
  }
  if (!current.folder) return;
  tree.expanded = new Set([...tree.expanded].map((d) => remap(d, from, to)));
  const folder = remap(current.folder, from, to);
  if (folder !== current.folder) {
    current.folder = folder;
    $('folder-name').textContent = folder.split('/').pop();
    $('folder-name').title = folder;
  }
  api.setState({ folder, expanded: [...tree.expanded] });
  await refreshFolder();
  const li = $('file-list').querySelector('li.active');
  if (li) li.scrollIntoView({ block: 'nearest' });
}

function markActive() {
  for (const li of $('file-list').querySelectorAll('li.file')) li.classList.toggle('active', li.dataset.path === current.file);
}

// The column both sidebars share goes away when neither is shown.
function syncLeft() { $('left').classList.toggle('hidden', $('sidebar').classList.contains('hidden') && $('outline').classList.contains('hidden')); }
function setSidebar(visible) {
  $('sidebar').classList.toggle('hidden', !visible);
  $('sidebar-handle').classList.toggle('hidden', visible);
  syncLeft();
  api.setState({ sidebarHidden: !visible });
}

// ---------- outline (under the file tree) ----------
// The open document's headings, read from the same syntax tree the Rendered decorations use,
// so a `#` inside a code block is never listed. Click one to jump to it; the section the
// cursor is in is highlighted. Only Markdown files have an outline: in any other text file a
// `#` line is a comment, not a heading.
let outlineItems = [];   // [{ from, level, text }] in document order
let outlineTimer = null;
function scheduleOutline() { clearTimeout(outlineTimer); outlineTimer = setTimeout(updateOutline, 150); }
function updateOutline() {
  clearTimeout(outlineTimer);
  const list = $('outline-list');
  if ($('outline').classList.contains('hidden')) return;   // rebuilt when it is shown again
  outlineItems = [];
  const state = view.state;
  if (!current.file || isMarkdown(current.file)) {
    // syntaxTree alone may stop short of the end of a long document that was just loaded.
    const tree = ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);
    tree.iterate({ enter(n) {
      const m = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
      if (!m) return;
      // From the heading's own start, not the line's: `> # Title` is a heading inside a quote.
      const text = state.doc.sliceString(n.from, Math.min(n.to, state.doc.lineAt(n.from).to)).replace(/^\s*#{1,6}\s*/, '').replace(/\s+#+\s*$/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|~~|`/g, '').trim();   // a label, so without the inline markup
      outlineItems.push({ from: n.from, level: Number(m[1]), text: text || '(empty heading)' });
      return false;
    } });
  }
  list.textContent = '';
  if (!outlineItems.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = current.file && !isMarkdown(current.file) ? 'Not a Markdown file' : 'No headings';
    list.appendChild(li);
    return;
  }
  // Indent relative to the shallowest heading, so a document that starts at ## is not pushed in.
  const top = Math.min(...outlineItems.map((h) => h.level));
  outlineItems.forEach((h, i) => {
    const li = document.createElement('li');
    li.textContent = h.text;
    li.title = h.text;
    li.dataset.index = i;
    li.style.setProperty('--depth', h.level - top);
    if (h.level === top) li.classList.add('top');
    list.appendChild(li);
  });
  markOutlineActive();
}
function markOutlineActive() {
  if (!outlineItems.length || $('outline').classList.contains('hidden')) return;
  const head = view.state.selection.main.head;
  let active = -1;
  for (let i = 0; i < outlineItems.length && outlineItems[i].from <= head; i++) active = i;
  $('outline-list').childNodes.forEach((li, i) => {
    li.classList.toggle('active', i === active);
    if (i === active) li.scrollIntoView({ block: 'nearest' });
  });
}
function jumpToHeading(i) {
  const h = outlineItems[i];
  if (!h) return;
  const pos = Math.min(h.from, view.state.doc.length);
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 12 }) });
  view.focus();
}
function setOutline(visible) {
  $('outline').classList.toggle('hidden', !visible);
  $('outline-handle').classList.toggle('hidden', visible);
  syncLeft();
  api.setState({ outlineHidden: !visible });
  if (visible) updateOutline();
}

// ---------- Rendered / Raw ----------
// Rendered shows the document as a page; Raw shows the exact source text in monospace.
// Both edit the same text, so switching never changes the file.
let rawOn = false;
function applyRaw(on) {
  rawOn = on;
  view.dom.classList.toggle('raw-mode', on);   // first: drawing a table reads the font, and Raw has its own
  view.dispatch({ effects: viewMode.reconfigure(on ? [] : rendered) });
  $('mode-rendered').classList.toggle('active', !on);
  $('mode-raw').classList.toggle('active', on);
  $('mode-rendered').setAttribute('aria-checked', String(!on));
  $('mode-raw').setAttribute('aria-checked', String(on));
}
// Choosing a mode by hand is remembered for the next Markdown file; other files always open Raw.
function chooseMode(raw) {
  applyRaw(raw);
  if (!current.file || isMarkdown(current.file)) { preferRaw = raw; api.setState({ raw }); }
  view.focus();
}
function toggleRaw() { chooseMode(!rawOn); }

// =====================================================================
// Boot
// =====================================================================
const inField = () => { const a = document.activeElement; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA'); };

async function boot() {
  document.documentElement.style.setProperty('--indent', `${INDENT_EM}em`);
  view = new EditorView({ state: makeState(''), parent: $('editor') });
  window.literalView = view;   // for debugging from View > Toggle Developer Tools
  updateTitle(); updateStatus();

  $('choose-folder').addEventListener('click', async () => { const f = await api.openFolderDialog(); if (f) loadFolder(f); });
  $('sidebar-collapse').addEventListener('click', () => setSidebar(false));
  $('new-file').addEventListener('click', newDocument);
  $('file-filter').addEventListener('input', (e) => setFilter(e.target.value));
  $('file-filter').addEventListener('keydown', filterKey);
  $('sidebar-handle').addEventListener('click', () => setSidebar(true));
  $('outline-collapse').addEventListener('click', () => setOutline(false));
  $('outline-handle').addEventListener('click', () => setOutline(true));
  $('outline-list').addEventListener('click', (e) => { const li = e.target.closest('li[data-index]'); if (li) jumpToHeading(Number(li.dataset.index)); });
  $('mode-rendered').addEventListener('click', () => chooseMode(false));
  $('mode-raw').addEventListener('click', () => chooseMode(true));

  api.onMenu(async (cmd) => {
    switch (cmd) {
      case 'save': { if (!(await save())) api.notifySaveCancelled(); return; }
      case 'save-as': return saveAs();
      case 'new-document': return newDocument();
      case 'reveal': return api.reveal(current.file);
      case 'find-file': focusFilter(); return;
      case 'rename': if (current.file) { setFilter(''); setSidebar(true); await revealInTree(current.file); startRename(current.file); } return;   // the name is edited in its sidebar row
      // The menu owns these keys, so they arrive here even while typing in the Find or rename
      // field. There they belong to that field, not to the document behind it.
      case 'undo': if (inField()) document.execCommand('undo'); else undo(view); return;
      case 'redo': if (inField()) document.execCommand('redo'); else redo(view); return;
      case 'paste-plain': {
        const text = await api.clipboardText();
        if (!text) return;
        if (inField()) document.execCommand('insertText', false, text);
        else { view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' }); view.focus(); }
        return;
      }
      case 'find': toggleFind(view); return;
      case 'bold': if (!inField()) toggleWrap(view, '**'); return;
      case 'italic': if (!inField()) toggleWrap(view, '_'); return;
      case 'strike': if (!inField()) toggleWrap(view, '~~'); return;
      case 'code': if (!inField()) toggleWrap(view, '`'); return;
      case 'link': if (!inField()) insertLink(view); return;
      case 'bullet': case 'number': case 'task': if (!inField()) toggleList(view, cmd); return;
      case 'table-insert': if (!inField()) insertTable(view); return;
      case 'footnote': if (!inField()) insertFootnote(view); return;
      case 'footnote-renumber': if (!inField()) renumberFootnotes(view); return;
      case 'indent': if (!inField()) indentLines(view); return;
      case 'outdent': if (!inField()) indentLess(view); return;
      case 'find-next': findNext(view); return;
      case 'find-previous': findPrevious(view); return;
      case 'toggle-sidebar': setSidebar($('sidebar').classList.contains('hidden')); return;
      case 'toggle-outline': setOutline($('outline').classList.contains('hidden')); return;
      case 'toggle-raw': return toggleRaw();
      default:
        if (inField()) return;
        if (/^heading-[0-6]$/.test(cmd)) setHeading(view, Number(cmd.slice(-1)));
        else if (cmd.startsWith('table-')) editTable(view, cmd.slice(6));
        return;
    }
  });
  // A path routed here by the main process. It can arrive while the saved folder and file are
  // still being restored below; it waits for that, or the two would race for the sidebar.
  let openedFromOS = false, booted;
  const ready = new Promise((resolve) => { booted = resolve; });
  // Main is told when the path has been dealt with, opened or not: it holds this window for the path until then.
  api.onFollowLink((url) => followLink(url));
  api.onOpenPath((file) => { openedFromOS = true; ready.then(() => openFile(file)).catch((err) => notOpened(file)).finally(() => api.openSettled()); });
  api.onFileChanged((file) => { if (file === current.file) mergeFromDisk(file); });
  api.onPathRenamed(onPathRenamed);
  api.onLineNumbers((on) => { lineNumbersOn = on; view.dispatch({ effects: gutter.reconfigure(on ? lineNumbers() : []) }); });
  api.onSpellcheck((on) => { spellOn = on; view.dispatch({ effects: spell.reconfigure(spellAttrs(on)) }); });

  // drag & drop a file onto the window
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    const p = f && api.pathForFile(f);   // File.path no longer exists in Electron
    if (p) openFile(p);
  });
  // Files an agent created or removed while the window was in the background.
  window.addEventListener('focus', () => { refreshFolder(); });

  const st = await api.getState();
  preferRaw = !!st.raw;
  spellOn = st.spell !== false;
  lineNumbersOn = !!st.lineNumbers;
  view.dispatch({ effects: gutter.reconfigure(lineNumbersOn ? lineNumbers() : []) });
  view.dispatch({ effects: spell.reconfigure(spellAttrs(spellOn)) });
  applyRaw(preferRaw);
  if (st.sidebarHidden) setSidebar(false);
  if (st.outlineHidden) setOutline(false);
  // Before the folder is listed, so the box is never seen empty and the tree never flashes.
  if (st.filter && typeof st.filter === 'string') { filter.query = st.filter; $('file-filter').value = st.filter; }
  if (st.folder) await loadFolder(st.folder, st.expanded || [], true);
  if (st.file && !openedFromOS) {
    // A folder remembered as the file (older builds did this) is shown as the sidebar instead.
    // Anything else that cannot be edited (gone, binary, not UTF-8) is not loaded: this path is
    // also how File > Open and Finder hand a file over, and reading such a file as text and
    // saving it would damage it. The window forgets it, so it counts as empty and is reused.
    const kind = await api.probeFile(st.file);
    if (kind === 'dir') { await loadFolder(st.file); api.setState({ file: null }); }
    // A file that is simply not there right now (a volume not mounted, a download not finished)
    // is not forgotten: the window keeps it and the next launch tries again.
    else if (kind === 'missing') { notOpened(st.file, kind); api.fileUnavailable(); }
    else if (kind !== 'text') { notOpened(st.file, kind); api.setState({ file: null }); }
    else { try { await loadFile(st.file); } catch (err) { notOpened(st.file); api.fileUnavailable(); } }
  }
  updateOutline();
  view.focus();
  booted();
}
boot();
