'use strict';
// JSON files in the panel's data folder. Writes go to a temporary file that is then
// renamed over the old one, and the previous version is kept as <name>.bak, so a crash
// or quit in the middle of a write never leaves only a broken file behind.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

let tmpSeq = 0;
function tmpName(file) { return file + '.tmp-' + process.pid + '-' + Date.now() + '-' + (++tmpSeq); }

async function writeJSONAtomic(file, obj) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = tmpName(file);
  await fsp.writeFile(tmp, JSON.stringify(obj));
  try { await fsp.copyFile(file, file + '.bak'); } catch (e) { /* first write */ }
  await fsp.rename(tmp, file);
}

function writeJSONAtomicSync(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tmpName(file);
  fs.writeFileSync(tmp, JSON.stringify(obj));
  try { fs.copyFileSync(file, file + '.bak'); } catch (e) { /* first write */ }
  fs.renameSync(tmp, file);
}

// The file, else its backup, else dflt
async function readJSON(file, dflt) {
  for (const f of [file, file + '.bak']) {
    try { return JSON.parse(await fsp.readFile(f, 'utf8')); } catch (e) { /* next */ }
  }
  return dflt;
}

// Removes temporary files that a crash left behind (older than an hour, so a write in
// progress in another Illustrator is not touched)
async function cleanTmp(dir) {
  let names = [];
  try { names = await fsp.readdir(dir); } catch (e) { return; }
  for (const n of names) {
    if (!/\.json\.tmp-[\d-]+$/.test(n)) continue;
    const p = path.join(dir, n);
    try { if (Date.now() - (await fsp.stat(p)).mtimeMs > 36e5) await fsp.unlink(p); } catch (e) { /* gone */ }
  }
}

function createStore(dir) {
  const at = (name) => path.join(dir, name);
  // saves of the same file run one after another, so the last one always wins
  const last = new Map();
  function save(name, obj) {
    const p = (last.get(name) || Promise.resolve()).then(() => writeJSONAtomic(at(name), obj));
    last.set(name, p.catch(() => { /* reported to that save's caller */ }));
    return p;
  }
  return {
    dir,
    load: (name, dflt) => readJSON(at(name), dflt),
    save,
    saveSync: (name, obj) => writeJSONAtomicSync(at(name), obj),
    cleanTmp: () => cleanTmp(dir),
  };
}

module.exports = { createStore, readJSON, writeJSONAtomic, writeJSONAtomicSync };
