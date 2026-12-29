'use strict';
// Literal: the Electron main process of a WYSIWYG Markdown editor that never hides or rewrites
// a line (the editor itself is src/renderer.js). This file owns windows, the menu, file I/O,
// dialogs and file watching, and remembers every open window across launches.
//
// Config/state: ~/Library/Application Support/literal-markdown/state.json (windows, files,
// folders, sidebar, Rendered/Raw). The Find-panel draft is in the renderer's localStorage under
// the same folder. There is no log file: this is a foreground app, errors show in the window
// or in View > Toggle Developer Tools. The installed copy is /Applications/Literal.app.
const { app, BrowserWindow, BaseWindow, Menu, dialog, ipcMain, shell, screen, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');

// Which desktop (Space) each window is on, through macOS window restoration: see
// native/spaces.mm. Without the module (not built, or not macOS) windows open on the current
// desktop, as they always did. LITERAL_SPACES_MODULE lets a test load the build that can also
// see and move a window's desktop.
let spaces = null;
if (process.platform === 'darwin') {
  try { spaces = require(process.env.LITERAL_SPACES_MODULE || './native/spaces.node'); spaces.enable(); } catch { spaces = null; }
}
// Ask each window on screen for its restorable state, which is opaque and carries its
// desktop. A hidden or minimised window keeps what it last gave.
function noteSpaces() {
  if (!spaces) return;
  for (const [win, rec] of windows) {
    if (win.isDestroyed() || !win.isVisible()) continue;
    try { const data = spaces.encode(win.getNativeWindowHandle()); if (data) rec.state.space = data.toString('base64'); } catch {}
  }
}

// The development build (`npm start`) keeps its own state: sharing the installed app's folder
// meant a dev run restored all of its windows and overwrote its window list on quitting.
if (!app.isPackaged && app.getPath('userData') === path.join(app.getPath('appData'), app.getName())) {
  app.setPath('userData', path.join(app.getPath('appData'), 'literal-markdown-dev'));
}
// One running copy per state folder. A second one would restore the same windows and, on
// quitting last, write the list without whatever the first had opened since. It hands its
// file to the first and leaves before touching anything.
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.exit(0);
app.on('second-instance', (_e, argv, cwd) => {
  // Chromium adds switches of its own after argv[0], so positions cannot be counted on: of the
  // arguments that are not switches, an unpackaged run's first is the app's own path.
  const rest = argv.slice(1).filter((a) => !a.startsWith('-'));
  const arg = app.isPackaged ? rest[0] : rest[1];
  if (arg) openPath(path.resolve(cwd, arg));
  const w = focusedWindow();
  if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
});

// Every window is an independent document: its own file, folder tree, dirty flag and
// file watcher. `windows` maps each BrowserWindow to that record. The saved state lists
// every open window so all of them come back on the next launch.
const windows = new Map();   // BrowserWindow -> { state, dirty, watcher, closeAfterSave, quitAfterClose }
let globalRaw = false;       // Rendered / Raw is one preference shared by all windows
let globalLineNumbers = false;   // View > Line Numbers, shared by every window
let globalSpell = true;      // Check Spelling, likewise shared; macOS's own spellchecker does the work
let quitting = false;
let pendingOpenPaths = [];   // files macOS asked us to open before the app was ready

const recOf = (sender) => windows.get(BrowserWindow.fromWebContents(sender));
const winOf = (sender) => BrowserWindow.fromWebContents(sender);
const focusedWindow = () => BrowserWindow.getFocusedWindow() || [...windows.keys()][0] || null;

// ---------- persisted state ----------
// The window list is the one thing here that cannot be rebuilt, so the file is never left
// half-written: it is written beside itself and renamed into place, and the copy it replaces
// is kept as state.json.bak. A file that does not parse is not treated as "no windows" (the
// next save would then make that true): the backup is used, and the bad file is moved aside.
const statePath = () => path.join(app.getPath('userData'), 'state.json');
function loadState(atLaunch = false) {
  let st = null;
  for (const file of [statePath(), `${statePath()}.bak`]) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }   // not there: a first launch
    try {
      st = JSON.parse(text);
      if (st && typeof st === 'object') {
        // What this launch started from, kept until the next launch: the .bak is only one write
        // behind, so it cannot give back a list that was already wrong when it was saved.
        if (atLaunch) { try { fs.writeFileSync(`${statePath()}.launch`, text); } catch {} }
        break;
      }
      st = null;
    } catch {}
    console.error(`${file} could not be read as state; it is kept as a .corrupt file`);
    try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch {}
  }
  st = st || {};
  // Older versions saved a single window at the top level.
  if (!Array.isArray(st.windows)) {
    const { file, folder, expanded, sidebarHidden } = st;
    st.windows = file || folder ? [{ file, folder, expanded, sidebarHidden }] : [];
  }
  st.windows = st.windows.filter((w) => w && typeof w === 'object');
  return st;
}
let persistTimer = null;
// The windows as they were when a quit began. A quit closes windows one at a time, and an
// unsaved one stops to ask; while it waits, the others go on closing. Anything saved in that
// stretch would list only the windows still open, so until the quit finishes or is called off
// this list is the only one written. (Without it, quitting with two unsaved windows reopened
// just one window next time.)
let quitStates = null;
let quitResuming = false;   // the next before-quit continues the quit that quitStates belongs to
// A quit that neither finished nor was called off must not leave the list frozen for the rest
// of the session: with nothing waiting to resume it, it is over.
function quitPending() { return quitting || quitResuming || confirmingQuit || [...windows.values()].some((r) => r.closeAfterSave && r.quitAfterClose); }
function persist() {
  if (quitStates && !quitPending()) quitStates = null;
  if (quitting || quitStates) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => persistNow(), 200);
}
let lastWritten = null;
function persistNow(states, force = false) {
  clearTimeout(persistTimer);
  noteSpaces();
  const list = states || [...windows.values()].map((r) => r.state);
  // Never write an empty window list: the last window's state is what the next launch restores.
  if (!list.length) return;
  const st = { raw: globalRaw, spell: globalSpell, lineNumbers: globalLineNumbers, recent, windows: list };
  const file = statePath(), tmp = `${file}.tmp`;
  const json = JSON.stringify(st);
  // Switching between windows asks for a write (it is how a move to another desktop gets
  // noticed); most of the time nothing has changed, and the backup should not be churned.
  // Not at a quit, and not if the file is no longer what was written (deleted or cut short
  // by something else): then the write is the repair.
  if (!force && json === lastWritten) { try { if (fs.statSync(file).size === Buffer.byteLength(json)) return; } catch {} }
  try {
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, json); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.copyFileSync(file, `${file}.bak`); } catch {}   // nothing to back up on the first write
    fs.renameSync(tmp, file);
    lastWritten = json;
  } catch (err) { console.error('could not save state.json', err); }
}
// The quit was called off (Cancel, or a save that failed): what is open now is the truth again.
function endQuit() {
  quitDiscard.clear();
  quitResuming = false;
  if (!quitStates) return;
  quitStates = null;
  persist();
}

