// Lists on the clipboard. Other programs put a copied list on the clipboard twice: as plain
// text, where the bullets and the nesting are usually gone, and as HTML, where they are not.
// This reads the HTML and writes the lists as Markdown. Only lists: every other block comes
// out as its plain text, and bold, links and the like inside an item are not carried over.
// It takes a parsed document (DOMParser's) and has no editor in it.

const BLOCK = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'TABLE', 'THEAD', 'TBODY', 'TR', 'PRE', 'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION', 'HR', 'ADDRESS', 'FORM']);
const SKIP = new Set(['STYLE', 'SCRIPT', 'HEAD', 'TITLE', 'META', 'LINK', 'TEMPLATE', 'NOSCRIPT']);
const isList = (n) => n.nodeType === 1 && (n.tagName === 'UL' || n.tagName === 'OL');
// Word does not use <ul>: each item is a paragraph whose style names its list and level.
const wordLevel = (n) => { const m = n.nodeType === 1 && /mso-list:[^;"']*level(\d+)/i.exec(n.getAttribute('style') || ''); return m ? +m[1] : 0; };

// The lines of an item or paragraph: runs of white space become one space, <br> a new line.
const tidy = (s) => s.split('\n').map((l) => l.replace(/[ \t\r\f\u00a0]+/g, ' ').trim()).filter(Boolean);

// Entries, in document order: { text } for a paragraph, or an item
// { level, ordered, n, task, text } with level 1 the outermost.
function read(root) {
  const out = [];
  let buf = '';
  const flush = () => { const lines = tidy(buf); buf = ''; if (lines.length) out.push({ lines }); };
  const inline = (n, stop) => {
    if (n.nodeType === 3) { buf += n.nodeValue.replace(/\s+/g, ' '); return; }
    if (n.nodeType !== 1 || SKIP.has(n.tagName)) return;
    if (n.tagName === 'BR') { buf += '\n'; return; }
    if (stop && stop(n)) return;
    for (const c of n.childNodes) inline(c, stop);
  };
  const hasBlock = (n) => { for (const c of n.childNodes) if (c.nodeType === 1 && (BLOCK.has(c.tagName) || isList(c) || c.tagName === 'LI' || hasBlock(c))) return true; return false; };

  const item = (li, level, ordered, n) => {
    flush();
    let task = null;
    if (li.getAttribute('role') === 'checkbox') task = li.getAttribute('aria-checked') === 'true';
    const lists = [];
    // The item's own text is everything in it but the lists nested in it, which follow it.
    inline(li, (c) => {
      if (isList(c)) { lists.push(c); return true; }
      if (c.tagName === 'INPUT') { if ((c.getAttribute('type') || '').toLowerCase() === 'checkbox') task = c.hasAttribute('checked'); return true; }
      if (BLOCK.has(c.tagName) && buf && !buf.endsWith('\n')) buf += '\n';
      return false;
    });
    const lines = tidy(buf); buf = '';
    // (An item that is only a nested list, as some editors write a deeper level, has no line of its own.)
    if (lines.length || !lists.length) out.push({ level, ordered, n, task, lines });
    for (const l of lists) list(l, level + 1);
  };
  const list = (el, level) => {
    flush();
    const ordered = el.tagName === 'OL';
    let n = parseInt(el.getAttribute('start'), 10); if (!(n >= 0)) n = 1;
    for (const c of el.childNodes) {
      if (c.nodeType !== 1) continue;
      if (c.tagName === 'LI') item(c, level, ordered, n++);
      else if (isList(c)) list(c, level + 1);   // Google Docs nests a list beside the item, not in it
      else block(c);
    }
  };
  const wordCounts = [];
  const wordItem = (p, level) => {
    flush();
    // The bullet or number Word drew is between two "supportLists" comments: it is the marker, not the text.
    let marker = '', skipping = false;
    const walk = (n) => {
      if (n.nodeType === 8) { if (/supportLists/i.test(n.nodeValue)) skipping = true; else if (/endif/i.test(n.nodeValue)) skipping = false; return; }
      if (n.nodeType === 3) { if (skipping) marker += n.nodeValue; else buf += n.nodeValue.replace(/\s+/g, ' '); return; }
      if (n.nodeType !== 1 || SKIP.has(n.tagName)) return;
      if (n.tagName === 'BR' && !skipping) { buf += '\n'; return; }
      for (const c of n.childNodes) walk(c);
    };
    walk(p);
    const m = /^\s*(?:(\d+)|[a-z]{1,4})[.)]/i.exec(marker.replace(/\u00a0/g, ' '));
    wordCounts.length = level;
    wordCounts[level - 1] = (wordCounts[level - 1] || 0) + 1;
    const lines = tidy(buf); buf = '';
    out.push({ level, ordered: !!m, n: m && m[1] ? +m[1] : wordCounts[level - 1], task: null, lines });
  };
  function block(n) {
    if (n.nodeType === 3) { buf += n.nodeValue.replace(/\s+/g, ' '); return; }
    if (n.nodeType !== 1 || SKIP.has(n.tagName)) return;
    if (isList(n)) { list(n, 1); return; }
    if (n.tagName === 'LI') { item(n, 1, false, 1); return; }   // an item copied without its list
    const level = wordLevel(n);
    if (level) { wordItem(n, level); return; }
    if (n.tagName === 'BR') { buf += '\n'; return; }
    if (BLOCK.has(n.tagName) || hasBlock(n)) {
      if (BLOCK.has(n.tagName)) { flush(); wordCounts.length = 0; }
      for (const c of n.childNodes) block(c);
      if (BLOCK.has(n.tagName)) flush();
    } else inline(n);
  }
  block(root);
  flush();
  return out;
}

// Markdown for the entries. A nested item is indented to where its parent's text starts,
// which is what makes it a child: two columns under "- ", three under "1. ".
function write(entries) {
  const out = [];
  const indents = [0], widths = [];
  let last = null;
  for (const e of entries) {
    if (e.level == null) {
      if (out.length) out.push('');
      out.push(...e.lines);
    } else {
      if (last && last.level == null) out.push('');
      const level = Math.min(e.level, widths.length + 1);   // a level that skips one is the next one down
      const marker = (e.ordered ? `${e.n}. ` : '- ') + (e.task == null ? '' : e.task ? '[x] ' : '[ ] ');
      const indent = level === 1 ? 0 : indents[level - 2] + widths[level - 2];
      indents[level - 1] = indent; widths[level - 1] = e.ordered ? `${e.n}. `.length : 2;
      indents.length = widths.length = level;
      const pad = ' '.repeat(indent);
      out.push(pad + marker + (e.lines[0] || ''));
      for (const l of e.lines.slice(1)) out.push(pad + ' '.repeat(widths[level - 1]) + l);
    }
    if (e.level == null) { indents.length = 1; widths.length = 0; }
    last = e;
  }
  return out;
}

const MARKER = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/m, NESTED_MARKER = /^[ \t]+(?:[-*+]|\d+[.)])[ \t]/m;

// The lines to paste for this HTML, or null to paste the plain text as it is: when the HTML
// has no list, or when the plain text is Markdown already (as copied from a Markdown editor),
// which says more than the HTML does.
export function listsFromHtml(doc, plain = '') {
  const body = doc && doc.body;
  if (!body) return null;
  const items = body.querySelectorAll('ul, ol, li');
  let word = false;
  if (!items.length) { for (const p of body.querySelectorAll('[style*="mso-list"]')) if (wordLevel(p)) { word = true; break; } if (!word) return null; }
  const nested = !!body.querySelector('ul ul, ul ol, ol ul, ol ol') || [...body.querySelectorAll('[style*="mso-list"]')].some((p) => wordLevel(p) > 1);
  if (MARKER.test(plain) && (!nested || NESTED_MARKER.test(plain))) return null;
  const entries = read(body);
  if (!entries.some((e) => e.level != null)) return null;
  return write(entries);
}
