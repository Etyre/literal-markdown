'use strict';
// Quitting past an unsaved window must not forget the other windows. Runs the app through
// test/quit-scenario.js, lets it quit, then reads the state it saved. Part of `npm test`.
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'literal-quit-'));
spawnSync(require('electron'), [path.join(__dirname, 'harness.js')], {
  env: { ...process.env, LITERAL_KEEP: dir, LITERAL_SCENARIO: path.join(__dirname, 'quit-scenario.js') }, stdio: 'ignore', timeout: 60000,
});
let st = { windows: [] };
try { st = JSON.parse(fs.readFileSync(path.join(dir, 'user-data', 'state.json'), 'utf8')); } catch {}
const first = path.join(dir, 'files', 'first.md');
const results = [
  ['quitting past an unsaved window remembers all three windows', st.windows.length, 3],
  ['including the one with a file', st.windows.some((w) => w.file === first), true],
  ['the file is in Open Recent\'s own list', (st.recent || []).includes(first), true],
];
let failed = 0;
for (const [label, got, want] of results) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `\n        got      ${JSON.stringify(got)}\n        expected ${JSON.stringify(want)}`}`);
}
fs.rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
