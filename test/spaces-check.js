'use strict';
// Does a window come back on the desktop (Space) it was on? Runs the app twice over one state
// folder: see test/spaces-scenario.js. Part of `npm test`; needs native/build.sh to have run,
// and a display with at least two desktops (it says so and passes if there is only one).
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const debug = path.join(__dirname, '..', 'native', 'spaces-debug.node');
if (!fs.existsSync(debug) || !fs.existsSync(path.join(__dirname, '..', 'native', 'spaces.node'))) { console.log('FAIL  native/spaces.node is not built: run `npm run native`'); process.exit(1); }
let failed = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `\n        got      ${JSON.stringify(got)}\n        expected ${JSON.stringify(want)}`}`);
};
const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'literal-spaces-'));
fs.mkdirSync(path.join(dir, 'files')); fs.mkdirSync(path.join(dir, 'user-data'));
const json = (...p) => { try { return JSON.parse(fs.readFileSync(path.join(dir, ...p), 'utf8')); } catch { return null; } };
const run = (phase, module) => spawnSync(require('electron'), [path.join(__dirname, 'harness.js')], {
  env: { ...process.env, LITERAL_KEEP: dir, LITERAL_SCENARIO: path.join(__dirname, 'spaces-scenario.js'), LITERAL_SPACES_MODULE: module, SPACES_PHASE: phase }, stdio: 'ignore', timeout: 60000,
});

fs.writeFileSync(path.join(dir, 'user-data', 'state.json'), JSON.stringify({ windows: [{ bounds: { x: 100, y: 100, width: 900, height: 700 } }] }));
run('save', debug);
const saved = json('files', 'saved.json');
if (!saved) check('the first run finished', null, 'saved.json');
else if (saved.skipped) console.log(`ok    desktops not checked: ${saved.skipped}`);
else {
  check('the test could put a window on another desktop', saved.movedTo, saved.target);
  const state = json('user-data', 'state.json');
  check('quitting saved the window\'s desktop', typeof (state && state.windows[0].space), 'string');
  run('restore', debug);
  const back = json('files', 'restored.json');
  check('a relaunched window is on the desktop it was on, not the one in view', back && [back.landed, back.landed !== back.current], [saved.target, true]);
  check('and at its saved position and size', back && back.bounds, { x: 140, y: 140, width: 900, height: 700 });
  // The same launch with the desktop left out of the state: the window must open in view,
  // which shows the check above can tell the difference.
  const state2 = json('user-data', 'state.json');
  delete state2.windows[0].space;
  fs.writeFileSync(path.join(dir, 'user-data', 'state.json'), JSON.stringify(state2));
  fs.rmSync(path.join(dir, 'files', 'restored.json'), { force: true });
  run('restore', debug);
  const plain = json('files', 'restored.json');
  check('a window with no saved desktop opens on the one in view', plain && plain.landed === plain.current, true);

  // A launch that died while restoring desktops leaves its marker behind; the next launch
  // must come up without them, and clear the marker so the one after tries again.
  const marker = path.join(dir, 'user-data', 'state.json.restoring');
  const write = (st) => { fs.writeFileSync(path.join(dir, 'user-data', 'state.json'), JSON.stringify(st)); fs.rmSync(path.join(dir, 'files', 'restored.json'), { force: true }); };
  write(state);
  fs.writeFileSync(marker, 'left by a launch that died');
  run('restore', debug);
  const careful = json('files', 'restored.json');
  check('after a launch that died restoring desktops, the next opens on the one in view', careful && careful.landed === careful.current, true);
  check('and clears the marker', fs.existsSync(marker), false);

  // A damaged archive: the window identifier turned into something that is not a string.
  // Unchecked, that kills the app when its second window is created, at every launch.
  const poison = spawnSync('/usr/bin/python3', ['-c', 'import sys,base64,plistlib\nd=plistlib.loads(base64.b64decode(sys.argv[1]))\nd["$objects"][d["$top"]["NSWindowManagementPersistentIdentifier"].data]=b"abc"\nprint(base64.b64encode(plistlib.dumps(d,fmt=plistlib.FMT_BINARY)).decode())', state.windows[0].space], { encoding: 'utf8' });
  const bad = poison.stdout.trim();
  if (!bad) check('the test could damage an archive', poison.stderr.slice(-200), '');
  else {
    write({ windows: [{ ...state.windows[0], space: bad }, { bounds: { x: 200, y: 200, width: 900, height: 700 } }] });
    run('restore', debug);
    const survived = json('files', 'restored.json');
    check('a damaged archive is refused: both windows open and the app lives', survived && survived.windows, 2);
    check('and no marker is left', fs.existsSync(marker), false);
  }
}
fs.rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
