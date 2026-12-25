'use strict';
// Run twice by test/spaces-check.js over one state folder. The first run puts the window on a
// desktop other than the one in view and quits; the second notes where the relaunched window
// landed. Seeing and moving a window's desktop takes the private calls of the debug build of
// native/spaces.mm (the app's own build has neither).
module.exports = async (t) => {
  const spaces = require(process.env.LITERAL_SPACES_MODULE);
  const out = (name, value) => t.fs.writeFileSync(`${t.files}/${name}`, JSON.stringify(value));
  await t.wait(1200);
  const handle = t.win.getNativeWindowHandle();
  const all = spaces.allSpaces(), here = spaces.windowSpaces(handle)[0];
  if (process.env.SPACES_PHASE === 'save') {
    const display = (all.find((s) => s.id === here) || {}).display;
    const target = all.find((s) => !s.current && s.display === display);   // desktops belong to a display
    if (!target) out('saved.json', { skipped: 'this display has only one desktop' });
    else {
      spaces.moveToSpace(handle, target.id);
      await t.wait(800);
      out('saved.json', { target: target.id, movedTo: spaces.windowSpaces(handle)[0], current: (all.find((s) => s.current) || {}).id });
    }
    // The list is written when something changes; a window move is the gentlest.
    t.win.setPosition(140, 140);
    await t.wait(700);
  } else {
    out('restored.json', { landed: here, current: (all.find((s) => s.current) || {}).id, bounds: t.win.getBounds(), windows: require('electron').BrowserWindow.getAllWindows().length });
  }
  t.quitForReal();
  await t.wait(8000);
};
