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
  await ev(`document.querySelectorAll('.cm-content .lm-link')[1].dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`); await wait(300);
  check('a file: link is not handed to the OS', t.handedToOS.length, 0);
  await ev(`document.querySelectorAll('.cm-content .lm-link')[0].dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`); await wait(700);
  check('a relative link opens that file here', await text('#status-file'), `${files}/sub/deep/other file.md`);

  const latin = `${files}/latin.txt`; fs.writeFileSync(latin, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  await open(latin);
  check('a file that is not UTF-8 is not opened in the editor', [await text('#status-file'), await text('#status-notice')], [`${files}/sub/deep/other file.md`, 'Not opened: latin.txt is not UTF-8 text']);

  fs.writeFileSync(`${files}/sub/made-by-agent.md`, 'x');
  await ev(`window.dispatchEvent(new Event('focus'))`); await wait(400);
  check('a file created in the background shows in the sidebar on focus', await ev(`[...document.querySelectorAll('#file-list .name')].some((n) => n.textContent === 'made-by-agent.md')`), true);

  await ev(`document.getElementById('sidebar-collapse').click()`);
  await menu('rename'); await wait(300);
  check('File > Rename shows the sidebar it edits in', await ev(`!document.getElementById('sidebar').classList.contains('hidden') && !!document.querySelector('#file-list input.rename')`), true);
  await ev(`document.querySelector('#file-list input.rename').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await wait(200);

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
