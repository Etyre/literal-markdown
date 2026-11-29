'use strict';
// End-to-end tests: runs the real main.js and renderer in a hidden window with its own
// user-data folder (so the installed app's state.json is never touched, and Literal can stay
// open), drives the editor, and checks what ends up in the document and on disk.
// Run with `npm test`. The checks themselves are in test/scenarios.js.
const { app, dialog, shell } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'literal-test-'));
const userData = path.join(tmp, 'user-data'), files = path.join(tmp, 'files');
fs.mkdirSync(files);
fs.mkdirSync(userData);
// A window saved on a display that does not exist, to check it is brought back on screen.
fs.writeFileSync(path.join(userData, 'state.json'), JSON.stringify({ windows: [{ bounds: { x: 90000, y: 90000, width: 1100, height: 760 } }] }));
app.setPath('userData', userData);
// main.js keeps a window hidden when it sees --screenshot, and quits 1.5 s later: we want the
// first and not the second.
process.argv.push(`--screenshot=${path.join(tmp, 'shot.png')}`);
app.quit = () => {};
// Nothing may put a dialog on the screen: a modal one would hang the run.
const answers = { save: null, message: 1 };
dialog.showSaveDialog = async () => (answers.save ? { canceled: false, filePath: answers.save } : { canceled: true });
dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
dialog.showMessageBoxSync = () => answers.message;
const handedToOS = [];
shell.openPath = async (p) => { handedToOS.push(p); return ''; };
shell.openExternal = async (u) => { handedToOS.push(u); };

const problems = [];
process.on('uncaughtException', (e) => problems.push(`main process exception: ${e.message}`));
let started = false;
// Nothing of a test run may appear on screen. The window has to be "shown" for the page to lay
// out and run its timers, so it is shown fully transparent, ignores the mouse, and the app
// keeps out of the Dock. It never needs to be in front of anything.
if (app.dock) app.dock.hide();
app.on('browser-window-created', (_e, win) => {
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.setHasShadow(false);
  // A window that is hidden or covered has its timers slowed to one a second, which made checks
  // that wait on the editor's own short timers (the outline's 150 ms) fail now and then.
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('console-message', (e) => { const m = e.message || ''; if (/plugin crashed|Uncaught/.test(m)) problems.push(`page: ${m.slice(0, 200)}`); });
  win.webContents.on('did-finish-load', async () => {
    if (started) return;
    started = true;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const ev = (js) => win.webContents.executeJavaScript(js);
    let failed = 0, passed = 0;
    const t = {
      win, ev, wait, fs, path, files, userData, answers, handedToOS,
      doc: () => ev('literalView.state.doc.toString()'),
      setDoc: (text, anchor = 0, head = anchor) => ev(`(() => { const v = literalView; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: ${JSON.stringify(text)} }, selection: { anchor: ${anchor}, head: ${head} } }); })()`),
      typeLine: (line, text) => ev(`(() => { const v = literalView, l = v.state.doc.line(${line}); v.dispatch({ changes: { from: l.from, to: l.to, insert: ${JSON.stringify(text)} }, userEvent: 'input.type' }); })()`),
      select: (a, h = a) => ev(`literalView.dispatch({ selection: { anchor: ${a}, head: ${h} } })`),
      menu: async (cmd) => { win.webContents.send('menu', cmd); await wait(200); },
      open: async (file) => { win.webContents.send('open-path', file); await wait(700); },
      text: (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent`),
      disk: (file) => fs.readFileSync(file, 'utf8'),
      check: (label, actual, expected) => {
        const ok = JSON.stringify(actual) === JSON.stringify(expected);
        if (ok) passed++; else failed++;
        console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `\n        got      ${JSON.stringify(actual)}\n        expected ${JSON.stringify(expected)}`}`);
      },
    };
    await wait(900);
    // LITERAL_SCENARIO=/path/to/file.js runs that file instead, for trying things out.
    try { await require(process.env.LITERAL_SCENARIO || './scenarios.js')(t); }
    catch (e) { problems.push(`scenario stopped: ${e.stack}`); }
    for (const p of problems) console.log(`FAIL  ${p}`);
    console.log(`${passed} passed, ${failed + problems.length} failed`);
    fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(failed + problems.length ? 1 : 0);
  });
});
require('../main.js');
