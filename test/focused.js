'use strict';
// Checks that need the app in front: real key presses arriving through macOS and the menu, and
// real mouse clicks. Run with `npm run test:focused`. It shows a window and takes the keyboard
// for about half a minute, so it is not part of `npm test`.
module.exports = async (t) => {
  const { ev, wait, doc, setDoc, click, check, fs, files, disk, open, win } = t;
  // Real key presses need macOS's permission (System Settings > Privacy & Security >
  // Accessibility, for the app this is run from). Without it the shortcuts are checked one step
  // short of the keyboard: the menu item that owns the accelerator is chosen, and characters are
  // typed straight into the window.
  let real = true;
  const key = async (k, mods = []) => {
    if (real) {
      try { return await t.key(k, mods); }
      catch (e) {
        // Refused by macOS, or another app is in front (a key is never sent to another app).
        if (!/not allowed|not frontmost/.test(e.message)) throw e;
        real = false;
        console.log(`note  real key presses are not possible (${/not allowed/.test(e.message) ? 'macOS has not given permission' : 'another app is in front'}); choosing the menu items by accelerator instead`);
      }
    }
    if (!mods.length) { win.webContents.sendInputEvent({ type: 'char', keyCode: k }); return wait(150); }
    return t.accel(`${mods.includes('shift') ? 'Shift+' : ''}${mods.includes('option') ? 'Alt+' : ''}CmdOrCtrl+${k.toUpperCase()}`);
  };
  const sel = () => ev(`(() => { const m = literalView.state.selection.main; return [m.from, m.to]; })()`);
  const has = (selector) => ev(`!!document.querySelector(${JSON.stringify(selector)})`);
  const hidden = (id) => ev(`document.getElementById(${JSON.stringify(id)}).classList.contains('hidden')`);

  const file = `${files}/keys.md`; fs.writeFileSync(file, 'start\n');
  await open(file);
  await ev('literalView.focus()');
  // Not a check: macOS may decline to bring the window forward while another app is in use.
  // Real key presses are only ever sent when it is in front (see `key` in harness.js).
  console.log(`note  the window ${(await ev('document.hasFocus() && literalView.hasFocus')) ? 'has' : 'does not have'} the keyboard focus`);

  // ---- Format menu shortcuts, pressed for real
  await setDoc('see docs here', 4, 8); await key('k', ['command']);
  check('Cmd-K', [await doc(), await sel()], ['see [docs]() here', [11, 11]]);
  await setDoc('a word b', 2, 6); await key('b', ['command']);
  check('Cmd-B', await doc(), 'a **word** b');
  await setDoc('a word b', 2, 6); await key('i', ['command']);
  check('Cmd-I', await doc(), 'a _word_ b');
  await setDoc('a word b', 2, 6); await key('e', ['command']);
  check('Cmd-E', await doc(), 'a `word` b');
  await setDoc('a word b', 2, 6); await key('x', ['command', 'shift']);
  check('Shift-Cmd-X', await doc(), 'a ~~word~~ b');
  await setDoc('item', 2); await key('7', ['command', 'shift']);
  check('Shift-Cmd-7', await doc(), '1. item');
  await setDoc('item', 2); await key('8', ['command', 'shift']);
  check('Shift-Cmd-8', await doc(), '- item');
  await setDoc('item', 2); await key('9', ['command', 'shift']);
  check('Shift-Cmd-9', await doc(), '- [ ] item');
  await setDoc('Title', 2); await key('2', ['command', 'option']);
  check('Option-Cmd-2', await doc(), '## Title');
  await key('0', ['command', 'option']);
  check('Option-Cmd-0', await doc(), 'Title');
  await setDoc('line', 2); await key(']', ['command']);
  check('Cmd-]', await doc(), '  line');
  await key('z', ['command']);
  check('Cmd-Z', await doc(), 'line');
  await key('z', ['command', 'shift']);
  check('Shift-Cmd-Z', await doc(), '  line');
  await key('[', ['command']);
  check('Cmd-[', await doc(), 'line');

  // ---- View menu shortcuts (the first two never worked before the editor's own bindings were removed)
  const gutter = await has('.cm-lineNumbers');
  await key('l', ['command', 'shift']);
  check('Shift-Cmd-L switches line numbers', await has('.cm-lineNumbers'), !gutter);
  await key('l', ['command', 'shift']);
  const outline = await hidden('outline');
  await key('\\', ['command', 'shift']);
  check('Shift-Cmd-\\ shows or hides the outline', await hidden('outline'), !outline);
  await key('\\', ['command', 'shift']);
  const sidebar = await hidden('sidebar');
  await key('\\', ['command']);
  check('Cmd-\\ shows or hides the files sidebar', await hidden('sidebar'), !sidebar);
  await key('\\', ['command']);
  await key('/', ['command']);
  check('Cmd-/ switches to Raw', await ev(`literalView.dom.classList.contains('raw-mode')`), true);
  await key('/', ['command']);
  await key('f', ['command']);
  check('Cmd-F opens Find', await has('.cm-search'), true);
  await key('f', ['command']);
  check('Cmd-F again closes it', await has('.cm-search'), false);
  await ev('literalView.focus()');

  // ---- Real typing
  await setDoc('say hello now', 4, 9); await key('(');
  check('( typed over a selection wraps it', await doc(), 'say (hello) now');
  await setDoc('para\n- b\nmore', 0, 5); await wait(200); await key('x');
  check('typing over a selection that ends at a bullet keeps the bullet', await doc(), 'x- b\nmore');
  await setDoc('say hello now', 4, 9); for (const ch of '"bye"') await key(ch);
  check('retyping a quoted phrase does not double the quote', await doc(), 'say "bye" now');
  await setDoc('one two', 7); await key('s', ['command']); await wait(300);
  check('Cmd-S saves', disk(file), 'one two');

  // ---- Real mouse
  await setDoc('# First\n\ntext\n\n## Second\n\nmore\n', 0); await wait(400);
  await click('#outline-list li:nth-child(2)');
  check('clicking an outline heading puts the cursor at the start of its text', (await sel())[0], 18);
  await setDoc('- [ ] task\n\nend', 15); await wait(300);
  await click('.cm-content .lm-check');
  check('clicking a checkbox ticks it', await doc(), '- [x] task\n\nend');
  await setDoc('alpha beta gamma\n\nend', 21); await wait(300);
  await ev(`(() => { const r = document.createRange(); const n = literalView.domAtPos(8); r.setStart(n.node, n.offset); r.setEnd(n.node, n.offset + 1); const b = r.getBoundingClientRect(); const m = document.createElement('i'); m.id = 'probe-word'; m.style.cssText = 'position:fixed;left:' + b.left + 'px;top:' + b.top + 'px;width:' + b.width + 'px;height:' + b.height + 'px;pointer-events:none'; document.body.appendChild(m); })()`);
  await click('#probe-word', { clickCount: 1 }); await click('#probe-word', { clickCount: 2 });
  check('double-click selects a word', await sel(), [6, 10]);
  await key('*');
  check('and * wraps it', await doc(), 'alpha *beta* gamma\n\nend');
  await ev(`document.getElementById('probe-word').remove()`);

  fs.writeFileSync(`${files}/target.md`, '# Target\n');
  await setDoc('go [there][t] now\n\n[t]: target.md\n\nend', 37); await wait(400);
  await key('s', ['command']); await wait(300);
  await click('.cm-content .lm-link', { modifiers: ['meta'] }); await wait(600);
  check('Cmd-click on a reference link opens its target', await t.text('#status-file'), `${files}/target.md`);
};