// Quitting with unsaved windows: every one of them is asked about first, before any window
// closes. Electron's own order is to close windows one by one and stop at the first that
// objects, which meant a Cancel came after the windows in front of it had already gone, and a
// quit that resumed after a Save started over with only the windows that were left.
// The asking goes round until no window is unsaved except those answered Don't Save, so one
// that is typed in while another's Save panel is up is asked about too, still before anything
// closes.
let confirmingQuit = false;
const quitDiscard = new Set();   // records answered Don't Save during this quit
const needsAsking = () => [...windows].find(([w, r]) => r.dirty && !quitDiscard.has(r) && !w.isDestroyed());
function askToSave(win, rec) {
  return dialog.showMessageBoxSync(win, {
    type: 'warning',
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: `${rec.unloaded ? 'Untitled' : path.basename(rec.state.file || 'Untitled')} has unsaved changes.`,
    detail: 'Save before closing?',
  });
}
async function confirmQuit() {
  if (confirmingQuit) return;
  confirmingQuit = true;
  let go = false;
  try {
    for (let next = needsAsking(); next; next = needsAsking()) {
      const [win, rec] = next;
      win.show();
      const choice = askToSave(win, rec);
      if (choice === 2) { quitDiscard.clear(); return; }
      if (choice === 1) { quitDiscard.add(rec); continue; }   // still unsaved if the quit is cancelled further on
      const saved = await new Promise((resolve) => { rec.saveWaiter = resolve; win.webContents.send('menu', 'save'); });
      if (!saved) { quitDiscard.clear(); return; }   // the save was cancelled or failed, or the window went: stay open
    }
    go = true;
  } finally { confirmingQuit = false; }
  if (go) app.quit();
}
// A window that will never report back (closed, or its page crashed) must not leave a quit
// waiting on it for ever: that locked ⌘Q out for the rest of the session.
function giveUpOn(rec) {
  if (rec.saveWaiter) { const done = rec.saveWaiter; rec.saveWaiter = null; done(false); }
  if (rec.closeAfterSave) { rec.closeAfterSave = false; rec.quitAfterClose = false; endQuit(); }
}

// File > Open Recent. Kept here and in state.json, not left to macOS: its own list for the app
// came back with a single entry after a reinstall (2026-11-29). macOS is still told, for the
// Dock menu.
let recent = [];   // files and folders, newest first
function noteRecent(p) {
  if (!p || recent[0] === p) return;
  recent = [p, ...recent.filter((x) => x !== p)].slice(0, 20);
  app.addRecentDocument(p);
  buildMenu();
  persist();
}

