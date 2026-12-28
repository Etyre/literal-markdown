// Lists on the clipboard. Other programs put a copied list on the clipboard twice: as plain
// text, where the bullets and the nesting are usually gone, and as HTML, where they are not.
// This reads the HTML and writes the lists as Markdown, links as [text](address) and headings with their #s. Nothing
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
// One empty line between two lines of text is kept (it was <br><br>); empty lines at either end are not.
const tidy = (s) => {
  const out = [];
  for (const l of s.split('\n').map((x) => x.replace(/[ \r\f\u00a0]+/g, ' ').replace(/ *\t */g, '\t').replace(/^ +| +$/g, ''))) {
    if (l.trim()) out.push(l); else if (out.length && out[out.length - 1] !== '') out.push('');
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
};
// Text that would be read as a marker at the start of an item is escaped: an item "- dash"
// is the words, not a list inside the item.
const literal = (l) => l.replace(/^([-+*>]|#{1,6})(?=\s|$)/, '\\$1').replace(/^>/, '\\>').replace(/^(\d+)([.)])(?=\s|$)/, '$1\\$2').replace(/^\[(?=[ xX]\]\s)/, '\\[');

function linkMd(text, href) {
  const bare = (u) => u.replace(/^(?:https?:\/\/|mailto:)/i, '').replace(/\/$/, '');
  const url = href.replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/</g, '%3C').replace(/>/g, '%3E');
  return bare(text) === bare(href) ? (/^(?:https?:|mailto:|www\.)/i.test(text) || /^mailto:/i.test(href) ? text : href) : `[${text.replace(/([\[\]\\`])/g, '\\$1')}](${url})`;
}

// Footnotes copied from Google Docs. Its HTML has no trace of them. They are in the copy's
// other form, Docs' own (`DOCS_CLIP`): the text as one string with a marker character where
// each footnote is referred to, a list saying which footnote each marker is, and the notes'
// own text. The HTML and that string are the same text, so a reference is found in the HTML by
// counting letters: the two are walked side by side, letter for letter (white space differs between
// them, letters do not), and a reference goes in when the count before it is reached.
export const DOCS_CLIP = 'application/x-vnd.google-docs-document-slice-clip+wrapped';
const FN = '\u0002';   // around the number of a pasted footnote until the editor gives it a label
function docsFootnotes(wrapped) {
  try {
    const r = JSON.parse(JSON.parse(wrapped).data).resolved;
    const slices = (o, type) => ((o.dsl_styleslices || []).find((x) => x.stsl_type === type) || {}).stsl_styles || [];
    const related = r.dsl_relateddocslices || {}, text = r.dsl_spacers || '';
    const at = [];
    slices(r, 'footnote').forEach((x, i) => { if (x && x.fs_id && related[x.fs_id]) at.push([i, x.fs_id]); });
    const marks = new Set(at.map(([i]) => i));
    // `letters` is the text without its white space and markers; each reference knows how many
    // letters come before it, and whether it is the first thing in its paragraph.
    let letters = '', fresh = true, k = 0;
    const refs = [];
    for (let i = 0; i < text.length; i++) {
      if (marks.has(i)) { const id = at[k++][1]; refs.push({ at: letters.length, first: fresh, lines: noteLines(related[id], slices(related[id], 'link')) }); continue; }
      if (text[i] === '\n') fresh = true;
      else if (!/[\s\u0000-\u001f]/.test(text[i])) { letters += text[i]; fresh = false; }
    }
    refs.letters = letters;
    return refs.length ? refs : null;
  } catch { return null; }
}
// A note's text, with its links written out. A link starts where the list of links has an address and ends at its next entry.
function noteLines(slice, links) {
  const text = slice.dsl_spacers || '';
  let out = '', run = '', url = null;
  const close = () => { const t = run.trim(); out += url && t && !run.includes('\n') ? run.replace(t, () => linkMd(t, url)) : run; run = ''; };
  for (let i = 0; i < text.length; i++) {
    const l = links[i];
    if (l && 'lnks_link' in l) { close(); url = l.lnks_link && /^(?:https?:\/\/|mailto:)\S/i.test(l.lnks_link.ulnk_url || '') ? l.lnks_link.ulnk_url : null; }
    run += text[i];
  }
  close();
  return out.replace(/[\u0000-\u0009\u000c-\u001f]/g, '').split(/[\n\u000b]/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

// Entries, in document order: { lines, tight } for a paragraph, { gap } for an empty line,
// an item { level, ordered, n, task, lines } with level 1 the outermost, or { cont: level, lines }
// for text of an item that comes after a list nested in it.
function read(root, notes) {
  const out = [];
  out.links = 0; out.notes = []; out.headings = 0;
  // Text goes into buf through here, which puts a footnote's reference after the letters it follows.
  let next = 0, seen = 0;   // the next reference to place, and how many of Docs' letters have gone by
  const keepsLines = (n) => { for (let p = n.parentNode, i = 0; p && p.nodeType === 1 && i < 4; p = p.parentNode, i++) { const m = /white-space\s*:\s*([a-z-]+)/i.exec(style(p)); if (m) return /^(pre|pre-wrap|pre-line|break-spaces)$/i.test(m[1]); } return false; };
  const place = (k) => { buf += `[^${FN}${k}${FN}]`; out.notes.push(k); };
  const text = (node) => {
    // Where white space is kept (chat messages, posts), a new line in the text is a new line.
    const s = keepsLines(node) ? node.nodeValue.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n') : node.nodeValue.replace(/\s+/g, ' ');
    if (!notes || next >= notes.length) { buf += s; return; }
    const D = notes.letters;
    for (const ch of s) {
      if (ch === ' ' || ch === '\u00a0' || ch === '\n') { buf += ch; continue; }
      // Docs' text can have a character the HTML has not (a picture is one): step over a few to find this letter again.
      if (D.startsWith(ch, seen) === false) { for (let j = 1; j <= 6; j++) if (D.startsWith(ch, seen + j)) { seen += j; break; } }
      // References passed on the way, and ones that open a paragraph, go before this letter.
      while (next < notes.length && (notes[next].at < seen || (notes[next].at === seen && notes[next].first))) place(next++);
      buf += ch;
      if (D.startsWith(ch, seen)) seen += ch.length;
      while (next < notes.length && notes[next].at === seen && !notes[next].first) place(next++);
    }
  };
  let joinAt = -1, joinClose = '';   // where a link just ended in buf, and its `](address)`: see linked()
  let buf = '', gen = 0;   // gen counts the times buf was emptied, for linked()
  // `heading` is 1 to 6 for the text of an <h1> to <h6>, which is written on one line after its #s.
  const flush = (tight = false, heading = 0) => {
    let lines = tidy(buf);
    const empty = !lines.length && buf.includes('\n');
    buf = ''; gen++; joinAt = -1;
    if (heading && lines.length) { lines = [`${'#'.repeat(heading)} ${lines.filter(Boolean).join(' ')}`]; out.headings++; }
    if (lines.length) out.push({ lines, tight, heading: !!heading }); else if (empty && tight) out.push({ gap: true });
  };
  const brk = () => { if (buf && !buf.endsWith('\n')) buf += '\n'; };
  // A <pre> keeps its lines and spaces, as a fenced block.
  const pre = (n) => {
    let raw = '';
    const take = (c) => { if (c.nodeType === 3) raw += c.nodeValue; else if (c.nodeType === 1 && tag(c) === 'BR') raw += '\n'; else if (c.nodeType === 1 && !skipped(c)) for (const k of c.childNodes) take(k); };
    take(n);
    const code = raw.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
    if (!code) return null;
    let fence = '```'; while (code.includes(fence)) fence += '`';
    return [fence, ...code.split('\n'), fence];
  };
  const PRE = '\u0001';   // stands in a buffer for the lines of a <pre>, which tidy must not touch
  const pres = [];
  const lines = (item) => { const ls = []; for (const l of tidy(buf)) { if (l.startsWith(PRE)) ls.push(...pres[+l.slice(1)]); else ls.push(item ? literal(l) : l); } buf = ''; gen++; joinAt = -1; return ls; };
  // A link: `walk` adds its text to buf, which is then wrapped as [text](address). Only an
  // address that leads somewhere from a document (not "#top", not a script), and only text on
  // one line. A link whose text is its own address stays the bare address.
  const linked = (a, walk) => {
    const href = (a.getAttribute('href') || '').trim();
    const start = buf.length, was = gen;
    walk();
    if (!/^(?:https?:\/\/|mailto:)\S/i.test(href) || gen !== was) return;
    let added = buf.slice(start), after = '';
    // A footnote's reference at the end of the link's text goes after the link, not in it.
    const refs = new RegExp(`(?:\\[\\^${FN}\\d+${FN}\\])+(\\s*)$`).exec(added);
    if (refs) { after = refs[0].trimEnd(); added = added.slice(0, refs.index) + refs[1]; }
    const text = added.trim();
    if (!text || /[\n\t\u0001]/.test(added)) return;
    let md = linkMd(text, href).replace(new RegExp(`\\\\\\[\\^${FN}(\\d+)${FN}\\\\\\]`, 'g'), `[^${FN}$1${FN}]`);
    let from = start;
    const close = md.startsWith('[') ? md.slice(md.lastIndexOf('](')) : '';
    // The same link in two runs (part of it bold, say) is one link.
    const lead = added.slice(0, added.length - added.trimStart().length), trail = added.slice(added.trimEnd().length);
    if (close && joinAt === start && joinClose === close) { from = start - close.length; md = lead + md.slice(1); }
    // "Wow!" straight before a link would make it a picture.
    else if (close && buf[start - 1] === '!' && added === added.trimStart()) { from = start - 1; md = `\\!${md}`; }
    buf = buf.slice(0, from) + (from === start ? lead : '') + md + after + trail;
    joinAt = close && !trail && !after ? buf.length : -1; joinClose = close;
    out.links++;
  };

  const inline = (n, stop) => {
    if (n.nodeType === 3) { text(n); return; }
    if (n.nodeType !== 1 || skipped(n)) return;
    const t = tag(n);
    if (t === 'BR') { buf += '\n'; return; }
    if (stop && stop(n)) return;
    if (t === 'PRE') { const p = pre(n); if (p) { brk(); buf += `${PRE}${pres.push(p) - 1}\n`; } return; }
    if ((t === 'TD' || t === 'TH') && n.previousElementSibling) buf += '\t';   // a table inside an item: its cells on one line
    const blk = BLOCK.has(t);
    if (blk) brk();
    if (t === 'A') linked(n, () => { for (const c of n.childNodes) inline(c, stop); });
    else for (const c of n.childNodes) inline(c, stop);
    if (blk) brk();
  };
  // A table of rows and columns is written as a Markdown table, its first row the heading.
  // Not every <table> is one: pages and mail are laid out with them. One with a list or
  // another table in it, a single row or column, or rows of different lengths is read as
  // ordinary blocks instead (null).
  const table = (el) => {
    if (el.querySelector('table, ul, ol, li, pre')) return null;
    const rows = [...el.querySelectorAll('tr')].map((tr) => [...tr.children].filter((c) => tag(c) === 'TD' || tag(c) === 'TH'));
    if (rows.length < 2 || rows[0].length < 2 || rows.some((r) => r.length !== rows[0].length)) return null;
    const cells = rows.map((r) => r.map((c) => { for (const k of c.childNodes) inline(k); return lines().join(' ').replace(/\|/g, '\\|'); }));
    if (cells.some((r) => r.some((c) => c.length > 300))) return null;
    const row = (r) => `| ${r.join(' | ')} |`;
    return [row(cells[0]), row(cells[0].map(() => '---')), ...cells.slice(1).map(row)];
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
      const ls = lines(true);
      if (!ls.length) return;
      if (emitted) out.push({ cont: level, lines: ls });
      else { out.push({ level, ordered, n, task, lines: ls }); emitted = true; }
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
      if (n.nodeType === 3) { if (skipping || ignored) marker += n.nodeValue; else text(n); return; }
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
    const ls = lines(true);
    out.push({ level, ordered: !!m, n: m && m[1] ? +m[1] : wordCounts[level - 1], task: null, lines: ls });
  };
  function block(n) {
    if (n.nodeType === 3) { text(n); return; }
    if (n.nodeType !== 1 || skipped(n)) return;
    const t = tag(n);
    if (isList(n)) { list(n, 1); return; }
    if (t === 'LI') { item(n, 1, false, 1); return; }   // an item copied without its list
    const level = wordLevel(n);
    if (level) { wordItem(n, level); return; }
    if (t === 'BR') { buf += '\n'; return; }
    if (t === 'PRE') { flush(); const p = pre(n); if (p) out.push({ lines: p }); return; }
    if (t === 'TABLE') { const rows = table(n); if (rows) { flush(); out.push({ lines: rows }); return; } }
    if (BLOCK.has(t) || hasBlock(n)) {
      if (BLOCK.has(t)) { flush(TIGHT.has(t)); wordCounts.length = 0; }
      for (const c of n.childNodes) block(c);
      if (BLOCK.has(t)) flush(TIGHT.has(t), /^H[1-6]$/.test(t) ? +t[1] : 0);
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
      out.push(...e.lines.map((l) => (l ? pad + l : '')));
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
      for (const l of e.lines.slice(1)) out.push(l ? pad + ' '.repeat(widths[d]) + l : '');
    }
    last = e;
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  const real = entries.filter((e) => !e.gap);
  out.headFirst = !!real.length && !!real[0].heading; out.headLast = !!real.length && !!real[real.length - 1].heading;
  out.listFirst = !!real.length && real[0].level != null;
  out.listLast = !!real.length && (real[real.length - 1].level != null || (real[real.length - 1].cont != null && chain.length > 0));
  return out;
}

// Plain text that is Markdown already: a written-out link, bold, code, a heading, a reference.
const MARKDOWN = /\]\([^)\s]+\)|\*\*[^*\n]+\*\*|`[^`\n]+`|^#{1,6} \S|<https?:[^>\s]+>|\]\[[^\]\n]*\]|^\[[^\]\n]+\]: /m;
const MARKER = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/gm, NESTED_MARKER = /^[ \t]+(?:[-*+]|\d+[.)])[ \t]/m;

