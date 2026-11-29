'use strict';
// Run by test/quit-check.js: three windows, the second and third with unsaved changes to their files,
// then a real quit with both Save prompts answered Save. The check is made afterwards, on the
// state file the app leaves. This is what lost the window list on 2026-11-29: see the README.
module.exports = async (t) => {
  const { BrowserWindow } = require('electron');
  const names = ['first.md', 'second.md', 'third.md'];
  for (const n of names) t.fs.writeFileSync(`${t.files}/${n}`, 'a\n');
  await t.open(`${t.files}/first.md`);
  // The other two open as the OS would hand them over: each in a window of its own.
  const { app } = require('electron');
  app.emit('open-file', { preventDefault() {} }, `${t.files}/second.md`);
  app.emit('open-file', { preventDefault() {} }, `${t.files}/third.md`);
  await t.wait(3000);   // past main.js's screenshot timer, which clears every window's unsaved flag
  const wins = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id);
  for (const w of wins.slice(1)) await w.webContents.executeJavaScript(`literalView.dispatch({ changes: { from: 0, insert: 'edited ' }, userEvent: 'input.type' })`);
  await t.wait(400);
  t.answers.delay = 1200;  // a person takes a moment over each prompt
  // First a quit that is cancelled at the first prompt: nothing may close.
  t.answers.message = 2;
  t.quitForReal();
  await t.wait(2500);
  t.fs.writeFileSync(`${t.files}/after-cancel.txt`, String(BrowserWindow.getAllWindows().length));
  // Then the real one: Save, both times.
  t.answers.message = 0;
  t.quitForReal();
  await t.wait(8000);      // the app is gone before this is over
};
