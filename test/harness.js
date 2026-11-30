'use strict';
// End-to-end tests: runs the real main.js and renderer in a hidden window with its own
// user-data folder (so the installed app's state.json is never touched, and Literal can stay
// open), drives the editor, and checks what ends up in the document and on disk.
// Run with `npm test`. The checks themselves are in test/scenarios.js.
const { app, dialog, shell, Menu } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');

// LITERAL_KEEP=/some/dir uses that folder and leaves it behind, for a check made after the app has gone (test/quit-check.js).
const tmp = process.env.LITERAL_KEEP || fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'literal-test-'));
const userData = path.join(tmp, 'user-data'), files = path.join(tmp, 'files');
fs.mkdirSync(files, { recursive: true });
fs.mkdirSync(userData, { recursive: true });
// A window saved on a display that does not exist, to check it is brought back on screen.
// (test/quit-check.js puts its own state files there first, to test what a launch makes of them.)
if (!fs.existsSync(path.join(userData, 'state.json'))) fs.writeFileSync(path.join(userData, 'state.json'), JSON.stringify({ windows: [{ bounds: { x: 90000, y: 90000, width: 1100, height: 760 } }] }));
app.setPath('userData', userData);
// main.js keeps a window hidden when it sees --screenshot, and quits 1.5 s later: we want the
// first and not the second.
process.argv.push(`--screenshot=${path.join(tmp, 'shot.png')}`);
// (Unless a scenario asks to quit for real: see t.quitForReal.)
const realQuit = app.quit.bind(app);
let quitAllowed = false;
app.quit = () => { if (quitAllowed) realQuit(); };
// Nothing may put a dialog on the screen: a modal one would hang the run.
const answers = { save: null, message: 1 };
dialog.showSaveDialog = async () => (answers.save ? { canceled: false, filePath: answers.save } : { canceled: true });
dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
// answers.delay makes the prompt take that many milliseconds, as a person would: the real one
// blocks the main process while it is up, and what happens around a quit depends on that.
dialog.showMessageBoxSync = () => { if (answers.delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, answers.delay); return answers.message; };
// With LITERAL_KEEP, every write of the window list is logged beside it, to see what a quit wrote and when.
if (process.env.LITERAL_KEEP) {
  // (The app writes a temporary file and renames it over state.json.)
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(to).endsWith('state.json')) { try { fs.appendFileSync(path.join(tmp, 'writes.log'), `${JSON.parse(fs.readFileSync(from, 'utf8')).windows.map((w) => path.basename(w.file || 'untitled')).join(',')}\n`); } catch {} }
    return rename(from, to);
  };
}
const handedToOS = [];
// A right-click menu is recorded instead of shown: a real one would appear on screen and wait.
const popups = [];
Menu.prototype.popup = function () { popups.push(this); };
shell.openPath = async (p) => { handedToOS.push(p); return ''; };
shell.openExternal = async (u) => { handedToOS.push(u); };

const problems = [];
process.on('uncaughtException', (e) => problems.push(`main process exception: ${e.message}`));
let started = false;
// Nothing of a test run may appear on screen. The window has to be "shown" for the page to lay
// out and run its timers, so it is shown fully transparent, ignores the mouse, and the app
// keeps out of the Dock. It never needs to be in front of anything.
// The exception is LITERAL_FOCUSED=1 (`npm run test:focused`): real key presses only reach an
// app that is in front, so that run shows the window, takes the keyboard for about half a
// minute, and must not be started while someone is typing.
const FOCUSED = process.env.LITERAL_FOCUSED === '1';
// The app brings a window forward before asking about its unsaved changes. Here that would make
// an invisible window the one the keyboard types into: whatever the person at the machine typed
// next went into the test's document (it once failed a check with "en" in a saved file).
if (!FOCUSED) { const { BrowserWindow } = require('electron'); BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive; BrowserWindow.prototype.focus = () => {}; }
if (app.dock && !FOCUSED) app.dock.hide();
app.on('browser-window-created', (_e, win) => {
  if (!FOCUSED) {
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.setHasShadow(false);
  }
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
      win, ev, wait, fs, path, files, userData, answers, handedToOS, popups,
      quitForReal: () => { quitAllowed = true; realQuit(); },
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
    // A real key press, through macOS, so it takes the same road as the keyboard: the menu's
    // accelerators included. Sent only while this app is the frontmost one; if something else
    // has come to the front the key is not sent and the run stops, rather than type into it.
    const KEY_CODES = { '1': 18, '2': 19, '3': 20, '0': 29, '7': 26, '8': 28, '9': 25, '\\': 42, ']': 30, '[': 33, '/': 44 };
    t.key = async (key, mods = []) => {
      const using = mods.length ? ` using {${mods.map((m) => `${m} down`).join(', ')}}` : '';
      const press = key in KEY_CODES ? `key code ${KEY_CODES[key]}${using}` : `keystroke ${JSON.stringify(key)}${using}`;
      const script = `tell application "System Events"\nif (unix id of first process whose frontmost is true) is ${process.pid} then\n${press}\nreturn "sent"\nend if\nreturn "not frontmost: " & (name of first process whose frontmost is true)\nend tell`;
      const out = await new Promise((resolve) => require('child_process').execFile('osascript', ['-e', script], (err, stdout, stderr) => resolve(err ? `error: ${stderr.trim()}` : stdout.trim())));
      if (out !== 'sent') throw new Error(`key ${mods.join('+')}+${key} was not sent (${out})`);
      await wait(350);
    };
    // The menu item that owns an accelerator, chosen as if from the menu. This is what a key press
    // comes down to once macOS has matched it, for when real key presses are not permitted.
    t.accel = async (accelerator) => {
      const find = (items) => { for (const it of items) { if (it.accelerator === accelerator) return it; const sub = it.submenu && find(it.submenu.items); if (sub) return sub; } return null; };
      const item = find(Menu.getApplicationMenu().items);
      if (!item) throw new Error(`no menu item has the accelerator ${accelerator}`);
      item.click(undefined, win, win.webContents);
      await wait(300);
    };
    // A real mouse click at the middle of the first element matching the selector.
    t.click = async (selector, { modifiers = [], clickCount = 1 } = {}) => {
      const r = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
      if (!r) throw new Error(`nothing matches ${selector}`);
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: r.x, y: r.y, button: 'left', clickCount, modifiers });
      await wait(300);
    };
    if (FOCUSED) { win.show(); win.focus(); app.focus({ steal: true }); }
    await wait(900);
    // LITERAL_SCENARIO=/path/to/file.js runs that file instead, for trying things out.
    try { await require(process.env.LITERAL_SCENARIO || (FOCUSED ? './focused.js' : './scenarios.js'))(t); }
    catch (e) { problems.push(`scenario stopped: ${e.stack}`); }
    for (const p of problems) console.log(`FAIL  ${p}`);
    console.log(`${passed} passed, ${failed + problems.length} failed`);
    if (!process.env.LITERAL_KEEP) fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(failed + problems.length ? 1 : 0);
  });
});
require('../main.js');
