'use strict';
// What the end-to-end run checks. Each block is a bug that existed once; see test/harness.js
// for the helpers. Add a block here whenever a bug is fixed.
module.exports = async (t) => {
  const { ev, wait, doc, setDoc, typeLine, select, menu, open, text, disk, check, fs, files, win } = t;
  const renderedAlive = () => ev(`!!document.querySelector('.cm-content .lm-h1')`);
  const dirty = () => text('#status-dirty');
  const BLOCK = /<<<<<<<[^\n]*\n[\s\S]*?>>>>>>>[^\n]*\n/;

  check('a window saved off-screen comes back on a real display', win.getBounds().x < 20000, true);

  // ---- Rendered mode must survive markup with empty or multi-line parts
  await setDoc('# H\n\nsee [](http://x) end\n'); await wait(200);
  check('rendered mode survives a link with empty text', await renderedAlive(), true);
  await setDoc('# H\n\n![](pic.png)\n', 9); await wait(200);
  check('rendered mode survives an image with no alt text under the cursor', await renderedAlive(), true);
  await setDoc('# H\n\n![a\nb](pic.png)\n'); await wait(200);
  check('rendered mode survives an image whose alt text spans two lines', await renderedAlive(), true);

  // ---- Editing commands
  await setDoc('say **hello world** now', 8); await menu('bold');
  check('bold with the cursor inside a bold phrase removes the bold', await doc(), 'say hello world now');
  await setDoc('say _hello world_ now', 8); await menu('bold');
  check('bold on a word inside italics keeps the markers nested', await doc(), 'say _**hello** world_ now');
  await setDoc('plain word here', 7); await menu('italic');
  check('italic wraps the word under the cursor', await doc(), 'plain _word_ here');
  await setDoc('a\n\nb', 0, 4);
  await ev(`literalView.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, bubbles: true, cancelable: true }))`); await wait(100);
  check('Tab leaves the blank lines of a selection empty', await doc(), '  a\n\n  b');
  await setDoc('one\n\ntwo\nthree', 0, 9); await menu('bullet');
  check('bullets skip blank lines and the line the selection merely ends at', await doc(), '- one\n\n- two\nthree');
  const enter = async () => { await ev(`literalView.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }))`); await wait(100); };
  await setDoc('- one', 5); await enter();
  check('Enter continues a bullet', await doc(), '- one\n- ');
  await setDoc('```\n- code\n```\n', 10); await wait(200); await enter();
  check('Enter inside a code block does not add a bullet', await doc(), '```\n- code\n\n```\n');
  await setDoc('text\n\n- - -', 11); await wait(200); await enter();
  check('Enter after a rule written with dashes does not add a bullet', await doc(), 'text\n\n- - -\n');
  // ---- Format menu commands
  const sel = () => ev(`(() => { const m = literalView.state.selection.main; return [m.from, m.to]; })()`);
  await setDoc('see docs here', 4, 8); await menu('link');
  check('Link wraps the selection and puts the cursor in the address', [await doc(), await sel()], ['see [docs]() here', [11, 11]]);
  await setDoc('see here', 4); await menu('link');
  check('Link with nothing selected leaves the cursor in the text', [await doc(), await sel()], ['see []()here', [5, 5]]);
  await setDoc('go https://example.com/a now', 3, 24); await menu('link');
  check('Link on a selected address puts it in the parentheses', [await doc(), await sel()], ['go [](https://example.com/a) now', [4, 4]]);
  await setDoc('a [docs](http://x.y) b', 5); await wait(200); await menu('link');
  check('Link inside an existing link selects its address', [await doc(), await sel()], ['a [docs](http://x.y) b', [9, 19]]);
  await setDoc('a [docs]() b', 5); await wait(200); await menu('link');
  check('Link inside a link with no address goes to the parentheses', await sel(), [9, 9]);
  await setDoc('old word', 4, 8); await menu('strike');
  check('Strikethrough wraps', await doc(), 'old ~~word~~');
  await wait(200); await menu('strike');
  check('Strikethrough again unwraps', await doc(), 'old word');
  await setDoc('run make now', 4, 8); await menu('code');
  check('Inline Code wraps', await doc(), 'run `make` now');
  await setDoc('run `make` now', 6); await wait(200); await menu('code');
  check('Inline Code with the cursor inside unwraps', await doc(), 'run make now');
  await setDoc('one\n\ntwo', 0, 8); await menu('number');
  check('Numbered List numbers the lines in order', await doc(), '1. one\n\n2. two');
  await menu('task');
  check('Checklist converts a numbered list', await doc(), '- [ ] one\n\n- [ ] two');
  await menu('bullet');
  check('Bullet List converts a checklist', await doc(), '- one\n\n- two');
  await menu('bullet');
  check('Bullet List again removes the bullets', await doc(), 'one\n\ntwo');
  await setDoc('  - nested', 6); await menu('number');
  check('a list change keeps the indentation', await doc(), '  1. nested');
  await setDoc('Title\nmore', 2); await menu('heading-2');
  check('Heading 2', await doc(), '## Title\nmore');
  await menu('heading-3');
  check('a different heading level replaces the old one', await doc(), '### Title\nmore');
  await menu('heading-3');
  check('the same heading level again makes body text', await doc(), 'Title\nmore');
  await setDoc('# Title', 3); await menu('heading-0');
  check('Body Text removes the heading', await doc(), 'Title');

  // ---- Typing an opening character over a selection wraps it
  // Real key input, not document.execCommand: Chrome fires no `beforeinput` for execCommand, and
  // that event is where typing over a selection is handled.
  const typeChar = async (ch, pause = 120) => { await ev('literalView.focus()'); win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(pause); };
  const typeChar2 = (ch) => typeChar(ch, 60);
  await setDoc('say hello now', 4, 9); await typeChar('(');
  check('( over a selection wraps it and keeps it selected', [await doc(), await sel()], ['say (hello) now', [5, 10]]);
  await typeChar('['); await typeChar('"');
  check('[ and " nest around it', await doc(), 'say (["hello"]) now');
  await setDoc('say hello now', 4, 9); await typeChar('*'); await typeChar('*');
  check('* twice over a selection makes bold', await doc(), 'say **hello** now');
  await setDoc('say hello now', 4, 9); await typeChar('x');
  check('an ordinary character still replaces the selection', await doc(), 'say x now');
  await setDoc('say now', 4); await typeChar('(');
  check('( with nothing selected is just typed', await doc(), 'say (now');

  await setDoc('para\n- b\nmore', 0, 5); await wait(200); await typeChar('x');
  check('typing over a selection that ends at a bullet line keeps the bullet', await doc(), 'x- b\nmore');
  await setDoc('- a\n- b', 2, 6); await wait(200); await typeChar('x');
  check('typing over a selection that runs into the next bullet replaces exactly that text', await doc(), '- xb');
  await setDoc('# H\n\nline one\nline two', 5, 14); await typeChar('(');
  check('wrapping a whole-line selection leaves its line break outside', await doc(), '# H\n\n(line one)\nline two');
  await setDoc('# Title\ntext\nmore', 2, 12); await wait(200); await typeChar('*');
  check('wrapping from the start of a heading goes inside the #', await doc(), '# *Title\ntext*\nmore');
  await setDoc('# H\n\nline one\nline two', 5, 14); await menu('link');
  check('Link on a whole-line selection', await doc(), '# H\n\n[line one]()\nline two');
  await setDoc('# Title', 0, 7); await menu('bold');
  check('Bold on a whole heading goes inside the #', await doc(), '# **Title**');
  await setDoc('a`b', 0, 3); await menu('code');
  check('Inline Code around a backtick uses a longer fence', await doc(), '``a`b``');
  await setDoc('![alt](p.png)', 4); await wait(200); await menu('link');
  check('Link inside an image selects its address', [await doc(), await sel()], ['![alt](p.png)', [7, 12]]);
  await setDoc('see [foo][bar] x\n\n[bar]: http://x.y\n', 6); await wait(250); await menu('link');
  check('Link inside a reference link changes nothing', await doc(), 'see [foo][bar] x\n\n[bar]: http://x.y\n');
  await setDoc('a [see chapter two] b', 7, 14); await wait(250); await menu('link');
  check('Link works on text inside brackets that are not a link', await doc(), 'a [see [chapter]() two] b');
  await setDoc('a [d](http://x)', 15); await wait(200); await menu('link');
  check('Link right after a link starts a new one', await doc(), 'a [d](http://x)[]()');
  await setDoc('go www.example.com now', 3, 18); await menu('link');
  check('Link on a www address adds https', await doc(), 'go [](https://www.example.com) now');
  await setDoc('', 0); await menu('bullet'); await typeChar2('x');
  check('typing after Bullet List on an empty line goes after the bullet', await doc(), '- x');
  await setDoc('- [x] done\nplain', 0, 16); await menu('task');
  check('Checklist leaves a ticked item ticked', await doc(), '- [x] done\n- [ ] plain');
  await setDoc('a\n  b\n  c\nd', 0, 11); await menu('number');
  check('Numbered List counts each depth separately', await doc(), '1. a\n  1. b\n  2. c\n2. d');
  await setDoc('> quote', 3); await menu('heading-2');
  check('Heading inside a quote goes after the >', await doc(), '> ## quote');
  await menu('heading-2');
  check('and comes off again', await doc(), '> quote');
  await setDoc('> quote', 3); await menu('bullet');
  check('Bullet List inside a quote goes after the >', await doc(), '> - quote');
  await setDoc('```\ncode\n```', 5); await wait(200); await menu('heading-1');
  check('Heading leaves a line of code alone', await doc(), '```\ncode\n```');
  await setDoc('see docs here', 4, 8); await menu('link'); await typeChar2('u'); await menu('undo');
  check('one Undo after a command and typing removes only the typing', await doc(), 'see [docs]() here');

  // ---- Second review
  const typeAll = async (str) => { for (const ch of str) await typeChar2(ch); };
  await setDoc('say hello now', 4, 9); await typeAll('"bye"');
  check('retyping a quoted phrase over a selection does not double the closing quote', await doc(), 'say "bye" now');
  await setDoc('x = y', 4, 5); await typeAll('(a+b)'); await typeAll('!');
  check('nor the closing bracket, and typing carries on after it', await doc(), 'x = (a+b)!');
  await setDoc('it was good', 7, 11); await typeAll("'tis");
  check('an apostrophe over a selection is just typed', await doc(), "it was 'tis");
  await setDoc('- item', 0, 2); await wait(200); await typeChar('(');
  check('( over a selection that is only a marker replaces it', await doc(), '(item');
  await setDoc('abc\ndef', 3, 4); await menu('bold');
  check('Bold on a selection that is only a line break does nothing', await doc(), 'abc\ndef');
  await setDoc('>quote', 0, 6); await menu('bold');
  check('Bold on a quote written without a space stays inside the >', await doc(), '>**quote**');
  await ev(`document.getElementById('mode-raw').click()`);
  await setDoc('one\n- two', 0, 5); await typeChar('(');
  check('a wrap whose selection ends inside the next line\'s marker stops at the line end', await doc(), '(one)\n- two');
  await ev(`document.getElementById('mode-rendered').click()`);
  await setDoc('a`', 0, 2); await menu('code');
  check('Inline Code pads both sides when one end is a backtick', await doc(), '`` a` ``');
  await setDoc('see http://example.com now', 12); await wait(200); await menu('link');
  check('Link inside a bare address makes that address the link', [await doc(), await sel()], ['see [](http://example.com) now', [5, 5]]);
  await setDoc('1. a\n2. b\n3. c\nplain', 5, 20); await menu('number');
  check('Numbered List carries on from the item above the selection', await doc(), '1. a\n2. b\n3. c\n4. plain');
  await setDoc('1) a\n2) b\nplain', 12); await menu('number');
  check('a single new item continues the count', await doc(), '1) a\n2) b\n3. plain');
  await setDoc('1) a\nplain', 0, 10); await menu('number');
  check('an existing number keeps its bracket', await doc(), '1) a\n2. plain');

  // ---- Only real links are drawn as links
  const linkTexts = async (text) => { await setDoc(text, text.length); await wait(250); return ev(`[...document.querySelectorAll('.cm-content .lm-link')].map((n) => n.textContent).filter(Boolean)`); };
  const shown = () => ev(`document.querySelector('.cm-content').innerText.replace(/\\n+$/, '')`);
  check('brackets with no address are not a link', [await linkTexts('a [note] and [1] and [x][y]\n\nend'), (await shown()).split('\n')[0]], [[], 'a [note] and [1] and [x][y]']);
  check('a link with an address is a link, brackets hidden', [await linkTexts('see [docs](http://x.y) ok\n\nend'), (await shown()).split('\n')[0]], [['docs'], 'see docs ok']);
  check('a link whose address is still empty is not drawn as one', await linkTexts('see [docs]() ok\n\nend'), []);
  check('a reference link is a link only when its label is defined', await linkTexts('[one][a] and [two][b] and [a]\n\n[a]: http://x.y\n\nend'), ['one', 'a', 'http://x.y']);
  check('emphasis inside plain brackets is still styled', [await linkTexts('a [**bold** note]\n\nend'), await ev(`!!document.querySelector('.cm-content .lm-strong')`)], [[], true]);
  await setDoc('![pic]\n\nend', 11); await wait(250);
  check('an image with no address is left as text', await ev(`!!document.querySelector('.cm-content .lm-image')`), false);

  check('a line that only looks like a definition does not make links', [await linkTexts('[TODO]: fix this later\n\nand [TODO] here\n\nend'), (await shown()).split('\n')[0]], [[], '[TODO]: fix this later']);
  check('nor does one inside a code block', await linkTexts('```\n[a]: http://x.y\n```\n\nsee [a] ok\n\nend'), []);
  check('a definition inside a quote counts', (await linkTexts('> [a]: http://x.y\n\nsee [a] ok\n\nend')).includes('a'), true);
  check('a bare address inside brackets stays visible', [(await linkTexts('note [see http://example.com] end\n\nx'), (await shown()).split('\n')[0])], ['note [see http://example.com] end']);
  await linkTexts('a [http://a.com](http://b.com) b\n\nx');
  check('the address of a link is the one in the parentheses', await ev(`(() => { const el = document.querySelector('.cm-content .lm-link'); return el ? el.textContent : null; })()`), 'http://a.com');

  // ---- Third review
  const arrowUp = async () => { await ev(`literalView.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, bubbles: true, cancelable: true }))`); await wait(100); };
  const P = 'text\n\n\n\nmore text\n';
  // The abandoned pair leaves no trace in the history, so this Undo undoes whatever came before
  // it (here, the previous check's document); what matters is that the pair is not back.
  await setDoc(P, 6); await menu('bold'); await arrowUp();
  check('an abandoned pair is gone', await doc(), P);
  await menu('undo'); await arrowUp(); await arrowUp();
  check('and Undo does not bring it back', (await doc()).includes('****'), false);
  await setDoc(P, 6); await menu('bold'); await menu('undo'); await menu('redo'); await select(0); await wait(100);
  check('nor does Redo', await doc(), P);
  await setDoc(P, 6); await menu('bold'); await menu('italic'); await select(0); await wait(100);
  check('Bold then Italic with nothing typed is all taken out', await doc(), P);
  await setDoc('1. a\nplain\n   sub\n2. c\n3. d', 5, 15); await menu('number');
  check('renumbering carries on past a nested item', await doc(), '1. a\n2. plain\n   1. sub\n3. c\n4. d');
  await setDoc('> 1. a\n> 2. b\n\n  1. outside\n  2. outside', 4); await menu('number');
  check('renumbering stops at the end of a quote', await doc(), '> a\n> 1. b\n\n  1. outside\n  2. outside');
  await setDoc('- - -', 2); await wait(250); await menu('heading-2');
  check('Heading on a rule written with dashes does not split it', await doc(), '## - - -');

  // ---- Left over from the reviews
  await setDoc('```\n- x = 1\n```\n', 4, 11); await wait(250); await typeChar('(');
  check('a wrap inside a code block goes around exactly what was selected', await doc(), '```\n(- x = 1)\n```\n');
  await setDoc('- item', 4); await menu('heading-2');
  check('Heading on a bullet goes after the bullet', await doc(), '- ## item');
  await menu('heading-2');
  check('and comes off again', await doc(), '- item');
  await setDoc('1. Introduction', 4); await menu('heading-2');
  check('Heading on a numbered title keeps the number in the title', await doc(), '## 1. Introduction');
  await setDoc('1. a\n2. b\n3. c', 6); await menu('number');
  check('taking the number off a middle item closes the gap', await doc(), '1. a\nb\n2. c');
  await setDoc('1. a\nnew\n2. b\n3. c\n\ntext', 6); await menu('number');
  check('numbering a line in the middle renumbers the items after it', await doc(), '1. a\n2. new\n3. b\n4. c\n\ntext');
  await setDoc('text\n\n\n\nmore text\n', 6); await menu('strike');
  check('Strikethrough on an empty line puts down a pair', [await doc(), await sel()], ['text\n\n~~~~\n\nmore text\n', [8, 8]]);
  await select(0); await wait(100);
  check('which is taken out again if the cursor leaves it empty', await doc(), 'text\n\n\n\nmore text\n');
  await setDoc('text\n\n', 6); await menu('bold'); await typeAll('hi'); await select(0); await wait(100);
  check('and stays once something is typed in it', await doc(), 'text\n\n**hi**');

  // ---- A heading shows its #s while the cursor is on its line
  const firstLine = () => ev(`document.querySelector('.cm-content .cm-line').innerText.replace(/\\n$/, '')`);
  await setDoc('## Title\n\ntext', 13); await wait(250);
  check('a heading hides its #s when the cursor is elsewhere', await firstLine(), 'Title');
  await select(5); await wait(250);
  check('and shows them when the cursor is on its line', await firstLine(), '## Title');
  await select(13); await wait(250);
  check('and hides them again when it leaves', await firstLine(), 'Title');

  // ---- Block quotes
  const quoteLines = async (text, cursor) => { await setDoc(text, cursor === undefined ? text.length : cursor); await wait(250); return ev(`[...document.querySelectorAll('.cm-content .cm-line')].map((l) => [l.classList.contains('lm-quote') ? Number(l.style.getPropertyValue('--qd')) : 0, l.innerText.replace(/\\n$/, '')])`); };
  check('a quote of two paragraphs joined by a bare > is one quote, and the > is not shown',
    await quoteLines('> First paragraph.\n>\n> Second paragraph.\n\nafter'),
    [[1, 'First paragraph.'], [1, ''], [1, 'Second paragraph.'], [0, ''], [0, 'after']]);
  check('the bare > shows while the cursor is on its line', (await quoteLines('> First paragraph.\n>\n> Second paragraph.\n\nafter', 20))[1], [1, '>']);
  check('a nested quote is drawn two levels deep, written >> or > >',
    await quoteLines('> outer\n>> nested\n> > spaced\n\nafter'),
    [[1, 'outer'], [2, 'nested'], [2, 'spaced'], [0, ''], [0, 'after']]);
  check('formatting works inside a quote', [
    await quoteLines('> *quoted in italics* and [a link](http://x.y)\n> - item\n\nafter'),
    await ev(`!!document.querySelector('.cm-content .lm-quote .lm-em') && !!document.querySelector('.cm-content .lm-quote .lm-link') && !!document.querySelector('.cm-content .lm-quote .lm-bullet')`),
  ], [[[1, 'quoted in italics and a link'], [1, '\u2022item'], [0, ''], [0, 'after']], true]);
  check('a quote ends at a blank line', (await quoteLines('> quote\n\nnormal\n\nend'))[2], [0, 'normal']);
  await quoteLines('> quote\n\nend');
  check('the text of a quote is clear of its bar', await ev(`parseFloat(getComputedStyle(document.querySelector('.cm-content .lm-quote')).paddingLeft) >= 12`), true);

  const arrowDown = async () => { await ev(`literalView.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true }))`); await wait(120); };
  await setDoc('> First\n>\n> Second\n\nafter', 2); await wait(250); await arrowDown(); await typeChar('x');
  check('typing on the bare > line, arrived at from above, lands after the >', await doc(), '> First\n>x\n> Second\n\nafter');
  await setDoc('para\n\n# Title\n\n- item\n', 0); await wait(250); await select(6); await wait(100); await typeChar('x');
  check('a cursor put at the start of a heading types after the hidden #', await doc(), 'para\n\n# xTitle\n\n- item\n');
  await setDoc('para\n\n# Title\n\n- item\n', 0); await wait(250); await select(15); await wait(100); await typeChar('x');
  check('and at the start of a bullet, after the bullet', await doc(), 'para\n\n# Title\n\n- xitem\n');
  await setDoc('- > quoted\n  > more\n- plain\n\nend', 32); await wait(250);
  check('a quote inside a list item has its bar after the bullet, not through it',
    await ev(`[document.querySelectorAll('.cm-content .lm-quotebar').length, document.querySelectorAll('.cm-content .lm-quote').length]`), [2, 0]);
  check('the > of a quoted code block is hidden', (await quoteLines('> ```\n> code\n> ```\n\nend'))[1], [1, 'code']);

  // ---- Tables
  const tab = async (shift = false) => { await ev(`literalView.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: ${shift}, bubbles: true, cancelable: true }))`); await wait(100); };
  const selText = () => ev(`literalView.state.sliceDoc(literalView.state.selection.main.from, literalView.state.selection.main.to)`);
  const head = () => ev(`literalView.state.selection.main.head`);
  const type = (str) => ev(`literalView.dispatch(literalView.state.replaceSelection(${JSON.stringify(str)}))`);
  const T3 = '| Column 1 | Column 2 | Column 3 |\n| -------- | -------- | -------- |\n|          |          |          |\n|          |          |          |';
  await setDoc('', 0); await menu('table-insert');
  check('Insert Table on an empty line puts a table there', await doc(), T3);
  check('with the first heading selected, ready to type over', await selText(), 'Column 1');
  await setDoc('before\nafter', 3); await menu('table-insert');
  check('on a line of text the table goes below it, with blank lines around', await doc(), `before\n\n${T3}\n\nafter`);
  await setDoc('before\n\nafter', 7); await menu('table-insert');
  check('on a blank line between paragraphs it adds no extra blank lines', await doc(), `before\n\n${T3}\n\nafter`);
  await setDoc('> quoted', 4); await menu('table-insert');
  check('in a quote the table is quoted too', await doc(), `> quoted\n>\n> ${T3.replace(/\n/g, '\n> ')}`);
  await setDoc('```\ncode\n```', 5); await menu('table-insert');
  check('no table inside a code block', await doc(), '```\ncode\n```');
  await setDoc('top\nName\tQty\napple\t3\nend', 4, 20); await menu('table-insert');
  check('selected tab-separated lines become the table', await doc(), 'top\n\n| Name  | Qty |\n| ----- | --- |\n| apple | 3   |\n\nend');
  await setDoc('a, b\nc, d', 0, 9); await menu('table-insert');
  check('so do lines with the same number of commas', await doc(), '| a   | b   |\n| --- | --- |\n| c   | d   |');
  await setDoc('Hello, world', 0, 12); await menu('table-insert');
  check('a sentence with a comma is left alone and the table goes below', await doc(), `Hello, world\n\n${T3}`);

  await setDoc('', 0); await menu('table-insert');
  await type('Fruit'); await tab();
  check('Tab goes to the next cell and selects it', await selText(), 'Column 2');
  await type('N'); await tab(); await tab(); await type('apple'); await tab(); await type('12345678901'); await tab(); await tab(true);
  check('typing then Tab re-aligns the columns', await doc(), '| Fruit | N           | Column 3 |\n| ----- | ----------- | -------- |\n| apple | 12345678901 |          |\n|       |             |          |');
  await tab(true);
  check('Shift-Tab goes back a cell', await selText(), 'apple');
  await tab(); await tab(); await tab(); await tab(); await tab(); await tab();
  check('Tab in the last cell adds a row', (await doc()).split('\n').length, 5);
  await enter();
  check('Enter on an empty last row removes it and leaves the table', [(await doc()).split('\n').length, (await doc()).endsWith('|\n\n'), await head()], [6, true, (await doc()).length]);
  await type('Next paragraph'); await enter();
  check('and what is typed next is a paragraph, not a row', (await doc()).split('\n').slice(-3), ['', 'Next paragraph', '']);
  await setDoc('| a | b |\n|---|---|\n|  |  |\n\nafter', 22); await enter();
  check('a blank line already under the table is reused', [await doc(), await head()], ['| a   | b   |\n| --- | --- |\n\n\nafter', 29]);
  await setDoc('> | a | b |\n> |---|---|\n> |  |  |', 28); await enter();
  check('leaving a quoted table stays in the quote', await doc(), '> | a   | b   |\n> | --- | --- |\n>\n> ');
  await setDoc('| a | b |\n|---|---|\n    > x | y', 3); await tab();
  check('a cell that starts with > keeps it', (await doc()).split('\n')[2], '    | > x | y   |');
  await setDoc('| a | b |\n|---|---|\n|   | 　x |', 3); await tab();
  check('a non-breaking space in a cell is kept', (await doc()).split('\n')[2], '|     | 　x |');
  await setDoc('> - | a | b |\n>   |---|---|\n>   | 1 | 2 |', 7); await tab();
  check('a table in a list in a quote keeps each line\'s prefix', await doc(), '> - | a   | b   |\n>   | --- | --- |\n>   | 1   | 2   |');
  await setDoc('> | a | b |\n|---|---|\n> | 1 | 2 |', 5); await tab();
  check('a line without the quote marker is left without it', await doc(), '> | a   | b   |\n| --- | --- |\n> | 1   | 2   |');
  await setDoc('> | a | b |\n> |---|---|\n> | 1 | 2 |', 0); await tab();
  check('Tab before the first line\'s > moves between cells instead of indenting', [await doc(), await selText()], ['> | a   | b   |\n> | --- | --- |\n> | 1   | 2   |', 'b']);
  await setDoc('First paragraph.\n\nSecond has a\ttab.', 0, 35); await menu('table-insert');
  check('paragraphs with one tab among them are not a grid', (await doc()).startsWith('First paragraph.\n\nSecond has a\ttab.\n\n| Column 1'), true);
  await setDoc('```\na\tb\n```\nc\td', 4, 15); await menu('table-insert');
  check('a selection that starts in a code block is left alone', await doc(), '```\na\tb\n```\nc\td');
  await setDoc('>', 1); await menu('table-insert');
  check('a table on a bare > line gets a space after the >', (await doc()).split('\n')[0], '> | Column 1 | Column 2 | Column 3 |');
  const small = '| a | b |\n|---|---|\n| 1 | 2 |';
  await setDoc(small, 2); await enter();
  check('Enter moves down the column', [await doc(), await selText()], ['| a   | b   |\n| --- | --- |\n| 1   | 2   |', '1']);
  await enter();
  check('and adds a row after the last one', await doc(), '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n|     |     |');
  await setDoc('- item\n\nend', 6); await tab();
  check('outside a table Tab still indents', await doc(), '  - item\n\nend');

  await setDoc(small, 22); await menu('table-row-above');
  check('Add Row Above', await doc(), '| a   | b   |\n| --- | --- |\n|     |     |\n| 1   | 2   |');
  await setDoc(small, 2); await menu('table-row-above');
  check('nothing goes above the header', await doc(), '| a   | b   |\n| --- | --- |\n|     |     |\n| 1   | 2   |');
  await setDoc(small, 22); await menu('table-row-below');
  check('Add Row Below', await doc(), '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n|     |     |');
  await setDoc(small, 22); await menu('table-col-right');
  check('Add Column Right', await doc(), '| a   |     | b   |\n| --- | --- | --- |\n| 1   |     | 2   |');
  await setDoc(small, 22); await menu('table-col-left');
  check('Add Column Left', await doc(), '|     | a   | b   |\n| --- | --- | --- |\n|     | 1   | 2   |');
  await setDoc(small, 22); await menu('table-delete-col');
  check('Delete Column', await doc(), '| b   |\n| --- |\n| 2   |');
  await menu('table-delete-col');
  check('the last column stays', await doc(), '| b   |\n| --- |\n| 2   |');
  await setDoc(small, 22); await menu('table-delete-row');
  check('Delete Row', await doc(), '| a   | b   |\n| --- | --- |');
  await menu('table-delete-row');
  check('the header row stays', [await doc(), await text('#status-notice')], ['| a   | b   |\n| --- | --- |', 'The header row cannot be deleted']);
  await setDoc(small, 26); await menu('table-align-right');
  check('Align Column Right', await doc(), '| a   |   b |\n| --- | --: |\n| 1   |   2 |');
  await menu('table-align-right');
  check('choosing it again removes the alignment', await doc(), '| a   | b   |\n| --- | --- |\n| 1   | 2   |');
  await setDoc('plain\n\n' + small, 2); await menu('table-row-below');
  check('a table command outside a table changes nothing and says why', [await doc(), await text('#status-notice')], ['plain\n\n' + small, 'Put the cursor in a table first']);
  await setDoc('> | a | b |\n> |---|---|\n> | 1 | 2 |', 4); await tab();
  check('Tab in a quoted table keeps the quote markers', [await doc(), await selText()], ['> | a   | b   |\n> | --- | --- |\n> | 1   | 2   |', 'b']);
  await setDoc(small, 22); await menu('table-row-below'); await ev(`literalView.focus(); 0`); await menu('undo');
  check('one undo takes a table command back', await doc(), small);
  await setDoc('', 0); await wait(200);

  // ---- Mouse helpers, for tables, footnotes and links
  // A mouse event of the given type on the character at a document position.
  const mouse = (type, pos, dx = 2) => ev(`(() => { const c = literalView.coordsAtPos(${pos}), x = c.left + ${dx}, y = (c.top + c.bottom) / 2, el = document.elementFromPoint(x, y); const send = (type, detail) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, detail })); if ('${type}' === 'dblclick') { send('mousedown', 1); send('mouseup', 1); send('mousedown', 2); send('mouseup', 2); send('dblclick', 2); } else send('${type}', 1); })()`);
  // Real presses at a fixed point of the window: where the character at pos is now.
  const pointOf = (pos) => ev(`(() => { const c = literalView.coordsAtPos(${pos}); return { x: Math.round(c.left + 3), y: Math.round((c.top + c.bottom) / 2) }; })()`);
  const press = async (at, clickCount, types = ['mouseDown', 'mouseUp']) => { for (const type of types) t.win.webContents.sendInputEvent({ type, x: at.x, y: at.y, button: 'left', clickCount }); await wait(250); };
  const rightClickAll = async (pos, params = {}) => { t.popups.length = 0; await mouse('contextmenu', pos); t.win.webContents.emit('context-menu', {}, { misspelledWord: '', dictionarySuggestions: [], ...params }); await wait(200); return t.popups.length ? t.popups[0].items.map((i) => i.type === 'separator' ? '-' : i.label) : null; };
  // The same without Insert Footnote and the table entries, which every right-click in the document ends with.
  const rightClick = async (pos, params) => { const all = await rightClickAll(pos, params); const cut = all ? all.indexOf('Insert Footnote') : -1; const rest = cut < 0 ? (all && all[all.length - 1] === 'Insert Table' ? all.slice(0, -1) : all) : all.slice(0, Math.max(0, cut - 1)); return rest && rest.length ? rest : null; };

  // ---- Tables are drawn as a grid, and can be changed from the right-click menu
  const RAG = 'before\n\n| a | b |\n|---|:-:|\n| something longer | x |\n|**bold**|y|\n\nafter';
  await setDoc(RAG, 0); await wait(400);
  const cellBoxes = () => ev(`[...literalView.contentDOM.querySelectorAll('.lm-trow')].map((r) => [...r.querySelectorAll('.lm-tcell')].map((c) => Math.round(c.getBoundingClientRect().left) + ':' + Math.round(c.getBoundingClientRect().width)))`);
  let boxes = await cellBoxes();
  check('every row of a table is drawn as cells', boxes.map((r) => r.length), [2, 2, 2, 2]);
  check('whose columns line up though the source does not', [new Set(boxes.map((r) => r[0])).size, new Set(boxes.map((r) => r[1])).size], [1, 1]);
  check('without changing the text', await doc(), RAG);
  check('the rule line is a thin band', await ev(`document.querySelector('.lm-trule').getBoundingClientRect().height < 8`), true);
  await select(RAG.indexOf('|---') + 2); await wait(300);
  boxes = await cellBoxes();
  check('which shows its text with the cursor on it, columns still in line', [await ev(`document.querySelector('.lm-trule').getBoundingClientRect().height > 15`), new Set(boxes.map((r) => r[0])).size, new Set(boxes.map((r) => r[1])).size], [true, 1, 1]);
  check('a centred column is centred', await ev(`[...document.querySelectorAll('.lm-trow')][2].querySelectorAll('.lm-tcell')[1].style.textAlign`), 'center');
  check('bold in a cell is still drawn', await ev(`!!document.querySelector('.lm-trow .lm-strong')`), true);
  await ev(`document.getElementById('mode-raw').click()`); await wait(300);
  check('Raw shows the source', await ev(`document.querySelectorAll('.lm-tcell').length`), 0);
  await ev(`document.getElementById('mode-rendered').click()`); await wait(300);
  await select(RAG.indexOf('something'));
  check('right-click in a table offers its commands', await rightClickAll(RAG.indexOf('something')), ['Insert Footnote', '-', 'Add Row Above', 'Add Row Below', 'Add Column Left', 'Add Column Right', '-', 'Delete Row', 'Delete Column']);
  t.popups[0].items.find((i) => i.label === 'Add Column Right').click(); await wait(300);
  check('Add Column Right from that menu', await doc(), 'before\n\n| a                |     |  b  |\n| ---------------- | --- | :-: |\n| something longer |     |  x  |\n| **bold**         |     |  y  |\n\nafter');
  await rightClickAll((await doc()).indexOf('something')); t.popups[0].items.find((i) => i.label === 'Delete Row').click(); await wait(300);
  check('Delete Row from that menu', await doc(), 'before\n\n| a        |     |  b  |\n| -------- | --- | :-: |\n| **bold** |     |  y  |\n\nafter');
  await setDoc('before\n\nafter', 7); await rightClickAll(2); t.popups[0].items.find((i) => i.label === 'Insert Table').click(); await wait(300);
  check('right-click outside a table offers Insert Table', (await doc()).includes('| Column 1 | Column 2 | Column 3 |'), true);
  const TWO = '| a | b |\n|---|---|\n| 1 | 2 |\n\ntext\n\n| c | d |\n|---|---|\n| 3 | 4 |';
  await setDoc(TWO, TWO.indexOf('3')); await rightClickAll(TWO.indexOf('1')); t.popups[0].items.find((i) => i.label === 'Delete Row').click(); await wait(400);
  check('a table command from the right-click menu is about the table that was clicked, not the one with the cursor', await doc(), '| a   | b   |\n| --- | --- |\n\ntext\n\n| c | d |\n|---|---|\n| 3 | 4 |');
  await setDoc(TWO, 0, TWO.length); await rightClickAll(TWO.indexOf('3')); t.popups[0].items.find((i) => i.label === 'Add Row Below').click(); await wait(400);
  check('also from inside a selection of everything', (await doc()).endsWith('| 3   | 4   |\n|     |     |'), true);
  await setDoc('hello world', 0, 5); await rightClickAll(8); t.popups[0].items.find((i) => i.label === 'Insert Footnote').click(); await wait(400);
  check('Insert Footnote from the menu goes where the click was', await doc(), 'hello world[^1]\n\n[^1]: ');
  const EMPTY = '| aaaa | b |\n|---|---|\n||x|\n|||';
  await setDoc(EMPTY, 0); await wait(400);
  boxes = await cellBoxes();
  check('a cell with nothing between its pipes still has its box', [boxes.map((r) => r.length), new Set(boxes.map((r) => r[1])).size], [[2, 2, 2, 2], 1]);
  const pipeXs = () => ev(`[...literalView.contentDOM.querySelectorAll('.lm-trow')].map((r) => [...r.querySelectorAll('.lm-tpipe')].map((c) => Math.round(c.getBoundingClientRect().left)).join(','))`);
  await setDoc('   | a | b |\n   |---|---|\n   | 1 | 2 |\n\n- | x | y |\n  |---|---|\n  | 3 | 4 |\n\nend', 0); await wait(400);
  let xs = await pipeXs();
  check('an indented table has its rule band under it', [xs[0] === xs[1], xs[1] === xs[2], await ev(`document.querySelector('.lm-trule').getBoundingClientRect().height < 8`)], [true, true, true]);
  check('in a list item the heading\'s text is inside its boxes', await ev(`(() => { const c = [...document.querySelectorAll('.lm-trow')][3].querySelector('.lm-tcell'); const r = document.createRange(); r.selectNodeContents(c); return r.getBoundingClientRect().left >= c.getBoundingClientRect().left; })()`), true);
  const CODE = '| a | b |\n|---|---|\n| `some_long_function_name(argument_one, argument_two)` | x |\n| **WWWWWWWWWWWWWWWWWWWWWWWWWWWWWW** | y |';
  await setDoc(CODE, CODE.indexOf('WWW') + 3); await wait(400);
  xs = await pipeXs();
  check('long code and bold cells do not push their rows out of line', [xs[0] === xs[2], xs[0] === xs[3]], [true, true]);
  const WIDE = `para\n\n| a | b |\n|---|---|\n| ${'wide '.repeat(150)}| x |\n\nafter`;
  await setDoc(WIDE, 0); await wait(300);
  await ev(`literalView.dispatch({ selection: { anchor: ${WIDE.indexOf('| x |')} }, scrollIntoView: true })`); await wait(400);
  const scrolled = await ev(`literalView.scrollDOM.scrollLeft`);
  await select(2); await wait(400);
  check('leaving a table wider than the window scrolls the editor back to the left', [scrolled > 0, await ev(`literalView.scrollDOM.scrollLeft`)], [true, 0]);
  await ev(`document.getElementById('mode-raw').click()`); await wait(300);
  await setDoc(RAG, 0); await ev(`document.getElementById('mode-rendered').click()`); await wait(400);
  const fromRaw = await cellBoxes();
  await setDoc(RAG + ' ', 0); await wait(400);
  check('columns are measured in the Rendered font even straight from Raw', (await cellBoxes())[0], fromRaw[0]);
  await setDoc('| a |\n|---|\n||\n\n| x\n|-\n\n> | q |\n> |---|\n> | 1 | 2 | 3 |', 0); await wait(400);
  check('odd tables do not stop Rendered mode', await ev(`document.querySelectorAll('.lm-trow').length`), 6);   // the middle one is not a table to the parser

  // ---- Footnotes
  const lineText = (n) => ev(`literalView.contentDOM.querySelectorAll('.cm-line')[${n}].textContent`);
  const fnrefs = () => ev(`[...document.querySelectorAll('.cm-content .lm-fnref')].map((e) => e.textContent)`);
  const backs = () => ev(`document.querySelectorAll('.cm-content .lm-fnback').length`);
  const F1 = 'Text[^1] more [TODO].\n\n[^1]: The *note*\n\nend';
  await setDoc(F1, F1.length); await wait(400);
  check('a footnote is drawn as a raised number, in the text and on its note', await fnrefs(), ['1', '1']);
  check('with its brackets hidden', [await lineText(0), await lineText(2)], ['Text1 more [TODO].', '1 The note↩']);
  await select(6); await wait(300);
  check('the brackets come back while the cursor is in the reference', await lineText(0), 'Text[^1] more [TODO].');
  await select(8); await wait(300);
  check('and not with the cursor just after it', await lineText(0), 'Text1 more [TODO].');
  await select(25); await wait(300);
  check('a note shows its marker while the cursor is in the marker', await lineText(2), '[^1]: The note↩');
  await select(F1.length); await wait(300);
  // Real presses: the first one shows the brackets and redraws the number, so an event
  // dispatched on the element found before it would go to an element no longer in the page.
  const numberAt = await pointOf(6); await press(numberAt, 1); await press(numberAt, 2);
  check('double-click on the number goes to the note', await head(), 29);
  await ev(`document.querySelector('.lm-fnback').click()`); await wait(300);
  check('the arrow after the note goes back to the text', await head(), 8);
  check('right-click on the number offers Go to Footnote', await rightClick(6), ['Go to Footnote']);
  t.popups[0].items[0].click(); await wait(300);
  check('which goes to the note', await head(), 29);
  await select(F1.length); await wait(300);
  check('right-click on a note\'s number offers the way back', await rightClick(25), ['Back to the Text']);
  check('right-click on the note\'s text offers nothing', await rightClick(31), null);
  check('nothing was handed to the browser', t.handedToOS.filter((u) => /footnote/.test(u)).length, 0);
  await setDoc('a[^1] b[^x]\n\n[^2]: orphan\n\nend', 0); await wait(400);
  check('a reference with no note and a note with no reference lead nowhere', [await rightClick(3), await rightClick(15), await backs()], [null, null, 0]);
  check('and are still drawn as footnotes', await fnrefs(), ['1', 'x', '2']);
  await setDoc('`[^1]` and\n\n```\n[^1]: code\n```\n\n[^1]: w', 0); await wait(400);
  check('nothing in code is a footnote, and a one-word note is', await fnrefs(), ['1']);
  check('Rendered mode is still alive', await ev(`!!document.querySelector('.cm-content .lm-fnref')`), true);

  const F2 = 'a[^1] b c[^2]\n\n[^1]: one\n[^2]: two';
  await setDoc(F2, 7); await menu('footnote'); await wait(200);
  check('Insert Footnote numbers the new one by its place and renumbers the rest', await doc(), 'a[^1] b[^2] c[^3]\n\n[^1]: one\n[^2]: \n[^3]: two');
  check('with the cursor in the new note', await head(), 35);
  await type('new'); await menu('footnote'); await wait(200);
  check('the same command in a note goes back to the text', await head(), 11);
  await menu('footnote'); await wait(200);
  check('and on a reference goes to its note', [await head(), await doc()], [35, 'a[^1] b[^2] c[^3]\n\n[^1]: one\n[^2]: new\n[^3]: two']);
  await menu('undo'); await menu('undo');
  check('one undo takes the whole footnote away', await doc(), F2);
  await setDoc('hello', 5); await menu('footnote');
  check('the first footnote starts the notes at the end, after a blank line', [await doc(), await head()], ['hello[^1]\n\n[^1]: ', 17]);
  await setDoc('hello\n', 5); await menu('footnote');
  check('a final line break is kept', [await doc(), await head()], ['hello[^1]\n\n[^1]: \n', 17]);
  await setDoc('hello\n\n', 5); await menu('footnote');
  check('a blank line already there is used', await doc(), 'hello[^1]\n\n[^1]: \n');
  await setDoc('', 0); await menu('footnote');
  check('in an empty document', [await doc(), await head()], ['[^1]\n\n[^1]: ', 12]);
  await setDoc('hello\n', 6); await menu('footnote');
  check('with the cursor on the last, empty line', await doc(), 'hello\n[^1]\n\n[^1]: ');
  await setDoc('a b[^1]\n\n[^1]: one', 1); await menu('footnote');
  check('before the first footnote, its note goes above the others', [await doc(), await head()], ['a[^1] b[^2]\n\n[^1]: \n[^2]: one', 19]);
  await setDoc('a[^1] b\n\n> [^1]: one\n\n[^k]: named', 7); await menu('footnote');
  check('a note beside a quoted note is quoted; a named footnote is left alone', await doc(), 'a[^1] b[^2]\n\n> [^1]: one\n> [^2]: \n\n[^k]: named');
  await setDoc('a b[^1]\n\n> [^1]: one', 1); await menu('footnote');
  check('and so is one that goes above it', await doc(), 'a[^1] b[^2]\n\n> [^1]: \n> [^2]: one');
  await setDoc('hello world', 0, 5); await menu('footnote');
  check('with a selection the footnote goes after it', await doc(), 'hello[^1] world\n\n[^1]: ');
  await setDoc('```\ncode\n```', 5); await menu('footnote');
  check('not in a code block', await doc(), '```\ncode\n```');
  await setDoc('a `code` b', 5); await menu('footnote');
  check('not in inline code', await doc(), 'a `code` b');
  await setDoc('a [x](http://a.example/b) b', 12); await menu('footnote');
  check('not in an address', await doc(), 'a [x](http://a.example/b) b');
  await setDoc('a `code` **b** c\n\n| a | b |\n|---|---|\n| x | y |', 10); await menu('footnote');
  await select(32); await menu('footnote');
  check('not between the marks of bold or in a table\'s rule', await doc(), 'a `code` **b** c\n\n| a | b |\n|---|---|\n| x | y |');
  const refused = [];
  for (const [text, mark] of [['see [l](http://a.b) x', '(h'], ['see [l](http://a.b) x', 'b)'], ['see [l](http://a.b) x', '](']]) { await setDoc(text, text.indexOf(mark) + 1); await menu('footnote'); refused.push(await doc() === text); }
  for (const [text, at] of [['[foo]: http://x.y', 17], ['![alt](a.png) x', 1], ['- [ ] task', 4], ['10. ten', 1]]) { await setDoc(text, at); await menu('footnote'); refused.push(await doc() === text); }
  check('not at either end of an address, after a link\'s closing bracket, or inside a marker', refused, [true, true, true, true, true, true, true]);
  await setDoc('see [l](http://a.b) x', 19); await menu('footnote');
  check('but right after a link', await doc(), 'see [l](http://a.b)[^1] x\n\n[^1]: ');
  await setDoc('Text[^1]\n\n> [^1]: note\n> ', 24); await menu('footnote');
  check('on an empty quote line under a quoted note the reference keeps clear too', await doc(), 'Text[^1]\n\n> [^1]: note\n> [^2]: \n> \n[^2]');
  await setDoc('Text[^1]\n\n[^1]: note\n', 21); await menu('footnote');
  check('on the empty line under the notes the reference keeps clear of them', await doc(), 'Text[^1]\n\n[^1]: note\n[^2]: \n\n[^2]');
  await setDoc('hello world\n\nsee [site](https://example.com/a)', 5); await wait(300);
  check('right-click in the text offers Insert Footnote', await rightClickAll(2), ['Insert Footnote', 'Insert Table']);
  t.popups[0].items[0].click(); await wait(300);
  check('which puts one at the cursor', await doc(), 'hello[^1] world\n\nsee [site](https://example.com/a)\n\n[^1]: ');
  check('after Open Link on a link, and after the spelling', [await rightClickAll(24), await rightClickAll(12, { misspelledWord: 'world', dictionarySuggestions: ['word'] })], [['Open Link', '-', 'Insert Footnote', 'Insert Table'], ['word', '-', 'Add to Dictionary', '-', 'Insert Footnote', 'Insert Table']]);
  check('not on a footnote, which has its own entry', await rightClickAll(7), ['Go to Footnote', 'Insert Table']);
  t.popups.length = 0;
  await ev(`document.getElementById('outline').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`); win.webContents.emit('context-menu', {}, { misspelledWord: '', dictionarySuggestions: [] }); await wait(200);
  check('and not outside the document', t.popups.length, 0);
  const SIC = 'A b [sic][^1] and x.\n\n[^1]: one';
  await setDoc(SIC, SIC.length); await wait(400);
  check('a footnote right after bracketed text is still a footnote', [await fnrefs(), await lineText(0)], [['1', '1'], 'A b [sic]1 and x.']);
  check('and leads to its note', await rightClick(11), ['Go to Footnote']);
  await select(1); await menu('footnote');
  check('and is renumbered with the rest', await doc(), 'A[^1] b [sic][^2] and x.\n\n[^1]: \n[^2]: one');
  await setDoc('a[^2] b[^1]\n\n> [^1]: quoted one\n> second line\n\n[^2]: two', 0); await menu('footnote-renumber');
  check('a quoted note is renumbered where it stands', await doc(), 'a[^1] b[^2]\n\n> [^2]: quoted one\n> second line\n\n[^1]: two');
  await setDoc('see [foo] and[^1]\n\n[^1]: one\n[foo]: http://x.y\n\nend', 0); await wait(400);
  check('a link definition directly under a note still defines its link', await ev(`[...document.querySelectorAll('.cm-content .lm-link')].map((e) => e.textContent)[0]`), 'foo');
  const F3 = 'a[^3] b[^1] c[^x]\n\n[^1]: one\n[^x]: named\n[^3]: three, see[^1]\n[^7]: orphan';
  await setDoc(F3, 0); await menu('footnote-renumber');
  check('Renumber Footnotes numbers them by place and puts the notes in order', await doc(), 'a[^1] b[^2] c[^x]\n\n[^1]: three, see[^2]\n[^x]: named\n[^2]: one\n[^3]: orphan');
  await menu('footnote-renumber');
  check('a second time changes nothing', [await doc(), await text('#status-notice')], ['a[^1] b[^2] c[^x]\n\n[^1]: three, see[^2]\n[^x]: named\n[^2]: one\n[^3]: orphan', 'The footnotes are already in order']);
  await menu('undo');
  check('and it is one undo', await doc(), F3);
  await ev(`document.getElementById('mode-raw').click()`); await wait(300);
  check('Raw shows the source', [await fnrefs(), await backs()], [[], 0]);
  await ev(`document.getElementById('mode-rendered').click()`); await wait(300);

  // ---- Pasting a list from another program keeps its bullets and nesting
  const pasteHtml = (html, plain = '') => ev(`(() => { const dt = new DataTransfer(); dt.setData('text/html', ${JSON.stringify(html)}); dt.setData('text/plain', ${JSON.stringify(plain)}); const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); literalView.contentDOM.dispatchEvent(e); return literalView.state.doc.toString(); })()`);
  const WEBLIST = '<meta charset="utf-8"><ul>\n<li>One\n<ul>\n<li>Two<ul><li>Three</li></ul></li>\n<li>Four</li>\n</ul>\n</li>\n<li>Five</li>\n</ul>';
  await setDoc('', 0);
  check('a nested list copied from a web page is pasted as nested bullets', await pasteHtml(WEBLIST, 'One\nTwo\nThree\nFour\nFive'), '- One\n  - Two\n    - Three\n  - Four\n- Five');
  check('with the cursor after it', await ev(`literalView.state.selection.main.head === literalView.state.doc.length`), true);
  await menu('undo');
  check('and is one undo', await doc(), '');
  await setDoc('', 0);
  check('Google Docs, which nests a list beside the item', await pasteHtml('<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><ul style="margin:0"><li dir="ltr"><p dir="ltr" role="presentation"><span>A</span></p></li><ul><li dir="ltr"><p dir="ltr"><span>B</span><span> more</span></p></li></ul><li dir="ltr"><p dir="ltr"><span>C</span></p></li></ul></b>', 'A\nB more\nC'), '- A\n  - B more\n- C');
  await setDoc('', 0);
  check('bullets under numbers are indented to the number\'s text', await pasteHtml('<ol><li>a<ul><li>b</li></ul></li><li>c<ol start="5"><li>d</li></ol></li></ol>'), '1. a\n   - b\n2. c\n   5. d');
  await setDoc('', 0);
  check('paragraphs around the list keep a blank line from it', await pasteHtml('<h2>Title</h2><p>Intro <b>bold</b></p><ul><li>x</li><li>y<br>z</li></ul><p>Outro</p>'), '## Title\n\nIntro bold\n\n- x\n- y\n  z\n\nOutro');
  await setDoc('', 0);
  check('checkboxes become tasks', await pasteHtml('<ul><li class="task-list-item"><input type="checkbox" checked disabled> done</li><li role="checkbox" aria-checked="false"><p>todo</p></li></ul>'), '- [x] done\n- [ ] todo');
  await setDoc('', 0);
  const WORDLIST = `<html><body><p class=MsoNormal>Before</p><p class=MsoListParagraphCxSpFirst style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;</span></span></span><![endif]>First</p><p class=MsoListParagraphCxSpMiddle style='margin-left:1.0in;mso-list:l0 level2 lfo1'><!--[if !supportLists]--><span style='font-family:"Courier New"'><span style='mso-list:Ignore'>o<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;</span></span></span><!--[endif]-->Second</p><p class=MsoListParagraphCxSpLast style='mso-list:l1 level1 lfo2'><![if !supportLists]><span style='mso-list:Ignore'>1.<span>&nbsp;&nbsp;</span></span><![endif]>Third</p></body></html>`;
  check('Word, whose items are paragraphs that name their level', await pasteHtml(WORDLIST, '•\tFirst\no\tSecond\n1.\tThird'), 'Before\n\n- First\n  - Second\n1. Third');
  await setDoc('', 0);
  check('HTML with no list in it is pasted as its plain text', await pasteHtml('<p><b>bold</b> text</p>', 'bold text'), 'bold text');
  await setDoc('', 0);
  check('plain text that is Markdown already is pasted as it is', await pasteHtml(WEBLIST, '- **One**\n  - Two\n    - Three\n  - Four\n- Five'), '- **One**\n  - Two\n    - Three\n  - Four\n- Five');
  await setDoc('', 0);
  check('but not when it has markers and no nesting where the HTML has', await pasteHtml(WEBLIST, '* One\n* Two\n* Three\n* Four\n* Five'), '- One\n  - Two\n    - Three\n  - Four\n- Five');
  const NEST = '<ul><li>x<ul><li>y</li></ul></li></ul>';
  await setDoc('- top\n  - ', 10);
  check('on an empty item the first pasted item takes its place, the rest under its indent', await pasteHtml(NEST), '- top\n  - x\n    - y');
  await setDoc('> ', 2);
  check('in a quote every line keeps the quote', await pasteHtml('<p>p</p>' + NEST), '> p\n>\n> - x\n>   - y');
  await setDoc('some text here', 9);
  check('in the middle of a line the list starts a line of its own, and what followed goes below it', await pasteHtml(NEST), 'some text\n\n- x\n  - y\n\n here');
  await setDoc('```\ncode\n```', 4);
  check('in a code block the plain text is pasted', await pasteHtml(NEST, 'x\ny'), '```\nx\nycode\n```');
  await setDoc('| a | b |\n|---|---|\n| 1 | 2 |', 22);
  check('and in a table', (await pasteHtml(NEST, 'x y')).includes('| x y1 |'), true);
  await setDoc('ab', 0, 2);
  check('a pasted list replaces the selection', await pasteHtml('<ul><li>q</li></ul>'), '- q');
  await setDoc('', 0);
  check('a broken clipboard does not stop the paste', await pasteHtml('<ul><li><ul></ul></li><li></li></ul><ol start="x"><li>&nbsp;</li></ol>', 'zz').then((d) => typeof d), 'string');
  const pasteInto = async (text, at, html, plain = '') => { await setDoc(text, at); return pasteHtml(html, plain); };
  check('a <pre> beside a list keeps its lines, as a fenced block', await pasteInto('', 0, '<p>Run:</p><pre><code>def f():\n    return 1\n\nprint(f())</code></pre><ul><li>a<pre>l1\n  l2</pre></li></ul>'), 'Run:\n\n```\ndef f():\n    return 1\n\nprint(f())\n```\n\n- a\n  ```\n  l1\n    l2\n  ```');
  check('a table beside a list is pasted as a table', await pasteInto('', 0, '<table><tr><th>Name</th><th>Qty</th></tr><tr><td>Apples</td><td>3</td></tr></table><ul><li>a</li></ul>'), '| Name | Qty |\n| --- | --- |\n| Apples | 3 |\n\n- a');
  check('blocks inside an item are separate lines', await pasteInto('', 0, '<ul><li><div>Title</div>desc</li><li><a href="#"><div>Name</div><span>Price</span></a></li></ul>'), '- Title\n  desc\n- Name\n  Price');
  check('text after a nested list stays after it', await pasteInto('', 0, '<ul><li><p>a</p><ul><li>b</li></ul><p>c</p></li><li>d</li></ul>'), '- a\n  - b\n\n  c\n\n- d');
  check('style text in an svg and hidden text are left out', await pasteInto('', 0, '<p>t</p><svg><style>.a{fill:red}</style><title>Icon</title></svg><ul><li>a<span style="display:none">HIDDEN</span></li></ul>'), 't\n\n- a');
  check('one <div> a line stays single-spaced, an empty one is an empty line', await pasteInto('', 0, '<div>line one</div><div>line two</div><div><br></div><div>line three</div><ul><li>a</li></ul>'), 'line one\nline two\n\nline three\n\n- a');
  check('a copy that starts part-way down a list keeps its first items side by side', await pasteInto('', 0, '<ul><li><ul><li>B</li><li>B2<ul><li>D</li></ul></li></ul></li><li>C</li></ul>'), '- B\n- B2\n  - D\n- C');
  check('the same from Google Docs', await pasteInto('', 0, '<ul><ul><li>B</li><li>B2</li></ul><li>C</li></ul>'), '- B\n- B2\n- C');
  check('a numbered list that does not start at 1 gets a blank line from the text before it', await pasteInto('some text here', 9, '<ol start="5"><li>x</li></ol>'), 'some text\n\n5. x\n\n here');
  check('also on the line under a paragraph', await pasteInto('para\n', 5, '<ul><li></li><li>b</li></ul>'), 'para\n\n- \n- b');
  check('but not under a list item', await pasteInto('- one\n', 6, '<ul><li>b</li></ul>'), '- one\n- b');
  check('the line under the pasted list is not swallowed by its last item', await pasteInto('para\n\nnext', 5, '<ul><li>a</li></ul>'), 'para\n\n- a\n\nnext');
  check('one line that starts with a dash does not make the plain text Markdown', await pasteInto('', 0, '<p>Notes</p><ul><li>a</li><li>b</li><li>c</li></ul><p>- signed</p>', 'Notes\n\na\nb\nc\n\n- signed'), 'Notes\n\n- a\n- b\n- c\n\n- signed');
  check('what was after the cursor on an empty item keeps its bullet', await pasteInto('- foo', 2, NEST), '- x\n  - y\n- foo');
  check('item text that looks like a marker is escaped', await pasteInto('', 0, '<ul><li>- dash</li><li>1. num</li><li>[x] box</li></ul>'), '- \\- dash\n- 1\\. num\n- \\[x] box');
  check('in a link\'s address the plain text is pasted', await pasteInto('[t](http://a.b/)', 10, NEST, 'q'), '[t](http:/q/a.b/)');
  check('a numbered heading from Word is not a list item', await pasteInto('', 0, `<h1 style='mso-list:l0 level1 lfo1'>Intro</h1><p>Body</p>`, 'Intro\nBody'), '# Intro\n\nBody');
  check('Slack, where a deeper run of items is a list of its own', await pasteInto('', 0, '<ul data-indent="0"><li>a</li></ul><ul data-indent="1"><li>b</li></ul><ul data-indent="0"><li>c</li></ul>'), '- a\n  - b\n- c');
  check('Quill, where the kind and depth are on each item', await pasteInto('', 0, '<ol><li data-list="bullet">a</li><li data-list="bullet" class="ql-indent-1">b</li><li data-list="unchecked">c</li></ol>'), '- a\n  - b\n- [ ] c');
  check('links in a pasted list are kept', await pasteInto('', 0, '<ul><li>see <a href="https://a.example/x y"><span>the page</span></a>.</li><li><a href="#top">up</a></li><li><a href="https://b.example/">https://b.example</a></li></ul>'), '- see [the page](https://a.example/x%20y).\n- up\n- https://b.example');
  check('and in pasted text with no list', await pasteInto('before  after', 7, '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-2"><span>read </span><a href="https://c.example/a_(b)"><span>this [one]</span></a><span> now</span></b>', 'read this [one] now'), 'before read [this \\[one\\]](https://c.example/a_%28b%29) now after');
  check('paragraphs with a link keep a blank line between them', await pasteInto('', 0, '<p>One <a href="mailto:a@b.example">mail me</a></p><p>Two</p>', 'One mail me\n\nTwo'), 'One [mail me](mailto:a@b.example)\n\nTwo');
  check('an address copied as a link to itself is pasted as the address', await pasteInto('', 0, '<a href="https://d.example/path">https://d.example/path</a>', 'https://d.example/path'), 'https://d.example/path');
  check('plain text that has its links written out is pasted as it is', await pasteInto('', 0, '<p><a href="https://e.example">e</a> and <b>f</b></p>', '[e](https://e.example) and **f**'), '[e](https://e.example) and **f**');
  check('a link is not written into a code block', await pasteInto('```\n\n```', 4, '<a href="https://e.example">e</a>', 'e'), '```\ne\n```');
  // Google Docs footnotes: not in the HTML at all, only in Docs' own form of the copy.
  const docsClip = (text, marks, notes) => {
    const styles = (at) => { const a = []; for (const [i, v] of at) a[i] = v; return [...a].map((x) => x || null); };
    const related = {};
    notes.forEach((n, i) => { related[`kix.n${i}`] = { dsl_spacers: `\u0003 ${n.text}\n`, dsl_styleslices: [{ stsl_type: 'link', stsl_styles: styles((n.links || []).flatMap(([from, to, url]) => [[from + 2, { lnks_link: { lnk_type: 0, ulnk_url: url } }], [to + 2, { lnks_link: null }]])) }] }; });
    return JSON.stringify({ dih: 1, data: JSON.stringify({ resolved: { dsl_spacers: text, dsl_styleslices: [{ stsl_type: 'footnote', stsl_styles: styles(marks.map((m, i) => [m, { fs_id: `kix.n${i}` }])) }], dsl_relateddocslices: related } }) });
  };
  const pasteDocs = (html, clip) => ev(`(() => { const dt = new DataTransfer(); dt.setData('text/html', ${JSON.stringify(html)}); dt.setData('text/plain', 'x'); dt.setData('application/x-vnd.google-docs-document-slice-clip+wrapped', ${JSON.stringify(clip)}); literalView.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return literalView.state.doc.toString(); })()`);
  const DOCS_TEXT = 'Not for fun.#\nIn particular.## More.\n';
  const DOCS_HTML = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-3"><p dir="ltr"><span style="white-space:pre-wrap;">Not for fun.</span></p><p dir="ltr"><span style="white-space:pre-wrap;">In </span><span style="white-space:pre-wrap;">particular. More.</span></p></b>';
  const DOCS_CLIP = docsClip(DOCS_TEXT, [12, 28, 29], [{ text: 'First note.' }, { text: 'Second, see this page.\nIts second paragraph.', links: [[12, 21, 'https://n.example/']] }, { text: 'Third.' }]);
  await setDoc('', 0);
  check('footnotes copied from Google Docs come with the paste, their notes at the end', await pasteDocs(DOCS_HTML, DOCS_CLIP), 'Not for fun.[^1]\n\nIn particular.[^2][^3] More.\n\n[^1]: First note.\n[^2]: Second, see [this page](https://n.example/).\n    Its second paragraph.\n[^3]: Third.');
  await setDoc('old[^1] text\n\nend[^2]\n\n[^1]: one\n[^2]: two\n', 13);
  check('and are numbered in with the ones the document has', await pasteDocs(DOCS_HTML, DOCS_CLIP), 'old[^1] text\nNot for fun.[^2]\n\nIn particular.[^3][^4] More.\nend[^5]\n\n[^1]: one\n[^2]: First note.\n[^3]: Second, see [this page](https://n.example/).\n    Its second paragraph.\n[^4]: Third.\n[^5]: two\n');
  await menu('undo');
  check('as one undo', await doc(), 'old[^1] text\n\nend[^2]\n\n[^1]: one\n[^2]: two\n');
  const docsPara = (ps) => '<b id="docs-internal-guid-4">' + ps.map((x) => `<p dir="ltr">${x}</p>`).join('') + '</b>';
  const pasteDocsInto = async (text, at, html, clip) => { await setDoc(text, at); return pasteDocs(html, clip); };
  check('a reference right after a link goes after it, not into its text', await pasteDocsInto('', 0, docsPara(['<span>See </span><a href="https://l.example/"><span>the page.</span></a><span> More.</span>']), docsClip('See the page.# More.\n', [13], [{ text: 'N.' }])), 'See [the page.](https://l.example/)[^1] More.\n\n[^1]: N.');
  check('one that opens the copy, or a paragraph, stays in front of its text', await pasteDocsInto('', 0, docsPara(['<span>Start.</span>', '<span>Para two.</span>']), docsClip('#Start.\n#Para two.\n', [0, 8], [{ text: 'A.' }, { text: 'B.' }])), '[^1]Start.\n\n[^2]Para two.\n\n[^1]: A.\n[^2]: B.');
  check('the same sentence twice: each reference stays with its own', await pasteDocsInto('', 0, docsPara(['<span>Same words here. Other.</span>', '<span>Same words here.</span>']), docsClip('Same words here. Other.#\nSame words here.#\n', [23, 41], [{ text: 'Zero.' }, { text: 'One.' }])), 'Same words here. Other.[^1]\n\nSame words here.[^2]\n\n[^1]: Zero.\n[^2]: One.');
  check('text Docs has and the HTML has not (a picture) does not lose the references after it', await pasteDocsInto('', 0, docsPara(['<span>Before </span><img src="x.png"><span> after end.</span>']), docsClip('Before * after end.#\n', [19], [{ text: 'P.' }])), 'Before after end.[^1]\n\n[^1]: P.');
  check('a "$" in a note\'s link address is kept, and an empty note has no trailing space', await pasteDocsInto('', 0, docsPara(['<span>A. B.</span>']), docsClip('A.# B.#\n', [2, 6], [{ text: 'see page', links: [[4, 8, 'https://x.example/?a=$&b=$$1']] }, { text: '' }])), 'A.[^1] B.[^2]\n\n[^1]: see [page](https://x.example/?a=$&b=$$1)\n[^2]:');
  check('pasted straight under the document\'s notes, the text is not taken into the last note', await pasteDocsInto('p[^1]\n\n[^1]: one\n', 17, docsPara(['<span>Alpha.</span>', '<span>Beta.</span>']), docsClip('Alpha.#\nBeta.#\n', [6, 13], [{ text: 'Note A.' }, { text: 'Note B.' }])), 'p[^1]\n\n[^1]: one\n\nAlpha.[^2]\n\nBeta.[^3]\n\n[^2]: Note A.\n[^3]: Note B.');
  check('two runs of one link keep the space between them', await pasteInto('', 0, '<a href="https://x.example/"><b>click</b></a><a href="https://x.example/"> here</a>'), '[click here](https://x.example/)');
  check('white space that is only how the HTML was laid out adds no spaces', await pasteInto('abcdef', 3, '<html>\n<body>\n<!--StartFragment--><a href="https://x.example/">link</a><!--EndFragment-->\n</body>\n</html>'), 'abc[link](https://x.example/)def');
  await setDoc('', 0);
  check('a broken copy of Docs\' own form is ignored', await pasteDocs('<p>plain <a href="https://x.example/">link</a></p>', '{"data":"{oops'), 'plain [link](https://x.example/)');
  // What the second review found.
  const LNK = '<a href="https://x.example/">link</a>';
  check('lines in nested <div>s stay single-spaced', await pasteInto('', 0, `<div dir="ltr">line one<div>line two</div><div>line three ${LNK}</div></div>`), 'line one\nline two\nline three [link](https://x.example/)');
  check('a <br> in a <pre> is a new line', await pasteInto('', 0, `<pre>line1<br>line2</pre><p>${LNK}</p>`), '```\nline1\nline2\n```\n\n[link](https://x.example/)');
  check('a table is pasted as a table, empty cells and all', await pasteInto('', 0, `<table><tr><td></td><td><p>b</p></td><td>${LNK}</td></tr><tr><td><p>a|x</p></td><td></td><td>c</td></tr></table><p>after</p>`), '|  | b | [link](https://x.example/) |\n| --- | --- | --- |\n| a\\|x |  | c |\n\nafter');
  check('a one-row table used for layout is not', await pasteInto('', 0, `<table><tr><td>left ${LNK}</td><td>right</td></tr></table>`), 'left [link](https://x.example/)\tright');
  check('a list on an empty quote line under text leaves no trailing space', await pasteInto('> para\n> ', 9, '<ul><li>x</li><li>y</li></ul>'), '> para\n>\n> - x\n> - y');
  check('every line of an item is escaped, headings and quotes too', await pasteInto('', 0, '<ul><li>a<br>- b<br># c</li><li>&gt; quote</li></ul>'), '- a\n  \\- b\n  \\# c\n- \\> quote');
  check('<br><br> is still a paragraph break', await pasteInto('', 0, `<div>para one<br><br>para two with ${LNK}</div>`), 'para one\n\npara two with [link](https://x.example/)');
  check('lines of text whose white space is kept stay lines', await pasteInto('', 0, `<div style="white-space: pre-wrap">line one\nline two ${LNK}\n\nlast</div>`), 'line one\nline two [link](https://x.example/)\n\nlast');
  check('plain text with Markdown in it is kept, link or no link', await pasteInto('', 0, `<h1>Title</h1><p>See ${LNK} for <strong>details</strong></p>`, '# Title\n\nSee link for **details**'), '# Title\n\nSee link for **details**');
  check('"!" before a link does not make it a picture', await pasteInto('', 0, `<p>Wow!${LNK} here</p>`), 'Wow\\![link](https://x.example/) here');
  check('in a link\'s text the plain text is pasted', await pasteInto('[text](http://a.b)', 3, `<p>one ${LNK}</p>`, 'one link'), '[teone linkxt](http://a.b)');
  check('but just after a link it is converted', await pasteInto('[text](http://a.b)', 18, `<span> ${LNK}</span>`, ' link'), '[text](http://a.b) [link](https://x.example/)');
  check('a backtick in a link\'s text is escaped', await pasteInto('', 0, '<p><a href="https://x.example/">tick ` here</a> and ` later</p>'), '[tick \\` here](https://x.example/) and ` later');
  check('a phrase that starts with a dash stays in its sentence', await pasteInto('abc def', 4, `<span>- see ${LNK}</span>`), 'abc - see [link](https://x.example/)def');
  check('one link in two runs is one link', await pasteInto('', 0, '<a href="https://x.example/"><b>bo</b></a><a href="https://x.example/">ld</a> <a href="https://x.example/">again</a>'), '[bold](https://x.example/) [again](https://x.example/)');
  check('headings are pasted as headings', await pasteInto('', 0, '<b id="docs-internal-guid-5"><h2 dir="ltr"><span>Big </span><span>title</span></h2><p dir="ltr"><span>Text.</span></p><h4 dir="ltr"><span>Small one</span></h4></b>', 'Big title\nText.\nSmall one'), '## Big title\n\nText.\n\n#### Small one');
  check('one pasted into a sentence gets a line of its own', await pasteInto('abc def', 4, '<h3>Mid</h3>', 'Mid'), 'abc \n\n### Mid\n\ndef');
  check('plain text that has its #s already is pasted as it is', await pasteInto('', 0, '<h1>T</h1><p>x</p>', '# T\n\nx'), '# T\n\nx');
  const { clipboard } = require('electron'), readText = clipboard.readText;
  clipboard.readText = () => 'One\nTwo';   // not the real clipboard: that is the person's
  await setDoc('ab', 1); await menu('paste-plain'); await wait(200);
  clipboard.readText = readText;
  check('Edit > Paste as Plain Text puts the clipboard\'s text in as it is', await doc(), 'aOne\nTwob');

  // ---- Keys the menu owns must not be taken by the editor first
  const swallowed = await ev(`(() => {
    const keys = [['l', 76, true], ['\\\\', 220, true], ['\\\\', 220, false], ['k', 75, false], ['e', 69, false], ['x', 88, true], ['7', 55, true], ['8', 56, true], ['9', 57, true], ['s', 83, false], ['n', 78, false], ['o', 79, false], ['d', 68, false]];
    literalView.dispatch({ selection: { anchor: 0 } });
    return keys.filter(([key, keyCode, shiftKey]) => {
      const e = new KeyboardEvent('keydown', { key: shiftKey ? key.toUpperCase() : key, keyCode, metaKey: true, shiftKey, bubbles: true, cancelable: true });
      literalView.contentDOM.dispatchEvent(e);
      return e.defaultPrevented;
    }).map(([key, , shiftKey]) => (shiftKey ? 'Shift-' : '') + 'Cmd-' + key);
  })()`);
  // Cmd-d is the control: the editor does bind it, so it shows the check can see a taken key.
  check('the editor leaves the menu\'s shortcuts for the menu', swallowed, ['Cmd-d']);

  await setDoc('> # Quoted head\n\n# Plain **bold**\n'); await wait(400);
  check('outline labels', await ev(`[...document.querySelectorAll('#outline-list li')].map((l) => l.textContent)`), ['Quoted head', 'Plain bold']);
  await setDoc('abc', 3); await typeLine(1, 'abcX');
  await menu('find'); await wait(200);
  await menu('undo');
  check('Undo from the menu while in the Find field leaves the document alone', await doc(), 'abcX');
  await menu('find');
  check('Find a second time closes the panel', await ev(`!!document.querySelector('.cm-search')`), false);

  // ---- Files: line endings, saving, Save As
  const crlf = `${files}/crlf.md`; fs.writeFileSync(crlf, 'one\r\ntwo\r\nthree\r\n');
  t.answers.message = 0;   // "Discard Changes" for the leftovers of the editing checks above
  await open(crlf);
  await typeLine(1, 'ONE'); await menu('undo');
  check('a CRLF file is clean again after typing and undoing', await dirty(), 'Saved');
  await typeLine(1, 'ONE');
  fs.writeFileSync(crlf, 'one\r\ntwo\r\nTHREE\r\n'); await wait(900);
  check('a CRLF file merges a change on disk without a conflict', await doc(), 'ONE\ntwo\nTHREE\n');
  await menu('save'); await wait(300);
  check('a CRLF file is saved with CRLF', disk(crlf), 'ONE\r\ntwo\r\nTHREE\r\n');

  const race = `${files}/race.md`; fs.writeFileSync(race, 'a\nb\nc\n');
  await open(race);
  await typeLine(1, 'A person');
  fs.writeFileSync(race, 'a\nb\nc agent\n'); win.webContents.send('menu', 'save'); await wait(900);
  check('saving right after another program wrote keeps both changes', disk(race), 'A person\nb\nc agent\n');

  const ro = `${files}/ro.md`; fs.writeFileSync(ro, 'x\n');
  await open(ro);
  await typeLine(1, 'changed'); fs.chmodSync(ro, 0o444);
  await menu('save'); await wait(300);
  check('a save that fails leaves the document marked unsaved', await dirty(), 'Unsaved changes');
  check('a save that fails says so', (await text('#status-notice')).startsWith('Could not save'), true);
  fs.chmodSync(ro, 0o644); await menu('save'); await wait(300);
  check('and saves once the file is writable', disk(ro), 'changed\n');

  fs.mkdirSync(`${files}/sub/deep`, { recursive: true });
  t.answers.save = `${files}/sub/renamed.txt`;
  await menu('save-as'); await wait(700);
  const st = JSON.parse(disk(`${t.userData}/state.json`));
  check('Save As is remembered as the window\'s file', st.windows[0].file, t.answers.save);
  check('Save As selects the new file in the sidebar', await text('#file-list li.active'), 'renamed.txt');

  // ---- Links, encodings, the sidebar
  fs.writeFileSync(`${files}/sub/deep/other file.md`, '# Other\n');
  const links = `${files}/sub/links.md`;
  fs.writeFileSync(links, 'go [there](deep/other%20file.md#x) or [bad](file:///System/Applications/Calculator.app)\n');
  await open(links);
  await ev(`(() => { const el = document.querySelectorAll('.cm-content .lm-link')[1], b = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 })); })()`); await wait(300);
  check('a file: link is not handed to the OS', t.handedToOS.length, 0);
  await ev(`(() => { const el = document.querySelectorAll('.cm-content .lm-link')[0], b = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 })); })()`); await wait(700);
  check('a relative link opens that file here', await text('#status-file'), `${files}/sub/deep/other file.md`);

  // ---- Double-click and right-click on a link
  const linkDoc = 'see [site](https://example.com/a) and [TODO] plain https://bare.example/x word\n\nend';
  await setDoc(linkDoc, linkDoc.length); await wait(400);
  t.handedToOS.length = 0;
  await mouse('dblclick', 6); await wait(200);
  check('double-click on a link opens it', t.handedToOS, ['https://example.com/a']);
  await mouse('dblclick', 40); await mouse('dblclick', 46); await mouse('dblclick', 74); await wait(200);
  check('double-click on [TODO] or a plain word opens nothing', t.handedToOS.length, 1);
  await mouse('dblclick', 60); await wait(200);
  check('double-click on a bare web address opens it', t.handedToOS[1], 'https://bare.example/x');
  await select(6); await wait(300);
  await mouse('dblclick', 20); await wait(200);
  check('double-click on the address in the parentheses opens nothing', t.handedToOS.length, 2);
  await mouse('dblclick', 6); await wait(200);
  check('double-click on the text still opens it while the markup is showing', t.handedToOS.length, 3);
  await select(linkDoc.length); await wait(300);
  check('right-click on a link offers Open Link', await rightClick(6), ['Open Link']);
  t.popups[0].items[0].click(); await wait(300);
  check('Open Link opens it', t.handedToOS[3], 'https://example.com/a');
  check('right-click on a plain word shows no menu', await rightClick(46), null);
  check('right-click on a misspelled link shows both', await rightClick(6, { misspelledWord: 'site', dictionarySuggestions: ['sight'] }), ['Open Link', '-', 'sight', '-', 'Add to Dictionary']);
  check('right-click on a misspelled plain word shows only spelling', await rightClick(46, { misspelledWord: 'plain', dictionarySuggestions: [] }), ['No Guesses Found', '-', 'Add to Dictionary']);
  await ev(`document.getElementById('mode-raw').click()`); await wait(300);
  await mouse('dblclick', 6); await mouse('dblclick', 20); await wait(200);
  check('in Raw, double-click on the text opens it and on the address does not', t.handedToOS.length, 5);
  check('in Raw, right-click on the address offers Open Link', await rightClick(20), ['Open Link']);
  await ev(`document.getElementById('mode-rendered').click()`); await wait(300);
  // The same with real mouse presses: the first click puts the cursor in the link, which
  // shows its brackets and moves the text under the pointer before the second click lands.
  await setDoc(linkDoc, linkDoc.length); await wait(400);
  t.handedToOS.length = 0;
  await t.click('.cm-content .lm-link', { clickCount: 1 }); await t.click('.cm-content .lm-link', { clickCount: 2 });
  check('a real double-click on a link opens it', t.handedToOS, ['https://example.com/a']);
  // The first press moves the cursor out of the first link, its address hides, and the
  // second link slides under the pointer. The word that was pressed is what counts.
  const slide = 'x [aaa](https://long.example/abc) some plain words here and more [bbb](https://b.example) tail\n\nend';
  await setDoc(slide, 4); await wait(400);
  t.handedToOS.length = 0;
  let at = await pointOf(slide.indexOf('here')); await press(at, 1); await press(at, 2);
  check('a double-click on a plain word opens nothing when a link slides under the pointer', t.handedToOS, []);
  const drag = 'one two [site](https://drag.example) three four\n\nend';
  await setDoc(drag, drag.length); await wait(400);
  at = await pointOf(1); const to = await pointOf(10);
  await press(at, 1); await press(at, 2, ['mouseDown']);
  t.win.webContents.sendInputEvent({ type: 'mouseMove', x: to.x, y: to.y, button: 'left' }); await wait(200);
  await press(to, 2, ['mouseUp']);
  check('a double-click dragged onto a link opens nothing', t.handedToOS, []);

  fs.writeFileSync(`${files}/sub/pic.png`, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  fs.writeFileSync(`${files}/sub/tool.bin`, Buffer.from([0, 1, 2, 0, 255]));
  const odd = 'p ![alt](pic.png) [prog](tool.bin) [abs](/bin/ls) [f](file:///etc/hosts) www.bare.example [![b](pic.png)](https://badge.example) z\n\n[lab]: https://def.example\n\nhttps://last.example\n';
  await open(links);   // pic.png and tool.bin are beside this file
  await setDoc(odd, odd.length); await wait(500);
  await ev(`document.getElementById('mode-raw').click()`); await wait(300);
  await mouse('dblclick', odd.indexOf('pic.png')); await mouse('dblclick', odd.indexOf('alt')); await wait(300);
  check('an image is not a link: double-click opens nothing', t.handedToOS, []);
  check('and right-click on it shows no menu', await rightClick(odd.indexOf('pic.png')), null);
  await mouse('dblclick', odd.indexOf('prog')); await mouse('dblclick', odd.indexOf('abs')); await wait(500);
  check('a link to a program or a file that is not text is not handed to the OS', t.handedToOS, []);
  check('and says so', await text('#status-notice'), 'Link not followed: ls is not a text document');
  check('a file: link gets no Open Link', await rightClick(odd.indexOf('[f]') + 1), null);
  await mouse('dblclick', odd.indexOf('www')); await wait(200);
  check('a www address opens as https', t.handedToOS, ['https://www.bare.example']);
  await mouse('dblclick', odd.indexOf('def.example')); await wait(200);
  check('double-click on the address of a link definition opens nothing', t.handedToOS.length, 1);
  check('right-click on it offers Open Link', await rightClick(odd.indexOf('def.example')), ['Open Link']);
  await mouse('dblclick', odd.length - 2, 14); await wait(200);
  check('double-click in the space after a line ending in an address opens nothing', t.handedToOS.length, 1);
  await mouse('dblclick', odd.length - 3); await wait(200);
  check('double-click on its last letter opens it', t.handedToOS[1], 'https://last.example');
  await ev(`document.getElementById('mode-rendered').click()`); await wait(300);
  await select(odd.length); await wait(400);
  t.handedToOS.length = 0;
  await ev(`(() => { const el = document.querySelectorAll('.cm-content .lm-image')[1], b = el.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, button: 0 }; el.dispatchEvent(new MouseEvent('mousedown', { ...o, detail: 1 })); (document.elementFromPoint(o.clientX, o.clientY) || document.body).dispatchEvent(new MouseEvent('dblclick', { ...o, detail: 2 })); })()`); await wait(300);
  check('double-click on an image inside a link opens the link', t.handedToOS, ['https://badge.example']);
  await setDoc('', 0); await wait(300);

  const latin = `${files}/latin.txt`; fs.writeFileSync(latin, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  await open(latin);
  check('a file that is not UTF-8 is not opened in the editor', [await text('#status-file'), await text('#status-notice')], [links, 'Not opened: latin.txt is not UTF-8 text']);

  fs.writeFileSync(`${files}/sub/made-by-agent.md`, 'x');
  await ev(`window.dispatchEvent(new Event('focus'))`); await wait(400);
  check('a file created in the background shows in the sidebar on focus', await ev(`[...document.querySelectorAll('#file-list .name')].some((n) => n.textContent === 'made-by-agent.md')`), true);

  // ---- The search box above the file tree
  {
    const folder = await ev(`document.getElementById('folder-name').title`);
    fs.mkdirSync(`${folder}/zz/inner`, { recursive: true });
    fs.mkdirSync(`${folder}/node_modules/pkg`, { recursive: true });
    fs.writeFileSync(`${folder}/zz/inner/quarterly plan.md`, '# Plan\n');
    fs.writeFileSync(`${folder}/zz/plan notes.txt`, 'n\n');
    fs.writeFileSync(`${folder}/node_modules/pkg/plan.md`, 'x\n');
    const typeIn = async (q) => { await ev(`(() => { const b = document.getElementById('file-filter'); b.focus(); b.value = ${JSON.stringify(q)}; b.dispatchEvent(new Event('input', { bubbles: true })); })()`); await wait(400); };
    const key = (k) => ev(`document.getElementById('file-filter').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }))`);
    const rows = () => ev(`[...document.querySelectorAll('#file-list li.match')].map((li) => li.querySelector('.name').textContent + '|' + (li.querySelector('.where') ? li.querySelector('.where').textContent : ''))`);
    const treeBefore = await ev(`document.querySelectorAll('#file-list li.dir').length`);
    await typeIn('plan');
    check('the search box finds files in folders that were never expanded, best name first', await rows(), ['plan notes.txt|zz', 'quarterly plan.md|zz/inner']);
    check('and the tree is replaced by the matches', await ev(`document.querySelectorAll('#file-list li.dir').length`), 0);
    await typeIn('INNER  plan');
    check('every word has to be in the path, in any case', await rows(), ['quarterly plan.md|zz/inner']);
    await typeIn('no such file anywhere');
    check('nothing found says so', await text('#file-list li.note'), 'No file matches');
    await typeIn('plan'); await wait(300);
    check('what is typed is saved with the window', JSON.parse(disk(`${t.userData}/state.json`)).windows[0].filter, 'plan');
    await key('ArrowDown');
    check('the down arrow moves to the next match', await text('#file-list li.match.sel .name'), 'quarterly plan.md');
    await key('Enter'); await wait(600);
    check('Enter opens the chosen match', await text('#status-file'), `${folder}/zz/inner/quarterly plan.md`);
    check('the matches stay after opening one, with the open file marked', [await rows(), await text('#file-list li.active .name')], [['plan notes.txt|zz', 'quarterly plan.md|zz/inner'], 'quarterly plan.md']);
    fs.writeFileSync(`${folder}/zz/plan b.md`, 'x\n');
    await ev(`window.dispatchEvent(new Event('focus'))`); await wait(500);
    check('a file made in the background joins the matches on focus', (await rows())[0], 'plan b.md|zz');
    await ev(`document.getElementById('file-filter').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true }))`); await wait(300);
    check('an Enter that belongs to an input method does not open a file', await text('#status-file'), `${folder}/zz/inner/quarterly plan.md`);
    fs.writeFileSync(`${folder}/zz/cafe\u0301 list.md`, 'x\n');
    await ev(`window.dispatchEvent(new Event('focus'))`); await wait(500);
    await typeIn('caf\u00e9');
    check('an accented name stored as letter + accent is found', (await rows()).length, 1);
    await key('Escape'); await wait(300);
    fs.writeFileSync(`${folder}/zz/plan c.md`, 'x\n');
    await typeIn('plan c');
    check('a search started from an empty box reads the folder again', await rows(), ['plan c.md|zz']);
    await key('Escape'); await wait(300);
    check('Escape empties the box, brings the tree back and returns to the text', [await ev(`document.getElementById('file-filter').value`), await ev(`document.querySelectorAll('#file-list li.dir').length`) >= treeBefore, await ev(`literalView.dom.contains(document.activeElement)`)], ['', true, true]);
    await ev(`document.getElementById('sidebar-collapse').click()`);
    await menu('find-file'); await wait(200);
    check('Find File in Folder shows the sidebar and puts the cursor in the box', await ev(`!document.getElementById('sidebar').classList.contains('hidden') && document.activeElement.id === 'file-filter'`), true);
    await typeIn('plan');
    await menu('rename'); await wait(400);
    check('Rename while searching goes back to the tree, where the name is edited', [await ev(`document.getElementById('file-filter').value`), await ev(`(document.querySelector('#file-list input.rename') || {}).value`)], ['', 'quarterly plan.md']);
    await ev(`document.querySelector('#file-list input.rename').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await wait(200);
    await open(links); await wait(300);
  }

  await ev(`document.getElementById('sidebar-collapse').click()`);
  await menu('rename'); await wait(300);
  check('File > Rename shows the sidebar it edits in', await ev(`!document.getElementById('sidebar').classList.contains('hidden') && !!document.querySelector('#file-list input.rename')`), true);
  await ev(`document.querySelector('#file-list input.rename').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await wait(200);

  // ---- A click after a line that ends in a link
  const headNow = () => ev(`literalView.state.selection.main.head`);
  const pastEnd = async (pos) => { const p = await pointOf(pos); return { x: p.x + 60, y: p.y }; };
  const ENDS = 'see [text](http://a.example)\n\nnext line\n\n**[bold](http://b.example)**\n\n[mid](http://c.example) and more\n\nplain **bold**';
  const resetEnds = async () => { await setDoc(ENDS, ENDS.indexOf('next')); await wait(300); };
  await resetEnds(); await press(await pastEnd(ENDS.indexOf('text') + 4), 1);
  check('a click after a line that ends in a link puts the cursor after its )', await headNow(), ENDS.indexOf('\n'));
  await ev(`literalView.contentDOM.focus(); document.execCommand('insertText', false, '!')`); await wait(100);
  check('so that typing goes after the link', (await doc()).startsWith('see [text](http://a.example)!\n'), true);
  await resetEnds(); await press(await pointOf(ENDS.indexOf('text') + 3), 1);
  check('a click on the link\'s last letter is still in the text', await headNow() <= ENDS.indexOf('text') + 4, true);
  await resetEnds(); await press(await pastEnd(ENDS.indexOf('bold]') + 4), 1);
  check('with closing ** after the link, the cursor is still after the )', await headNow(), ENDS.indexOf('**\n\n[mid'));
  await resetEnds(); await press(await pointOf(ENDS.indexOf(' and more')), 1);
  check('a link with text after it is left alone', (await headNow()) - ENDS.indexOf('[mid') >= 23, true);
  await resetEnds(); await press(await pastEnd(ENDS.length), 1);
  check('a line that ends in bold is as before', await headNow(), ENDS.length - 2);

  const ENDS2 = 'see [**bold**](http://a.example)\n\nparking\n\nsee [![alt](http://a.example/i.png)](http://b.example)\n\nabc see [text](http://c.example)\n\nsee this[^1]\n\n[^1]: note';
  const reset2 = async () => { await setDoc(ENDS2, ENDS2.indexOf('parking')); await wait(300); };
  const lineEnd = (word) => ENDS2.indexOf('\n', ENDS2.indexOf(word));
  await reset2(); await press(await pastEnd(ENDS2.indexOf('bold') + 4), 1);
  check('also when the link\'s text ends in hidden markup', await headNow(), lineEnd('bold'));
  await reset2(); { const p = await pastEnd(ENDS2.indexOf('bold') + 4); await press({ x: p.x, y: p.y - 11 }, 1); }
  check('and at the top edge of the line', await headNow(), lineEnd('bold'));
  await reset2(); await press(await pastEnd(ENDS2.indexOf('this') + 4), 1);
  check('a footnote number at the end of a line is the same', await headNow(), lineEnd('this'));
  await setDoc(ENDS2, 0); await wait(300);
  { const p = await pastEnd(ENDS2.indexOf('text]') + 4); for (const type of ['mouseDown', 'mouseUp']) t.win.webContents.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers: ['shift'] }); await wait(250); }
  check('a shift-click there selects to the end of the link', await ev(`[literalView.state.selection.main.from, literalView.state.selection.main.to]`), [0, lineEnd('text]')]);
  await reset2(); { const p = await pastEnd(ENDS2.indexOf('text]') + 4); await press(p, 1); await press(p, 2); }
  check('a double-click there does not select the hidden brackets', await ev(`(() => { const m = literalView.state.selection.main; return literalView.state.sliceDoc(m.from, m.to); })()`).then((x) => /^\]\($/.test(x)), false);
  await setDoc(ENDS2, ENDS2.indexOf('text]') + 1); await wait(300); await press(await pointOf(ENDS2.indexOf('c.example') + 2), 1);
  check('a click on an address that is showing is a click on the address', await headNow() < lineEnd('text]') - 3, true);
  await ev(`document.getElementById('mode-raw').click()`); await wait(300);
  await reset2(); await press(await pointOf(ENDS2.indexOf('c.example') + 2), 1);
  check('as it is in Raw', await headNow() < lineEnd('text]') - 3, true);
  await ev(`document.getElementById('mode-rendered').click()`); await wait(300);
  // ---- Conflicts with another program
  const conflict = async (answer) => {
    const f = `${files}/conflict.md`; fs.writeFileSync(f, 'one\ntwo\nthree\n');
    await open(`${files}/sub/links.md`); await open(f);
    await typeLine(2, 'two PERSON');
    fs.writeFileSync(f, 'one\ntwo AGENT\nthree\n'); await wait(1100);
    const marked = disk(f);
    fs.writeFileSync(f, answer(marked)); await wait(1100);
    return { f, marked };
  };
  let r = await conflict((m) => m.replace(BLOCK, 'two PERSON\nand AGENT too\n'));
  check('a conflict is written to the file for the other program to see', BLOCK.test(r.marked) && r.marked.includes('two PERSON') && r.marked.includes('two AGENT'), true);
  check('a resolution that keeps the person\'s line is accepted', [await doc(), await dirty()], ['one\ntwo PERSON\nand AGENT too\nthree\n', 'Saved']);
  r = await conflict(() => 'one\ntwo AGENT\nthree\nfour AGENT\n');
  check('an overwrite that drops the person\'s line leaves it in the window', [(await doc()).includes('two PERSON'), BLOCK.test(await doc()), await dirty()], [true, true, 'Unsaved changes']);
  check('and is not written back to the file', disk(r.f), 'one\ntwo AGENT\nthree\nfour AGENT\n');
  t.answers.message = 0;

  // ---- The folder of the open file disappears
  const gone = `${files}/gone`; fs.mkdirSync(gone); fs.writeFileSync(`${gone}/g.md`, 'g\n');
  await open(`${gone}/g.md`);
  fs.rmSync(gone, { recursive: true, force: true }); await wait(600);
  check('deleting the open file\'s folder does not bring the app down', await doc(), 'g\n');
};