// ---------- windows ----------
function createWindow(initial = {}) {
  const state = { file: null, folder: null, expanded: [], sidebarHidden: false, outlineHidden: false, ...initial };
  const b = state.bounds;
  if (b && ![b.width, b.height].every((n) => Number.isFinite(n) && n > 0)) delete state.bounds;   // a damaged entry
  // A new window opens offset from the focused one so it is obviously a second window.
  let bounds = state.bounds;
  if (!bounds) {
    const ref = focusedWindow();
    bounds = ref ? { ...ref.getBounds() } : { width: 1180, height: 820 };
    if (ref) { bounds.x += 28; bounds.y += 28; }
  } else if (bounds.x !== undefined) {
    // Saved on a display that is no longer attached: let macOS place the window instead.
    const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
      bounds.x + bounds.width > a.x + 80 && bounds.x < a.x + a.width - 80 && bounds.y >= a.y - 20 && bounds.y < a.y + a.height - 40);
    if (!onScreen) bounds = { width: bounds.width, height: bounds.height };
  }
  const screenshot = process.argv.find((a) => a.startsWith('--screenshot='));
  const restoring = !!(spaces && typeof state.space === 'string' && state.space);
  const win = new BrowserWindow({
    ...bounds,
    // The screenshot aid shows the window later, without taking focus from whatever is being
    // typed. A window with a desktop to go back to must be told before it is first shown.
    show: !screenshot && !restoring,
    minWidth: 600,
    minHeight: 400,
    title: 'Literal',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const rec = { state, dirty: false, watcher: null, closeAfterSave: false, quitAfterClose: false, pendingOpen: null, restoredFile: state.file };
  windows.set(win, rec);
  if (restoring) {
    try {
      spaces.restore(win.getNativeWindowHandle(), Buffer.from(state.space, 'base64'));
      win.setBounds(bounds);   // the archive has a frame too; ours has been checked against the displays attached now
      if (!screenshot) {
        // Shown without being activated: activating a window on another desktop makes macOS
        // switch to that desktop. One that is on the desktop in view takes the focus as usual,
        // but only a moment later: until the window server has placed the window, macOS
        // reports every window as being on the desktop in view.
        win.showInactive();
        setTimeout(() => {
          if (win.isDestroyed() || BrowserWindow.getFocusedWindow()) return;
          try { if (spaces.onActiveSpace(win.getNativeWindowHandle())) win.focus(); } catch {}
        }, 300);
      }
    } catch (err) { console.error('could not restore a window to its desktop', err); if (!screenshot) win.show(); }
  }
  win.loadFile(path.join(__dirname, 'src', 'index.html'));

  win.webContents.on('did-finish-load', () => {
    if (rec.pendingOpen) { win.webContents.send('open-path', rec.pendingOpen); rec.pendingOpen = null; }
    // Development aid: `electron . file.md --screenshot=out.png` captures the window and quits.
    if (screenshot) {
      win.showInactive();
      setTimeout(async () => {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(screenshot.slice('--screenshot='.length), img.toPNG());
        for (const r of windows.values()) r.dirty = false;
        app.quit();
      }, 1500);
    }
  });

  // Right-click: Open Link on a link, and on a misspelled word the spellchecker's suggestions,
  // then Add to Dictionary. The page knows whether the click was on a link (renderer.js).
  win.webContents.on('context-menu', async (_e, params) => {
    let link = null, inDoc = false, inTable = false;
    try { ({ link, inDoc, inTable } = await win.webContents.executeJavaScript('window.literalContext ? window.literalContext() : { link: null, inDoc: false, inTable: false }')); } catch {}
    if (win.isDestroyed()) return;
    // The commands below are about the place that was clicked: see literalAtClick.
    const atClick = async (name, always) => {
      if (win.isDestroyed()) return;
      try { await win.webContents.executeJavaScript(`window.literalAtClick && window.literalAtClick(${always})`); } catch {}
      if (!win.isDestroyed()) win.webContents.send('menu', name);
    };
    const items = [];
    if (link) items.push({ label: link.startsWith('literal-footnote-back:') ? 'Back to the Text' : link.startsWith('literal-footnote:') ? 'Go to Footnote' : 'Open Link', click: () => { if (!win.isDestroyed()) win.webContents.send('follow-link', link); } });
    if (params.misspelledWord) {
      if (items.length) items.push({ type: 'separator' });
      if (params.dictionarySuggestions.length) for (const s of params.dictionarySuggestions) items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
      else items.push({ label: 'No Guesses Found', enabled: false });
      items.push({ type: 'separator' }, { label: 'Add to Dictionary', click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
    }
    // The footnote goes at the cursor, which the right-click has just put where it was made
    // (after the word, if it selected one). On a footnote the menu already has the way to
    // its other end, and the command would only do the same.
    if (inDoc && !(link && link.startsWith('literal-footnote'))) {
      if (items.length) items.push({ type: 'separator' });
      items.push({ label: 'Insert Footnote', click: () => atClick('footnote', false) });
    }
    // Tables: in one, the commands that change it (they act on the cell the cursor is in,
    // which the right-click has just put there); elsewhere, the way to start one.
    if (inDoc) {
      const cmd = (label, name) => ({ label, click: () => atClick(name, inTable) });
      if (inTable) items.push({ type: 'separator' }, cmd('Add Row Above', 'table-row-above'), cmd('Add Row Below', 'table-row-below'), cmd('Add Column Left', 'table-col-left'), cmd('Add Column Right', 'table-col-right'), { type: 'separator' }, cmd('Delete Row', 'table-delete-row'), cmd('Delete Column', 'table-delete-col'));
      else items.push(cmd('Insert Table', 'table-insert'));
    }
    // At the click, not wherever the pointer has drifted to while the page was asked.
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win, x: params.x, y: params.y });
  });

  // Links in the editor open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());   // the window only ever shows the editor

  let boundsTimer = null;
  const saveBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => { if (!win.isDestroyed()) { rec.state.bounds = win.getBounds(); persist(); } }, 300);
  };
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  // Dragging a window to another desktop fires no event of its own, but it does change which
  // window has the focus; writing the list then asks every window where it is.
  win.on('focus', persist);
  win.on('blur', persist);

  win.on('close', (e) => {
    // Closing the last window quits the app; snapshot it while it still counts.
    if (!quitting && !quitStates && windows.size === 1) persistNow();
    if (!rec.dirty) return;
    const choice = askToSave(win, rec);
    // Don't Save lets the close go ahead as it is, and a quit in progress with it. (Preventing
    // it and closing by hand left the quit's flags cleared while the other windows were still
    // closing, and the last of them was then saved as the only window.)
    if (choice === 1) {
      rec.dirty = false;
      if (rec.quitAfterClose && !quitting) { rec.quitAfterClose = false; e.preventDefault(); quitResuming = true; win.destroy(); app.quit(); }   // asked a second time after a save, within a quit that had stopped for it
      return;
    }
    e.preventDefault();
    const wasQuitting = quitting;
    quitting = false;   // a prevented close cancels the quit; it is restarted once the save is done
    if (choice === 0) {
      rec.closeAfterSave = true;
      rec.quitAfterClose = wasQuitting || !!rec.quitAfterClose;   // kept if this is a second asking within the same quit
      win.webContents.send('menu', 'save');
    } else { rec.quitAfterClose = false; endQuit(); }
  });
  win.on('closed', () => {
    stopWatching(rec);
    windows.delete(win);
    quitDiscard.delete(rec);
    giveUpOn(rec);
    if (!quitting && windows.size > 0) persist();
    // The last window went without the `close` handler having written it (several closed in
    // one go): it is still what the next launch should bring back.
    else if (!quitting && !quitStates && !windows.size) persistNow([rec.state]);
    else clearTimeout(persistTimer);
  });
  // Nothing can be saved from a page that has died; do not keep asking about it. (Not on
  // 'unresponsive': that can fire for a healthy page after the main process sat in a prompt.)
  win.webContents.on('render-process-gone', () => { rec.dirty = false; rec.claimed = null; rec.pendingOpen = null; giveUpOn(rec); });
  // A page that never loads cannot report that it dealt with the path it was being held for.
  win.webContents.on('did-fail-load', () => { rec.claimed = null; rec.pendingOpen = null; });
  return win;
}

