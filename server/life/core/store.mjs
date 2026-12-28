// core/store.mjs: per-module persistence under <BRAIN_DIR>/life/.
//
//   read(name)          → parsed <name>.json, falling back to <name>.json.prev if the main file is missing or torn
//   write(name, obj)    → atomic: write <name>.json.tmp, fsync, copy the current file to <name>.json.prev, rename
//   append(name, obj)   → one JSON line appended to <name>.jsonl (never rewritten)
//   tail(name, n)       → the last n parsed lines of <name>.jsonl
//   snapshot(label)     → copies the whole life dir to <dir>/../life-backups/<stamp>-<label>/ (deploys)
// Names are restricted to [A-Za-z0-9_.-] so a module can never write outside the life dir.

import fs from 'node:fs';
import path from 'node:path';

const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

function checkName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.includes('..')) throw new Error(`lifeStore: bad name ${JSON.stringify(name)}`);
  return name;
}

function stampNow() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

export function lifeStore(dir) {
  if (!dir) throw new Error('lifeStore: dir required');
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = (name) => path.join(dir, `${checkName(name)}.json`);
  const jsonlPath = (name) => path.join(dir, `${checkName(name)}.jsonl`);

  function tryRead(p) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return undefined; }
  }

  function read(name) {
    const p = jsonPath(name);
    let v = fs.existsSync(p) ? tryRead(p) : undefined;
    if (v === undefined && fs.existsSync(p + '.prev')) v = tryRead(p + '.prev');
    return v === undefined ? null : v;
  }

  function write(name, obj) {
    const p = jsonPath(name);
    const tmp = p + '.tmp';
    const data = JSON.stringify(obj);
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (fs.existsSync(p)) { try { fs.copyFileSync(p, p + '.prev'); } catch { /* keep going: the new file still lands */ } }
    fs.renameSync(tmp, p);
    return data.length;
  }

  function append(name, obj) {
    fs.appendFileSync(jsonlPath(name), JSON.stringify(obj) + '\n');
  }

  function tail(name, n = 50) {
    const p = jsonlPath(name);
    if (!fs.existsSync(p)) return [];
    const fd = fs.openSync(p, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      let pos = size, text = '';
      const step = 256 * 1024;
      while (pos > 0) {
        const len = Math.min(step, pos);
        pos -= len;
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, pos);
        text = buf.toString('utf8') + text;
        if (text.split('\n').length > n + 2) break;
      }
      const lines = text.split('\n');
      if (pos > 0) lines.shift();                    // first fragment may be cut mid-line
      const out = [];
      for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
        if (!lines[i].trim()) continue;
        try { out.push(JSON.parse(lines[i])); } catch { /* torn line */ }
      }
      return out.reverse();
    } finally { fs.closeSync(fd); }
  }

  function exists(name) { return fs.existsSync(jsonPath(name)); }

  function list() {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  }

  function sizeOf(name) {
    try { return fs.statSync(jsonPath(name)).size; } catch { return 0; }
  }

  /** Copy the whole life dir to <dir>/../life-backups/<stamp>-<label>/; returns the backup path. */
  function snapshot(label = 'snapshot') {
    const safe = String(label).replace(/[^A-Za-z0-9_.-]+/g, '-').slice(0, 60) || 'snapshot';
    const root = path.join(path.dirname(path.resolve(dir)), 'life-backups');
    fs.mkdirSync(root, { recursive: true });
    let dest = path.join(root, `${stampNow()}-${safe}`);
    for (let k = 2; fs.existsSync(dest); k++) dest = path.join(root, `${stampNow()}-${safe}-${k}`);
    fs.cpSync(dir, dest, { recursive: true, filter: (src) => !src.endsWith('.tmp') });
    return dest;
  }

  return { dir, read, write, append, tail, exists, list, sizeOf, snapshot };
}
