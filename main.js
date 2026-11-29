'use strict';
// Literal: the Electron main process of a WYSIWYG Markdown editor that never hides or rewrites
// a line (the editor itself is src/renderer.js). This file owns windows, the menu, file I/O,
// dialogs and file watching, and remembers every open window across launches.
//
// Config/state: ~/Library/Application Support/literal-markdown/state.json (windows, files,
// folders, sidebar, Rendered/Raw). The Find-panel draft is in the renderer's localStorage under
// the same folder. There is no log file: this is a foreground app, errors show in the window
// or in View > Toggle Developer Tools. The installed copy is /Applications/Literal.app.
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, screen } = require('electron');
const fs = require('fs');
const path = require('path');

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
const statePath = () => path.join(app.getPath('userData'), 'state.json');
function loadState() {
  let st = {};
  try { st = JSON.parse(fs.readFileSync(statePath(), 'utf8')); } catch {}
  // Older versions saved a single window at the top level.
  if (!Array.isArray(st.windows)) {
    const { file, folder, expanded, sidebarHidden } = st;
    st.windows = file || folder ? [{ file, folder, expanded, sidebarHidden }] : [];
  }
  return st;
}
let persistTimer = null;
// The windows as they were when a quit began. A quit closes windows one at a time, and an
// unsaved one stops to ask; while it waits, the others go on closing. Anything saved in that
// stretch would list only the windows still open, so until the quit finishes or is called off
// this list is the only one written. (Without it, quitting with one unsaved window reopened
// just that window next time.)
let quitStates = null;
function persist() {
  if (quitting || quitStates) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistNow, 200);
}
function persistNow(states) {
  clearTimeout(persistTimer);
  const list = states || [...windows.values()].map((r) => r.state);
  // Never write an empty window list: the last window's state is what the next launch restores.
  if (!list.length) return;
  const st = { raw: globalRaw, spell: globalSpell, lineNumbers: globalLineNumbers, recent, windows: list };
  try { fs.writeFileSync(statePath(), JSON.stringify(st)); } catch {}
}
// The quit was called off (Cancel, or a save that failed): what is open now is the truth again.
function endQuit() {
  quitConfirmed = false;
  if (!quitStates) return;
  quitStates = null;
  persist();
}

