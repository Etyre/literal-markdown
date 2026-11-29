'use strict';
// Checks made on what the app leaves behind after it has really quit, and on what a launch
// makes of the state it finds: the window list must survive unsaved windows at quit, a damaged
// state file, and a file that is missing at launch. Part of `npm test`.
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

let failed = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `\n        got      ${JSON.stringify(got)}\n        expected ${JSON.stringify(want)}`}`);
  return ok;
};
// Runs the app once in a fresh folder; `prepare(dir)` can put state and files there first.
function run(scenario, prepare = () => {}, env = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'literal-quit-'));
  fs.mkdirSync(path.join(dir, 'files')); fs.mkdirSync(path.join(dir, 'user-data'));
  prepare(dir);
  spawnSync(require('electron'), [path.join(__dirname, 'harness.js')], {
    env: { ...process.env, ...env, LITERAL_KEEP: dir, LITERAL_SCENARIO: path.join(__dirname, scenario) }, stdio: 'ignore', timeout: 60000,
  });
  const read = (...p) => { try { return fs.readFileSync(path.join(dir, ...p), 'utf8'); } catch { return null; } };
  const json = (...p) => { try { return JSON.parse(read(...p)); } catch { return null; } };
  return { dir, read, json, state: json('user-data', 'state.json') || { windows: [] }, file: (n) => path.join(dir, 'files', n) };
}
const names = (list) => list.map((p) => path.basename(p || '')).sort();
const done = (r, ok) => { if (!ok) console.log(`        window lists written, in order: ${(r.read('writes.log') || '(none)').trim().split('\n').join(' | ')}`); fs.rmSync(r.dir, { recursive: true, force: true }); };

// ---- Quitting past unsaved windows
{
  const r = run('quit-scenario.js');
  let ok = check('a quit cancelled at a Save prompt closes no window', r.read('files', 'after-cancel.txt'), '3');
  ok = check('quitting past two unsaved windows saves both', [r.read('files', 'second.md'), r.read('files', 'third.md')], ['edited a\n', 'edited a\n']) && ok;
  ok = check('and remembers all three windows', names(r.state.windows.map((w) => w.file)), ['first.md', 'second.md', 'third.md']) && ok;
  ok = check('Open Recent\'s own list has all three', ['first.md', 'second.md', 'third.md'].every((n) => (r.state.recent || []).includes(r.file(n))), true) && ok;
  done(r, ok);
}

// ---- A damaged state file, and a file that is not there at launch
{
  const r = run('launch-scenario.js', (dir) => {
    const f = (n) => path.join(dir, 'files', n);
    fs.writeFileSync(f('here.md'), 'here\n');
    const good = { recent: [f('here.md'), f('away.md')], windows: [{ file: f('here.md') }, { file: f('away.md') }] };   // away.md does not exist
    fs.writeFileSync(path.join(dir, 'user-data', 'state.json'), JSON.stringify(good).slice(0, 60));   // cut short, as a crash mid-write leaves it
    fs.writeFileSync(path.join(dir, 'user-data', 'state.json.bak'), JSON.stringify(good));
  });
  let ok = check('a damaged state file falls back to its backup: both windows come back', (r.json('files', 'restored.json') || []).length, 2);
  ok = check('the damaged file is kept aside, not overwritten', fs.readdirSync(path.join(r.dir, 'user-data')).some((n) => n.startsWith('state.json.corrupt-')), true) && ok;
  ok = check('a window whose file was missing at launch still remembers it', names(r.state.windows.map((w) => w.file)), ['away.md', 'here.md']) && ok;
  ok = check('and Open Recent is intact', (r.state.recent || []).length, 2) && ok;
  done(r, ok);
}

// ---- Several files handed over at once
{
  const r = run('launch-scenario.js', (dir) => {
    for (const n of ['a.md', 'b.md', 'c.md']) fs.writeFileSync(path.join(dir, 'files', n), `${n}\n`);
    fs.writeFileSync(path.join(dir, 'user-data', 'state.json'), JSON.stringify({ windows: [{}] }));   // one empty window
  }, { LITERAL_OPEN_THREE: '1' });
  const ok = check('files opened at once each get one window, even one asked for twice', names(r.json('files', 'after-open.json') || []), ['a.md', 'b.md', 'c.md']);
  done(r, ok);
}

process.exit(failed ? 1 : 0);
