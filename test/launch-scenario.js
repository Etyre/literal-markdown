'use strict';
// Run by test/quit-check.js with a state folder it prepared. Notes which windows the launch
// brought back, optionally has the OS hand over three files at once, then quits for real.
module.exports = async (t) => {
  const { app, BrowserWindow } = require('electron');
  await t.wait(1500);
  const files = () => Promise.all(BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id).map((w) => w.webContents.executeJavaScript(`document.getElementById('status-file').textContent`)));
  t.fs.writeFileSync(`${t.files}/restored.json`, JSON.stringify(await files()));
  if (process.env.LITERAL_OPEN_THREE) {
    for (const n of ['a.md', 'a.md', 'b.md', 'c.md']) app.emit('open-file', { preventDefault() {} }, `${t.files}/${n}`);
    await t.wait(2500);
    t.fs.writeFileSync(`${t.files}/after-open.json`, JSON.stringify(await files()));
  }
  // Something has to change for the list to be written; a window move is the gentlest.
  t.win.setPosition(120, 120);
  await t.wait(700);
  t.quitForReal();
  await t.wait(8000);
};