// Open a file the way macOS expects: focus the window that already shows it, reuse an
// empty untouched window, otherwise open a new window.
function openPath(file) {
  let isDir = false;
  try { isDir = fs.statSync(file).isDirectory(); } catch {}
  // (A window whose file could not be loaded at launch still remembers it, but shows nothing.)
  for (const [w, r] of windows) {
    if (r.claimed === file || (!r.unloaded && (isDir ? r.state.folder : r.state.file) === file)) { w.focus(); return w; }
    // The window that could not load this very file at launch is the one to load it now.
    if (r.unloaded && r.state.file === file && !r.dirty && !r.claimed && !w.webContents.isCrashed()) { r.claimed = file; w.webContents.send('open-path', file); w.focus(); return w; }
  }
  const focused = focusedWindow();
  const rec = focused && windows.get(focused);
  if (rec && (!rec.state.file || rec.unloaded) && !rec.dirty && !rec.claimed && !focused.webContents.isCrashed()) {
    // Claimed at once, by path: three files opened together each used to see the same empty
    // window and all go to it, so only the last one opened. The renderer reports when it has
    // dealt with the path, whatever came of it ('open-settled'), and the claim ends there.
    rec.claimed = file;
    if (focused.webContents.isLoading()) rec.pendingOpen = file;
    else focused.webContents.send('open-path', file);
    focused.focus();
    return focused;
  }
  // A folder opens as a sidebar with no document, the same as Open Folder….
  if (isDir) noteRecent(file);
  return createWindow(isDir ? { folder: file } : { file });
}

// File > Open… / Open Folder…: the chosen path opens the way a Finder double-click does,
// in a window of its own, so the document in front is never replaced. An empty, untouched
// window is reused; a window that already shows the path is focused.
const FILE_FILTERS = [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'txt'] }, { name: 'All Files', extensions: ['*'] }];
async function openDialog(folder) {
  const win = focusedWindow();
  const opts = folder ? { properties: ['openDirectory'] } : { properties: ['openFile'], filters: FILE_FILTERS };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (!r.canceled && r.filePaths[0]) openPath(r.filePaths[0]);
}

// A fresh window that shows the same folder as the window it was opened from.
function newWindow(extra = {}) {
  const focused = focusedWindow();
  const from = focused ? windows.get(focused).state : {};
  return createWindow({ folder: from.folder, expanded: from.expanded, sidebarHidden: from.sidebarHidden, outlineHidden: from.outlineHidden, ...extra });
}

