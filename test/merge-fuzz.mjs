// Randomized checks of src/merge.js and of lineEditToChange (lifted from renderer.js as text):
// the merge never throws, the editor applies its edits exactly, an untouched side changes nothing,
// and after any rewrite of a conflicted file the person's lines are still there. Run by `npm test`.
import fs from 'fs';
const proj = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { merge3, applyLineEdits, keepDroppedSides, joinTouching, CONFLICT_START, CONFLICT_MID, CONFLICT_END } = await import(proj + '/src/merge.js');
const { Text } = await import(proj + '/node_modules/@codemirror/state/dist/index.js');
const src = fs.readFileSync(proj + '/src/renderer.js', 'utf8');
const fn = src.slice(src.indexOf('function lineEditToChange'), src.indexOf('let noticeTimer'));
const lineEditToChange = new Function(fn + '; return lineEditToChange;')();
const { EditorState } = await import(proj + '/node_modules/@codemirror/state/dist/index.js');

let seed = 12345, conflicted = 0;
// mulberry32. (A plain LCG's low bits cycle with a tiny period: with one, no case ever conflicted.)
const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return (((x ^ (x >>> 14)) >>> 0) % n); };
const words = ['a', 'b', 'c', 'd', 'e', '', 'x y', '# h'];
const randLines = () => Array.from({ length: rnd(8) }, () => words[rnd(words.length)]).concat(rnd(2) ? [''] : ['end']);
const mutate = (lines) => { const out = lines.slice(); for (let k = rnd(4); k > 0; k--) { const i = rnd(out.length + 1); const op = rnd(3); if (op === 0) out.splice(i, 0, 'new' + rnd(50)); else if (op === 1 && out.length > 1) out.splice(Math.min(i, out.length - 1), 1); else if (out.length) out[Math.min(i, out.length - 1)] = 'chg' + rnd(50); } return out.length ? out : ['']; };
const viaCM = (ours, edits) => { const st = EditorState.create({ doc: ours.join('\n') }); return st.update({ changes: joinTouching(edits).map((e) => lineEditToChange(st.doc, e)) }).state.doc.toString(); };
const fails = {}; const fail = (k, info) => { fails[k] = fails[k] || []; if (fails[k].length < 2) fails[k].push(info); fails[k].n = (fails[k].n || 0) + 1; };
const N = 40000;
for (let t = 0; t < N; t++) {
  const base = randLines(), ours = rnd(4) ? mutate(base) : base.slice(), theirs = rnd(4) ? mutate(base) : base.slice();
  let r; try { r = merge3(base, ours, theirs); } catch (e) { fail('merge3 threw', { base, ours, theirs, e: e.message }); continue; }
  const plain = applyLineEdits(ours, r.edits).join('\n');
  let cm; try { cm = viaCM(ours, r.edits); } catch (e) { fail('lineEditToChange threw', { base, ours, theirs, edits: r.edits, e: e.message }); continue; }
  if (cm !== plain) fail('editor result differs from line result', { ours, edits: r.edits, plain, cm });
  if (ours.join('\n') === base.join('\n') && plain !== theirs.join('\n')) fail('unchanged ours should become theirs', { base, theirs, plain });
  if (theirs.join('\n') === base.join('\n') && r.edits.length) fail('unchanged theirs should give no edits', { base, ours, edits: r.edits });
  if (ours.join('\n') === theirs.join('\n') && r.conflicts === 0 && plain !== ours.join('\n')) fail('same change both sides (no conflict) altered text', { base, ours, plain });
  if (!r.conflicts && plain.includes(CONFLICT_START)) fail('marker without a counted conflict', { base, ours, theirs });
  // Second stage: the merged text with conflicts is "written"; a third party then rewrites the file.
  if (r.conflicts) {
    conflicted++;
    const marked = plain.split('\n');
    const mine = []; for (let i = 0, on = false; i < marked.length; i++) { if (marked[i] === CONFLICT_START) on = true; else if (marked[i] === CONFLICT_MID) on = false; else if (on && marked[i].trim()) mine.push(marked[i].trim()); }
    const next = rnd(2) ? theirs.slice() : mutate(marked.filter((l) => ![CONFLICT_START, CONFLICT_MID, CONFLICT_END].includes(l)));
    let r2; try { r2 = merge3(marked, marked, next); keepDroppedSides(marked, r2.edits); } catch (e) { fail('keepDroppedSides threw', { marked, next, e: e.message }); continue; }
    for (let i = 1; i < r2.edits.length; i++) if (r2.edits[i].from < r2.edits[i - 1].to) fail('edits overlap after keepDroppedSides', { marked, next, edits: r2.edits });
    let res; try { res = viaCM(marked, r2.edits).split('\n'); } catch (e) { fail('second-stage apply threw', { marked, next, edits: r2.edits, e: e.message }); continue; }
    const have = new Set(res.map((l) => l.trim()));
    const lost = mine.filter((l) => !have.has(l));
    if (lost.length) fail("person's line lost after a rewrite", { marked, next, res, lost });
    const starts = res.filter((l) => l === CONFLICT_START).length, ends = res.filter((l) => l === CONFLICT_END).length, mids = res.filter((l) => l === CONFLICT_MID).length;
    if (starts !== ends || starts !== mids) fail('unbalanced markers', { marked, next, res });
  }
}
const keys = Object.keys(fails);
console.log(keys.length ? 'merge fuzz: FAILURES' : `merge fuzz: all ${N} random cases passed (${conflicted} with conflicts)`);
for (const k of keys) console.log(k, fails[k].n, JSON.stringify(fails[k].slice(0, 1)).slice(0, 900));
process.exit(keys.length ? 1 : 0);
