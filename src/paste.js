// Lists on the clipboard. Other programs put a copied list on the clipboard twice: as plain
// text, where the bullets and the nesting are usually gone, and as HTML, where they are not.
// This reads the HTML and writes the lists as Markdown, and links as [text](address). Nothing
// else: every other block comes out as its plain text, and bold and the like are not carried over.
// It takes a parsed document (DOMParser's) and has no editor in it.

const BLOCK = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'TABLE', 'THEAD', 'TBODY', 'TR', 'PRE', 'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION', 'HR', 'ADDRESS', 'FORM']);
// One of these after another is the next line, not a new paragraph: Notes and Gmail write a <div> per line.
const TIGHT = new Set(['DIV', 'DT', 'DD', 'TR']);
const SKIP = new Set(['STYLE', 'SCRIPT', 'HEAD', 'TITLE', 'META', 'LINK', 'TEMPLATE', 'NOSCRIPT']);
const tag = (n) => n.tagName.toUpperCase();   // inside an <svg> the names are lower-case
const style = (n) => n.getAttribute('style') || '';
const skipped = (n) => SKIP.has(tag(n)) || /display\s*:\s*none/i.test(style(n));
const isList = (n) => n.nodeType === 1 && (tag(n) === 'UL' || tag(n) === 'OL');
// Word does not use <ul>: each item is a paragraph whose style names its list and level.
// (Only a <p>: a numbered heading has the same style and is not a list item.)
const wordLevel = (n) => { const m = n.nodeType === 1 && tag(n) === 'P' && /mso-list:[^;"']*level(\d+)/i.exec(style(n)); return m ? +m[1] : 0; };

// The lines of an item or paragraph: runs of white space become one space, <br> a new line.
// A tab is only ever one this file put between two cells of a table row.
const tidy = (s) => s.split('\n').map((l) => l.replace(/[ \r\f\u00a0]+/g, ' ').replace(/ *\t */g, '\t').trim()).filter(Boolean);
// Text that would be read as a marker at the start of an item is escaped: an item "- dash"
// is the words, not a list inside the item.
const literal = (l) => l.replace(/^([-+*])(?=\s|$)/, '\\$1').replace(/^(\d+)([.)])(?=\s|$)/, '$1\\$2').replace(/^\[(?=[ xX]\]\s)/, '\\[');

// Entries, in document order: { lines, tight } for a paragraph, { gap } for an empty line,
// an item { level, ordered, n, task, lines } with level 1 the outermost, or { cont: level, lines }
// for text of an item that comes after a list nested in it.
function read(root) {
  const out = [];
  out.links = 0;
  let buf = '', gen = 0;   // gen counts the times buf was emptied, for linked()
  const flush = (tight = false) => {
    const lines = tidy(buf), empty = !lines.length && buf.includes('\n');
    buf = ''; gen++;
    if (lines.length) out.push({ lines, tight }); else if (empty && tight) out.push({ gap: true });
  };
  const brk = () => { if (buf && !buf.endsWith('\n')) buf += '\n'; };
  // A <pre> keeps its lines and spaces, as a fenced block.
  const pre = (n) => {
    const code = n.textContent.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
    if (!code) return null;
    let fence = '```'; while (code.includes(fence)) fence += '`';
    return [fence, ...code.split('\n'), fence];
  };
  const PRE = '\u0001';   // stands in a buffer for the lines of a <pre>, which tidy must not touch
  const pres = [];
  const lines = () => { const ls = []; for (const l of tidy(buf)) { if (l.startsWith(PRE)) ls.push(...pres[+l.slice(1)]); else ls.push(l); } buf = ''; gen++; return ls; };
  // A link: `walk` adds its text to buf, which is then wrapped as [text](address). Only an
  // address that leads somewhere from a document (not "#top", not a script), and only text on
  // one line. A link whose text is its own address stays the bare address.
  const linked = (a, walk) => {
    const href = (a.getAttribute('href') || '').trim();
    const start = buf.length, was = gen;
    walk();
    if (!/^(?:https?:\/\/|mailto:)\S/i.test(href) || gen !== was) return;
    const added = buf.slice(start), text = added.trim();
    if (!text || /[\n\t\u0001]/.test(added)) return;
    const bare = (u) => u.replace(/^(?:https?:\/\/|mailto:)/i, '').replace(/\/$/, '');
    const url = href.replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/</g, '%3C').replace(/>/g, '%3E');
    const md = bare(text) === bare(href) ? (/^(?:https?:|mailto:|www\.)/i.test(text) || /^mailto:/i.test(href) ? text : href) : `[${text.replace(/([\[\]\\])/g, '\\$1')}](${url})`;
    buf = buf.slice(0, start) + added.slice(0, added.length - added.trimStart().length) + md + added.slice(added.trimEnd().length);
    out.links++;
  };

  const inline = (n, stop) => {
    if (n.nodeType === 3) { buf += n.nodeValue.replace(/\s+/g, ' '); return; }
    if (n.nodeType !== 1 || skipped(n)) return;
    const t = tag(n);
    if (t === 'BR') { buf += '\n'; return; }
    if (stop && stop(n)) return;
    if (t === 'PRE') { const p = pre(n); if (p) { brk(); buf += `${PRE}${pres.push(p) - 1}\n`; } return; }
    if (t === 'TD' || t === 'TH') { if (buf && !buf.endsWith('\n')) buf += '\t'; }
    const blk = BLOCK.has(t);
    if (blk) brk();
    if (t === 'A') linked(n, () => { for (const c of n.childNodes) inline(c, stop); });
    else for (const c of n.childNodes) inline(c, stop);
    if (blk) brk();
  };
  const hasBlock = (n) => { for (const c of n.childNodes) if (c.nodeType === 1 && (BLOCK.has(tag(c)) || isList(c) || tag(c) === 'LI' || hasBlock(c))) return true; return false; };

  const item = (li, level, ordered, n) => {
    flush();
    let task = null, emitted = false;
    if (li.getAttribute('role') === 'checkbox') task = li.getAttribute('aria-checked') === 'true';
    // Quill-based editors: one flat list, the kind and the depth of each item in attributes.
    const kind = li.getAttribute('data-list');
    if (kind) { ordered = kind === 'ordered'; if (kind === 'checked' || kind === 'unchecked') task = kind === 'checked'; }
    const deeper = /(?:^|\s)ql-indent-(\d+)/.exec(li.getAttribute('class') || '');
    if (deeper) level += +deeper[1];
    // The item's own text is what comes before the lists nested in it; text after one of
    // them still belongs to the item and is written under it.
    const own = () => {
      const ls = lines();
      if (!ls.length) return;
      if (emitted) out.push({ cont: level, lines: ls });
      else { ls[0] = literal(ls[0]); out.push({ level, ordered, n, task, lines: ls }); emitted = true; }
    };
    let nested = false;
    inline(li, (c) => {
      if (isList(c)) { own(); nested = true; list(c, level + 1); return true; }
      if (tag(c) === 'INPUT') { if ((c.getAttribute('type') || '').toLowerCase() === 'checkbox') task = c.hasAttribute('checked'); return true; }
      return false;
    });
    own();
    // (An item that is only a nested list, as a copy that starts part-way down writes it, has no line of its own.)
    if (!emitted && !nested) out.push({ level, ordered, n, task, lines: [] });
  };
  const list = (el, level) => {
    flush();
    const ordered = tag(el) === 'OL';
    // Slack: nesting is not nested, each deeper run of items is a list of its own that says how deep.
    const indent = parseInt(el.getAttribute('data-indent'), 10); if (indent > 0 && level === 1) level += indent;
    let n = parseInt(el.getAttribute('start'), 10); if (!(n >= 0)) n = 1;
    for (const c of el.childNodes) {
      if (c.nodeType !== 1) continue;
      if (tag(c) === 'LI') item(c, level, ordered, n++);
      else if (isList(c)) list(c, level + 1);   // Google Docs nests a list beside the item, not in it
      else block(c);
    }
  };
  const wordCounts = [];
  const wordItem = (p, level) => {
    flush();
    // The bullet or number Word drew is the marker, not the text: it is between two
    // "supportLists" comments, or in a span styled mso-list:Ignore.
    let marker = '', skipping = false;
    const walk = (n, ignored) => {
      if (n.nodeType === 8) { if (/supportLists/i.test(n.nodeValue)) skipping = true; else if (/endif/i.test(n.nodeValue)) skipping = false; return; }
      if (n.nodeType === 3) { if (skipping || ignored) marker += n.nodeValue; else buf += n.nodeValue.replace(/\s+/g, ' '); return; }
      if (n.nodeType !== 1 || skipped(n)) return;
      if (tag(n) === 'BR' && !skipping && !ignored) { buf += '\n'; return; }
      ignored = ignored || /mso-list:\s*Ignore/i.test(style(n));
      if (tag(n) === 'A' && !ignored && !skipping) linked(n, () => { for (const c of n.childNodes) walk(c, ignored); });
      else for (const c of n.childNodes) walk(c, ignored);
    };
    walk(p, false);
    const m = /^\s*\(?(?:(\d+)|[a-z]{1,4})[.)]/i.exec(marker.replace(/\u00a0/g, ' '));
    wordCounts.length = level;
    wordCounts[level - 1] = (wordCounts[level - 1] || 0) + 1;
    const ls = lines();
    if (ls.length) ls[0] = literal(ls[0]);
    out.push({ level, ordered: !!m, n: m && m[1] ? +m[1] : wordCounts[level - 1], task: null, lines: ls });
  };
  function block(n) {
    if (n.nodeType === 3) { buf += n.nodeValue.replace(/\s+/g, ' '); return; }
    if (n.nodeType !== 1 || skipped(n)) return;
    const t = tag(n);
    if (isList(n)) { list(n, 1); return; }
    if (t === 'LI') { item(n, 1, false, 1); return; }   // an item copied without its list
    const level = wordLevel(n);
    if (level) { wordItem(n, level); return; }
    if (t === 'BR') { buf += '\n'; return; }
    if (t === 'PRE') { flush(); const p = pre(n); if (p) out.push({ lines: p }); return; }
    if (BLOCK.has(t) || hasBlock(n)) {
      if ((t === 'TD' || t === 'TH') && buf && !buf.endsWith('\n')) buf += '\t';   // (inline() does this for a cell with only text in it)
      if (BLOCK.has(t)) { flush(); wordCounts.length = 0; }
      for (const c of n.childNodes) block(c);
      if (BLOCK.has(t)) flush(TIGHT.has(t));
    } else inline(n);
  }
  block(root);
  flush();
  return out;
}