// ---------- menu ----------
function send(cmd) { const w = focusedWindow(); if (w) w.webContents.send('menu', cmd); }
function buildMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' }, { type: 'separator' },
        { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'New Document', accelerator: 'Shift+CmdOrCtrl+N', click: () => send('new-document') },
        { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => newWindow() },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => openDialog(false) },
        { label: 'Open Folder…', accelerator: 'Shift+CmdOrCtrl+O', click: () => openDialog(true) },
        { label: 'Find File in Folder…', accelerator: 'CmdOrCtrl+P', click: () => send('find-file') },
        {
          label: 'Open Recent',
          submenu: [
            // The folder is in the label because many files here share a name (README.md).
            ...recent.filter((p) => fs.existsSync(p)).map((p) => ({ label: `${path.basename(p)}  —  ${path.basename(path.dirname(p))}`, toolTip: p, click: () => openPath(p) })),
            { type: 'separator' },
            { label: 'Clear Menu', enabled: recent.length > 0, click: () => { recent = []; app.clearRecentDocuments(); buildMenu(); persist(); } },
          ],
        },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Save As…', accelerator: 'Shift+CmdOrCtrl+S', click: () => send('save-as') },
        { label: 'Rename…', click: () => send('rename') },
        { type: 'separator' },
        { label: 'Reveal in Finder', click: () => send('reveal') },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('undo') },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: () => send('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        // Paste turns a copied list into Markdown bullets (src/paste.js); this one never does.
        { label: 'Paste as Plain Text', accelerator: 'Shift+CmdOrCtrl+V', click: () => send('paste-plain') },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => send('find') },
        { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => send('find-next') },
        { label: 'Find Previous', accelerator: 'Shift+CmdOrCtrl+G', click: () => send('find-previous') },
      ],
    },
    {
      // The shortcuts are the ones Google Docs, Slack and GitHub share for the same things.
      label: 'Format',
      submenu: [
        { label: 'Bold', accelerator: 'CmdOrCtrl+B', click: () => send('bold') },
        { label: 'Italic', accelerator: 'CmdOrCtrl+I', click: () => send('italic') },
        { label: 'Strikethrough', accelerator: 'Shift+CmdOrCtrl+X', click: () => send('strike') },
        { label: 'Inline Code', accelerator: 'CmdOrCtrl+E', click: () => send('code') },
        { label: 'Link…', accelerator: 'CmdOrCtrl+K', click: () => send('link') },
        { type: 'separator' },
        ...[1, 2, 3, 4, 5, 6].map((n) => ({ label: `Heading ${n}`, accelerator: `Alt+CmdOrCtrl+${n}`, click: () => send(`heading-${n}`) })),
        { label: 'Body Text', accelerator: 'Alt+CmdOrCtrl+0', click: () => send('heading-0') },
        { type: 'separator' },
        { label: 'Numbered List', accelerator: 'Shift+CmdOrCtrl+7', click: () => send('number') },
        { label: 'Bullet List', accelerator: 'Shift+CmdOrCtrl+8', click: () => send('bullet') },
        { label: 'Checklist', accelerator: 'Shift+CmdOrCtrl+9', click: () => send('task') },
        { type: 'separator' },
        { label: 'Footnote', accelerator: 'Alt+CmdOrCtrl+F', click: () => send('footnote') },
        { label: 'Renumber Footnotes', click: () => send('footnote-renumber') },
        {
          label: 'Table',
          submenu: [
            { label: 'Insert Table', accelerator: 'Alt+CmdOrCtrl+T', click: () => send('table-insert') },
            { type: 'separator' },
            { label: 'Add Row Above', click: () => send('table-row-above') },
            { label: 'Add Row Below', click: () => send('table-row-below') },
            { label: 'Add Column Left', click: () => send('table-col-left') },
            { label: 'Add Column Right', click: () => send('table-col-right') },
            { type: 'separator' },
            { label: 'Delete Row', click: () => send('table-delete-row') },
            { label: 'Delete Column', click: () => send('table-delete-col') },
            { type: 'separator' },
            { label: 'Align Column Left', click: () => send('table-align-left') },
            { label: 'Align Column Center', click: () => send('table-align-center') },
            { label: 'Align Column Right', click: () => send('table-align-right') },
          ],
        },
        { type: 'separator' },
        { label: 'Indent', accelerator: 'CmdOrCtrl+]', click: () => send('indent') },
        { label: 'Outdent', accelerator: 'CmdOrCtrl+[', click: () => send('outdent') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Show / Hide Files Sidebar', accelerator: 'CmdOrCtrl+\\', click: () => send('toggle-sidebar') },
        { label: 'Show / Hide Outline', accelerator: 'Shift+CmdOrCtrl+\\', click: () => send('toggle-outline') },
        { label: 'Toggle Rendered / Raw', accelerator: 'CmdOrCtrl+/', click: () => send('toggle-raw') },
        { label: 'Line Numbers', type: 'checkbox', checked: globalLineNumbers, accelerator: 'Shift+CmdOrCtrl+L', click: (item) => {
          globalLineNumbers = item.checked; persist();
          for (const w of windows.keys()) if (!w.isDestroyed()) w.webContents.send('line-numbers', globalLineNumbers);
        } },
        { label: 'Check Spelling', type: 'checkbox', checked: globalSpell, click: (item) => {
          globalSpell = item.checked; persist();
          for (const w of windows.keys()) if (!w.isDestroyed()) w.webContents.send('spellcheck', globalSpell);
        } },
        { type: 'separator' },
        { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- file watching (reload when the file changes on disk and the window is clean) ----------
function stopWatching(rec) { if (rec.watcher) { rec.watcher.close(); rec.watcher = null; } }
// The folder is watched rather than the file itself, so a program that saves by writing a
// temporary file and renaming it over the original is noticed too.
function watchFile(win, rec, file) {
  stopWatching(rec);
  if (!file) return;
  try {
    let timer = null;
    const name = path.basename(file);
    rec.watcher = fs.watch(path.dirname(file), (_ev, changed) => {
      if (changed && changed !== name) return;
      clearTimeout(timer);
      timer = setTimeout(() => { if (!win.isDestroyed()) win.webContents.send('file-changed', file); }, 150);
    });
    // The folder was deleted or unmounted. Unhandled, this is an uncaught exception dialog.
    rec.watcher.on('error', () => stopWatching(rec));
  } catch {}
}

// ---------- ipc ----------
// One level of a folder: its subfolders and files, each sorted by name. The sidebar
// asks for deeper levels only when a folder is expanded, so large trees stay cheap.
const SKIP_DIRS = new Set(['node_modules', 'venv', '.venv', '__pycache__']);
function listDir(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return { dirs: [], files: [] }; }
  const dirs = [], files = [];
  for (const ent of entries) {
    if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    let isDir = ent.isDirectory();
    if (ent.isSymbolicLink()) { try { isDir = fs.statSync(full).isDirectory(); } catch { continue; } }
    (isDir ? dirs : files).push({ name: ent.name, path: full });
  }
  const cmp = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  dirs.sort(cmp); files.sort(cmp);
  return { dirs, files };
}

// Every file under a folder, for the sidebar's search box, which has to find files in folders
// that were never expanded. Same rules as listDir (no dot-files, no node_modules and the like).
// Level by level, so that when a cap is reached it is the deepest folders that are left out:
// depth-first, one project with ten thousand folders used up the whole allowance and the
// projects after it in the alphabet were never looked at. Asynchronous, because a large folder
// takes a few hundred milliseconds and a blocked main process freezes every window. `more`
// says a cap was reached. A folder reached twice through symlinks is read once, which also
// stops a link loop.
const ALL_MAX_FILES = 30000, ALL_MAX_DIRS = 8000;
async function listAll(root) {
  const fsp = fs.promises, files = [], seen = new Set();
  let more = false, level = [root];
  const read = async (dir) => {
    let real, entries;
    try { real = await fsp.realpath(dir); } catch { return null; }
    if (seen.has(real)) return null;
    seen.add(real);
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
    const out = { dirs: [], files: [] };
    for (const ent of entries) {
      if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      let isDir = ent.isDirectory();
      if (ent.isSymbolicLink()) { try { isDir = (await fsp.stat(full)).isDirectory(); } catch { continue; } }
      (isDir ? out.dirs : out.files).push({ name: ent.name, path: full });
    }
    return out;
  };
  while (level.length && !more) {
    const next = [];
    for (let i = 0; i < level.length && !more; i += 16) {
      if (seen.size + 16 > ALL_MAX_DIRS) { more = true; break; }
      for (const r of await Promise.all(level.slice(i, i + 16).map(read))) {
        if (!r) continue;
        for (const f of r.files) { if (files.length >= ALL_MAX_FILES) { more = true; break; } files.push(f); }
        for (const d of r.dirs) next.push(d.path);
      }
    }
    level = next;
  }
  return { files, more };
}

// 'text' if the file can be opened in the editor, otherwise why not.
function probeFile(file) {
  try {
    const st = fs.statSync(file);
    if (st.isDirectory()) return 'dir';
    if (!st.isFile()) return 'missing';
    if (st.size > 20 * 1024 * 1024) return 'large';
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    for (let i = 0; i < n; i++) if (buf[i] === 0) return 'binary';
    // Not UTF-8 (Latin-1, say): reading it would turn the odd bytes into U+FFFD and the next
    // save would write those back, so the editor refuses it.
    const whole = fs.readFileSync(file);
    if (!Buffer.from(whole.toString('utf8'), 'utf8').equals(whole)) return 'encoding';
    return 'text';
  } catch { return 'missing'; }
}

ipcMain.handle('read-file', (_e, file) => fs.readFileSync(file, 'utf8'));
ipcMain.handle('write-file', (_e, file, text) => { fs.writeFileSync(file, text, 'utf8'); return true; });
ipcMain.handle('list-folder', (_e, folder) => listDir(folder));
ipcMain.handle('list-all', (_e, folder) => listAll(folder));
ipcMain.handle('probe-file', (_e, file) => probeFile(file));
ipcMain.handle('open-path', (_e, file) => shell.openPath(file));
ipcMain.handle('open-new-window', (e, file) => {
  // Another window that already has the file comes forward instead of a second editor on it.
  const self = winOf(e.sender);
  for (const [w, r] of windows) if (w !== self && !r.unloaded && r.state.file === file) { w.focus(); return; }
  newWindow({ file });
});
ipcMain.handle('get-state', (e) => { const rec = recOf(e.sender); return { ...(rec ? rec.state : {}), raw: globalRaw, spell: globalSpell, lineNumbers: globalLineNumbers }; });
ipcMain.handle('set-state', (e, patch) => {
  const { raw, ...rest } = patch;
  if (raw !== undefined) globalRaw = !!raw;
  const rec = recOf(e.sender);
  if (rec) Object.assign(rec.state, rest);
  if (rec && 'file' in rest) rec.unloaded = false;
  // File > Open Recent. Not for a window reporting the file it was restored with at launch:
  // that reshuffled the list on every start.
  const restored = rec && rec.restoredFile === rest.file && recent.includes(rest.file);
  if (rec) rec.restoredFile = null;
  if (rest.file && !restored) noteRecent(rest.file);
  persist();
});
ipcMain.handle('set-dirty', (e, isDirty, file) => {
  const win = winOf(e.sender), rec = windows.get(win);
  if (!rec) return;
  rec.dirty = !!isDirty;
  win.setDocumentEdited(rec.dirty);
  if (file) win.setRepresentedFilename(file);
});
ipcMain.handle('watch-file', (e, file) => { const win = winOf(e.sender), rec = windows.get(win); if (rec) watchFile(win, rec, file); });
// The renderer has saved. `rec.dirty` is not touched here: its own set-dirty message came first
// and is the truth. If something was typed while the file was being written the window is
// still unsaved, and must be asked about again, not closed.
ipcMain.on('saved', (e) => {
  const win = winOf(e.sender), rec = windows.get(win);
  if (rec && rec.saveWaiter) {   // a quit is waiting on this save; it looks at rec.dirty itself
    const done = rec.saveWaiter;
    rec.saveWaiter = null; rec.closeAfterSave = false; rec.quitAfterClose = false;
    done(true);
    return;
  }
  if (!rec || !rec.closeAfterSave) return;
  rec.closeAfterSave = false;
  if (rec.dirty) { win.close(); return; }   // asks again; quitAfterClose is carried over
  // The last window, saved under a new name on its way out: the list written when it began to
  // close has it as untitled.
  if (!quitStates && windows.size === 1) persistNow();
  const resume = rec.quitAfterClose;
  if (resume) quitResuming = true;   // before the window goes: its `closed` must still see a quit in progress
  win.destroy();
  if (resume) app.quit();
});
ipcMain.on('save-cancelled', (e) => {
  const rec = recOf(e.sender);
  if (rec && rec.saveWaiter) { const done = rec.saveWaiter; rec.saveWaiter = null; done(false); }
  if (rec) { rec.closeAfterSave = false; rec.quitAfterClose = false; }
  endQuit();
});
ipcMain.handle('reveal', (_e, file) => { if (file) shell.showItemInFolder(file); });
// Rename a file or folder in place. Returns null on success, otherwise a message for the
// status bar. Every window is told, so one that has the file open (or a file inside the
// renamed folder) follows it to the new path.
ipcMain.handle('rename-path', (_e, from, to) => {
  const name = path.basename(to);
  if (!name || name === '.' || name === '..' || name.includes('/') || path.dirname(to) !== path.dirname(from)) return 'That name is not allowed.';
  // On a case-insensitive disk a change of case only is still a rename, not a collision.
  if (from.toLowerCase() !== to.toLowerCase() && fs.existsSync(to)) return `“${name}” already exists.`;
  try { fs.renameSync(from, to); } catch (err) { return `Could not rename: ${err.message}`; }
  for (const w of windows.keys()) if (!w.isDestroyed()) w.webContents.send('path-renamed', from, to);
  return null;
});
// The sidebar's + button: create an empty Markdown file in `dir` under the first free name
// (Untitled.md, Untitled 2.md, …). The 'wx' flag makes the write fail rather than replace a
// file that appeared in the meantime. Returns { path } or { error } for the status bar.
ipcMain.handle('create-file', (_e, dir) => {
  for (let n = 1; n < 1000; n++) {
    const file = path.join(dir, n === 1 ? 'Untitled.md' : `Untitled ${n}.md`);
    try { fs.writeFileSync(file, '', { encoding: 'utf8', flag: 'wx' }); return { path: file }; }
    catch (err) { if (err.code !== 'EEXIST') return { error: `Could not create a document: ${err.message}` }; }
  }
  return { error: 'Could not find a free name for a new document.' };
});
// Right-click menu for a sidebar row. Resolves with the chosen command, or null if dismissed.
ipcMain.handle('sidebar-menu', (e, file, isDir) => new Promise((resolve) => {
  const item = (label, id) => ({ label, click: () => resolve(id) });
  const template = [item('Rename…', 'rename'), { type: 'separator' }];
  if (!isDir) template.push(item('Open in New Window', 'new-window'));
  template.push(item('Reveal in Finder', 'reveal'));
  // The click handler runs after the menu closes, so a dismissal is only reported after a moment.
  Menu.buildFromTemplate(template).popup({ window: winOf(e.sender), callback: () => setTimeout(() => resolve(null), 100) });
}));
// Only web and mail links leave the app: a document must not be able to launch a program by
// carrying a file: or custom-scheme link.
function openExternal(url) { if (/^(https?|mailto):/i.test(String(url))) shell.openExternal(url); }
// The window's file could not be read at launch (a volume not mounted yet, a file not yet
// downloaded). The window keeps it, so the next launch tries again; until then it counts as
// an empty window that the next file opened may use.
ipcMain.on('open-settled', (e) => { const rec = recOf(e.sender); if (rec) rec.claimed = null; });
ipcMain.handle('file-unavailable', (e) => { const rec = recOf(e.sender); if (rec) rec.unloaded = true; });
ipcMain.handle('clipboard-text', () => clipboard.readText());
ipcMain.handle('open-external', (_e, url) => openExternal(url));
ipcMain.handle('dialog-open-folder', async (e) => {
  const r = await dialog.showOpenDialog(winOf(e.sender), { properties: ['openDirectory'] });
  if (!r.canceled && r.filePaths[0]) noteRecent(r.filePaths[0]);
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog-save-as', async (e, defaultPath) => {
  const r = await dialog.showSaveDialog(winOf(e.sender), { defaultPath, filters: FILE_FILTERS });   // All Files too, or a .py or .txt would be given .md
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('confirm-discard', (e) => {
  const choice = dialog.showMessageBoxSync(winOf(e.sender), {
    type: 'warning', buttons: ['Discard Changes', 'Cancel'], defaultId: 1, cancelId: 1,
    message: 'This file has unsaved changes.', detail: 'Discard them and switch files?',
  });
  return choice === 0;
});

// ---------- app lifecycle ----------
app.on('open-file', (e, file) => {
  e.preventDefault();
  if (app.isReady()) openPath(file);   // with no window left it makes one
  else pendingOpenPaths.push(file);
});

app.whenReady().then(() => {
  if (!firstInstance) return;
  // The packaged app gets its icon from the bundle; `npm start` would otherwise show Electron's.
  if (!app.isPackaged && app.dock) app.dock.setIcon(path.join(__dirname, 'build', 'icon.png'));
  const st = loadState(true);
  globalRaw = !!st.raw;
  globalSpell = st.spell !== false;
  globalLineNumbers = !!st.lineNumbers;
  recent = Array.isArray(st.recent) ? st.recent.filter((p) => typeof p === 'string') : [];
  buildMenu();   // after the state, so the Check Spelling checkbox shows the saved choice
  const arg = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-'));
  if (arg) pendingOpenPaths.push(path.resolve(arg));
  // Every window from last time comes back; files asked for at launch go to their own window
  // unless one of the restored windows already shows them.
  // One bad entry must not stop the windows after it from coming back.
  // Putting windows back on their desktops hands macOS data it wrote at the last quit. If
  // that ever kills the app (a damaged archive can, and so might one from another macOS
  // version), the marker written here is still there at the next launch, and that launch
  // leaves the desktops out: one crash, not a app that can never start again.
  const marker = `${statePath()}.restoring`;
  const placing = spaces && st.windows.some((w) => w && w.space);
  if (placing && fs.existsSync(marker)) {
    console.error('the last launch died while restoring desktops; opening on this one');
    for (const w of st.windows) delete w.space;
    try { fs.rmSync(marker, { force: true }); } catch {}
  } else if (placing) { try { fs.writeFileSync(marker, new Date().toISOString()); } catch {} }
  for (const w of st.windows) { try { createWindow(w); } catch (err) { console.error('could not restore a window', err); } }
  for (const file of pendingOpenPaths) {
    if (![...windows.values()].some((r) => r.state.file === file)) createWindow({ file });
    else openPath(file);
  }
  pendingOpenPaths = [];
  if (!windows.size) createWindow();
  if (placing && fs.existsSync(marker)) {
    // A bad archive does its damage when the NEXT window is created, so make one now, while
    // the marker is still down, not when the person presses ⌘N with unsaved text open.
    new BaseWindow({ show: false, width: 100, height: 100 }).destroy();
    try { fs.rmSync(marker, { force: true }); } catch {}
  }
  app.on('activate', () => { if (!windows.size) createWindow(loadState().windows[0] || {}); });
});

app.on('before-quit', (e) => {
  if (needsAsking()) { e.preventDefault(); confirmQuit(); return; }
  for (const rec of quitDiscard) rec.dirty = false;
  quitDiscard.clear();
  // Fires again when a quit resumes after a Save prompt from a window's own close; then the
  // list from the first time is kept (and rewritten, since a Save As in between changes a
  // window's file). Any other quit starts from the windows open now.
  if (!quitStates || !quitResuming) quitStates = [...windows.values()].map((r) => r.state);
  quitResuming = false;
  persistNow(quitStates, true);
  quitting = true;
});
app.on('window-all-closed', () => { app.quit(); });