// The lines to paste for this HTML, or null to paste the plain text as it is: when the HTML
// has no list and no link, or when the plain text is Markdown already (as copied from a Markdown editor),
// which says more than the HTML does. "Markdown already" is markers on about as many lines
// as there are items, not one line somewhere that happens to start with a dash.
export function listsFromHtml(doc, plain = '', docsClip = '') {
  const body = doc && doc.body;
  if (!body) return null;
  const notes = docsClip ? docsFootnotes(docsClip) : null;
  const done = (entries) => {
    const lines = write(entries);
    // The notes that were found a place, in the order of their references: `n` is the number between the FN marks.
    lines.notes = entries.notes.map((k) => ({ n: k, lines: notes[k].lines }));
    // A phrase copied with a space at either end keeps it: it is going into a sentence.
    // (White space straight inside <body> is how the HTML was laid out, not something copied.)
    if (lines.length === 1 && !lines.listFirst) {
      const texts = [];
      for (let w = body.ownerDocument.createTreeWalker(body, 4), t = w.nextNode(); t; t = w.nextNode()) if (t.parentNode !== body && t.nodeValue) texts.push(t.nodeValue);
      if (texts.length && /^\s/.test(texts[0])) lines[0] = ` ${lines[0]}`;
      if (texts.length && /\s$/.test(texts[texts.length - 1])) lines[0] += ' ';
    }
    return lines;
  };
  const word = [...body.querySelectorAll('[style*="mso-list"]')].filter(wordLevel);
  const count = body.querySelectorAll('li').length + word.length;
  if (!count) {
    // No list: the HTML is only worth reading for its links, headings and footnotes, and for links not if the plain text has them written out already.
    if (!notes && (!body.querySelector('a[href], h1, h2, h3, h4, h5, h6') || MARKDOWN.test(plain))) return null;
    const entries = read(body, notes);
    return entries.links || entries.notes.length || entries.headings ? done(entries) : null;
  }
  const nested = !!body.querySelector('ul ul, ul ol, ol ul, ol ol, ul[data-indent], ol[data-indent], li[class*="ql-indent-"]') || word.some((p) => wordLevel(p) > 1);
  const marked = (plain.match(MARKER) || []).length;
  if (!notes && marked * 2 >= count && (!nested || NESTED_MARKER.test(plain))) return null;
  const entries = read(body, notes);
  if (!entries.some((e) => e.level != null) && !entries.links && !entries.notes.length && !entries.headings) return null;
  return done(entries);
}
export const FOOTNOTE_MARK = FN;