// Markdown for the entries. A nested item is indented to where its parent's text starts,
// which is what makes it a child: two columns under "- ", three under "1. ".
// `chain` holds the levels the copy gave to the open items, outermost first. The depth written
// is the place in that chain, so a copy that starts part-way down a list (levels 2, 2, 1)
// comes out with its two first items side by side and not one under the other.
function write(entries) {
  const out = [];
  const chain = [], indents = [], widths = [];
  const cut = (n) => { chain.length = indents.length = widths.length = n; };
  const blank = () => { if (out.length && out[out.length - 1] !== '') out.push(''); };
  let last = null;
  for (const e of entries) {
    if (e.gap) { blank(); continue; }
    if (e.cont != null) {
      while (chain.length && chain[chain.length - 1] > e.cont) cut(chain.length - 1);
      blank();
      const pad = chain.length ? ' '.repeat(indents[chain.length - 1] + widths[chain.length - 1]) : '';
      out.push(...e.lines.map((l) => pad + l));
      last = chain.length ? e : { lines: e.lines };
      continue;
    }
    if (e.level == null) {
      if (!(last && last.lines && last.level == null && last.cont == null && last.tight && e.tight)) blank();
      out.push(...e.lines);
      cut(0);
    } else {
      if (last && last.level == null) blank();   // after a paragraph, or text that followed a nested list
      while (chain.length && chain[chain.length - 1] > e.level) cut(chain.length - 1);
      if (chain[chain.length - 1] !== e.level) chain.push(e.level);
      const d = chain.length - 1;
      const marker = (e.ordered ? `${e.n}. ` : '- ') + (e.task == null ? '' : e.task ? '[x] ' : '[ ] ');
      indents[d] = d === 0 ? 0 : indents[d - 1] + widths[d - 1];
      widths[d] = e.ordered ? `${e.n}. `.length : 2;
      const pad = ' '.repeat(indents[d]);
      out.push(pad + marker + (e.lines[0] || ''));
      for (const l of e.lines.slice(1)) out.push(pad + ' '.repeat(widths[d]) + l);
    }
    last = e;
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

const MARKER = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/gm, NESTED_MARKER = /^[ \t]+(?:[-*+]|\d+[.)])[ \t]/m;

// The lines to paste for this HTML, or null to paste the plain text as it is: when the HTML
// has no list and no link, or when the plain text is Markdown already (as copied from a Markdown editor),
// which says more than the HTML does. "Markdown already" is markers on about as many lines
// as there are items, not one line somewhere that happens to start with a dash.
export function listsFromHtml(doc, plain = '') {
  const body = doc && doc.body;
  if (!body) return null;
  const word = [...body.querySelectorAll('[style*="mso-list"]')].filter(wordLevel);
  const count = body.querySelectorAll('li').length + word.length;
  if (!count) {
    // No list: the HTML is only worth reading for its links, and not if the plain text has them written out already.
    if (!body.querySelector('a[href]') || /\]\([^)\s]+\)/.test(plain)) return null;
    const entries = read(body);
    return entries.links ? write(entries) : null;
  }
  const nested = !!body.querySelector('ul ul, ul ol, ol ul, ol ol, ul[data-indent], ol[data-indent], li[class*="ql-indent-"]') || word.some((p) => wordLevel(p) > 1);
  const marked = (plain.match(MARKER) || []).length;
  if (marked * 2 >= count && (!nested || NESTED_MARKER.test(plain))) return null;
  const entries = read(body);
  if (!entries.some((e) => e.level != null) && !entries.links) return null;
  return write(entries);
}
