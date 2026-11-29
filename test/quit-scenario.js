'use strict';
// Run by test/quit-check.js: three windows, the middle one with unsaved changes, then a real
// quit answered with Don't Save. The check is made afterwards, on the state file the app leaves.
// (The old code wrote the window list again half-way through such a quit, when only the
// windows not yet closed were left, so the next launch brought back one window of three.)
module.exports = async (t) => {
  const { BrowserWindow } = require('electron');
  const file = `${t.files}/first.md`;
  t.fs.writeFileSync(file, 'a\n');
  await t.open(file);
  await t.accel('CmdOrCtrl+N');
  await t.accel('CmdOrCtrl+N');
  await t.wait(2500);   // past main.js's screenshot timer, which clears every window's unsaved flag
  const second = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[1];
  await second.webContents.executeJavaScript(`literalView.dispatch({ changes: { from: 0, insert: 'unsaved' }, userEvent: 'input.type' })`);
  await t.wait(300);
  t.answers.message = 1;   // Don't Save
  t.quitForReal();
  await t.wait(8000);      // the app is gone before this is over
};