// Quitting with unsaved windows: every one of them is asked about first, before any window
// closes. Electron's own order is to close windows one by one and stop at the first that
// objects, which meant a Cancel came after the windows in front of it had already gone, and a
// quit that resumed after a Save started over with only the windows that were left.
let quitConfirmed = false, confirmingQuit = false;
function askToSave(win, rec) {
  return dialog.showMessageBoxSync(win, {
    type: 'warning',
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: `${path.basename(rec.state.file || 'Untitled')} has unsaved changes.`,
    detail: 'Save before closing?',
  });
}
async function confirmQuit() {
  if (confirmingQuit) return;
  confirmingQuit = true;
  const discard = [];
  try {
    for (const [win, rec] of [...windows]) {
      if (!rec.dirty || win.isDestroyed()) continue;
      win.show();
      const choice = askToSave(win, rec);
      if (choice === 2) return;
      if (choice === 1) { discard.push(rec); continue; }   // still unsaved if the quit is cancelled further on
      const saved = await new Promise((resolve) => { rec.saveWaiter = resolve; win.webContents.send('menu', 'save'); });
      if (!saved) return;   // the save was cancelled or failed: stay open
    }
    for (const rec of discard) rec.dirty = false;
    quitConfirmed = true;
    app.quit();
  } finally { confirmingQuit = false; }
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
  const win = new BrowserWindow({
    ...bounds,
    show: !screenshot,   // the screenshot aid shows the window without taking focus from whatever is being typed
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
  const rec = { state, dirty: false, watcher: null, closeAfterSave: false, quitAfterClose: false, pendingOpen: null };
  windows.set(win, rec);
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

  // Right-click on a misspelled word: the spellchecker's suggestions, then Add to Dictionary.
  win.webContents.on('context-menu', (_e, params) => {
    if (!params.misspelledWord) return;
    const items = params.dictionarySuggestions.length
      ? params.dictionarySuggestions.map((s) => ({ label: s, click: () => win.webContents.replaceMisspelling(s) }))
      : [{ label: 'No Guesses Found', enabled: false }];
    items.push({ type: 'separator' }, { label: 'Add to Dictionary', click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
    Menu.buildFromTemplate(items).popup({ window: win });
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

  win.on('close', (e) => {
    // Closing the last window quits the app; snapshot it while it still counts.
    if (!quitting && !quitStates && windows.size === 1) persistNow();
    if (!rec.dirty) return;
    e.preventDefault();
    const wasQuitting = quitting;
    quitting = false;   // a prevented close cancels the quit; we restart it below if the user didn't cancel
    const choice = askToSave(win, rec);
    if (choice === 0) {
      rec.closeAfterSave = true;
      rec.quitAfterClose = wasQuitting;
      win.webContents.send('menu', 'save');
    } else if (choice === 1) {
      rec.dirty = false;
      win.destroy();
      if (wasQuitting) app.quit();
    } else endQuit();
  });
  win.on('closed', () => {
    stopWatching(rec);
    windows.delete(win);
    if (!quitting && windows.size > 0) persist();
    else clearTimeout(persistTimer);
  });
  return win;
}

// Open a file the way macOS expects: focus the window that already shows it, reuse an
// empty untouched window, otherwise open a new window.
function openPath(file) {
  let isDir = false;
  try { isDir = fs.statSync(file).isDirectory(); } catch {}
  for (const [w, r] of windows) if ((isDir ? r.state.folder : r.state.file) === file) { w.focus(); return w; }
  const focused = focusedWindow();
  const rec = focused && windows.get(focused);
  if (rec && !rec.state.file && !rec.dirty) {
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
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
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
ipcMain.handle('probe-file', (_e, file) => probeFile(file));
ipcMain.handle('open-path', (_e, file) => shell.openPath(file));
ipcMain.handle('open-new-window', (e, file) => {
  // Another window that already has the file comes forward instead of a second editor on it.
  const self = winOf(e.sender);
  for (const [w, r] of windows) if (w !== self && r.state.file === file) { w.focus(); return; }
  newWindow({ file });
});
ipcMain.handle('get-state', (e) => { const rec = recOf(e.sender); return { ...(rec ? rec.state : {}), raw: globalRaw, spell: globalSpell, lineNumbers: globalLineNumbers }; });
ipcMain.handle('set-state', (e, patch) => {
  const { raw, ...rest } = patch;
  if (raw !== undefined) globalRaw = !!raw;
  const rec = recOf(e.sender);
  if (rec) Object.assign(rec.state, rest);
  if (rest.file) noteRecent(rest.file);   // File > Open Recent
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
ipcMain.on('saved', (e) => {
  const win = winOf(e.sender), rec = windows.get(win);
  if (rec && rec.saveWaiter) { const done = rec.saveWaiter; rec.saveWaiter = null; rec.dirty = false; done(true); return; }   // a quit is waiting on this save
  if (!rec || !rec.closeAfterSave) return;
  rec.closeAfterSave = false; rec.dirty = false;
  win.destroy();
  if (rec.quitAfterClose) app.quit();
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
ipcMain.handle('open-external', (_e, url) => openExternal(url));
ipcMain.handle('dialog-open-folder', async (e) => {
  const r = await dialog.showOpenDialog(winOf(e.sender), { properties: ['openDirectory'] });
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
  if (app.isReady() && windows.size) openPath(file);
  else pendingOpenPaths.push(file);
});

app.whenReady().then(() => {
  // The packaged app gets its icon from the bundle; `npm start` would otherwise show Electron's.
  if (!app.isPackaged && app.dock) app.dock.setIcon(path.join(__dirname, 'build', 'icon.png'));
  const st = loadState();
  globalRaw = !!st.raw;
  globalSpell = st.spell !== false;
  globalLineNumbers = !!st.lineNumbers;
  recent = Array.isArray(st.recent) ? st.recent.filter((p) => typeof p === 'string') : [];
  buildMenu();   // after the state, so the Check Spelling checkbox shows the saved choice
  const arg = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-'));
  if (arg) pendingOpenPaths.push(path.resolve(arg));
  // Every window from last time comes back; files asked for at launch go to their own window
  // unless one of the restored windows already shows them.
  for (const w of st.windows) createWindow(w);
  for (const file of pendingOpenPaths) {
    if (![...windows.values()].some((r) => r.state.file === file)) createWindow({ file });
    else openPath(file);
  }
  pendingOpenPaths = [];
  if (!windows.size) createWindow();
  app.on('activate', () => { if (!windows.size) createWindow(loadState().windows[0] || {}); });
});

app.on('before-quit', (e) => {
  if (!quitConfirmed && [...windows.values()].some((r) => r.dirty)) { e.preventDefault(); confirmQuit(); return; }
  // Fires again when a quit resumes after a Save prompt; the list from the first time is kept
  // (and rewritten, since a Save As in between changes a window's file).
  if (!quitStates) quitStates = [...windows.values()].map((r) => r.state);
  persistNow(quitStates);
  quitting = true;
});
app.on('window-all-closed', () => { app.quit(); });
