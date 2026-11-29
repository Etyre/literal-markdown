'use strict';
// Quitting past unsaved windows must not forget the other windows. Runs the app through
// test/quit-scenario.js, lets it quit, then reads the state it saved. Part of `npm test`.
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'literal-quit-'));
spawnSync(require('electron'), [path.join(__dirname, 'harness.js')], {
  env: { ...process.env, LITERAL_KEEP: dir, LITERAL_SCENARIO: path.join(__dirname, 'quit-scenario.js') }, stdio: 'ignore', timeout: 60000,
});
let st = { windows: [] };
try { st = JSON.parse(fs.readFileSync(path.join(dir, 'user-data', 'state.json'), 'utf8')); } catch {}
const file = (n) => path.join(dir, 'files', n);
const read = (n) => { try { return fs.readFileSync(file(n), 'utf8'); } catch { return null; } };
const results = [
  ['a quit cancelled at a Save prompt closes no window', read('after-cancel.txt'), '3'],
  ['quitting past two unsaved windows saves both', [read('second.md'), read('third.md')], ['edited a\n', 'edited a\n']],
  ['and remembers all three windows', st.windows.map((w) => path.basename(w.file || '')).sort(), ['first.md', 'second.md', 'third.md']],
  ['Open Recent\'s own list has all three', ['first.md', 'second.md', 'third.md'].every((n) => (st.recent || []).includes(file(n))), true],
];
let failed = 0;
for (const [label, got, want] of results) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `\n        got      ${JSON.stringify(got)}\n        expected ${JSON.stringify(want)}`}`);
}
if (failed) console.log(`        window lists written, in order: ${(() => { try { return fs.readFileSync(path.join(dir, 'writes.log'), 'utf8').trim().split('\n').join(' | '); } catch { return '(none)'; } })()}`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
