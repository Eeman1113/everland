// node server/life/social/tools/build-history.mjs <log.txt> [out.json]
// Writes the condensed people history used to seed the social module when the host does not pass the log itself.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { historyFromLog } from '../history.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = process.argv[2];
if (!src) { console.error('usage: build-history.mjs <log.txt> [out.json]'); process.exit(1); }
const out = process.argv[3] || path.join(here, '..', 'data', 'history.json');
const h = historyFromLog(fs.readFileSync(src, 'utf8'));
fs.writeFileSync(out, JSON.stringify(h));
console.log(`history: ${h.lineCount} lines, endT ${h.endT}, ${Object.keys(h.persons).length} people, ${h.totals.exchanges} exchanges, ${h.recent.length} recent → ${out} (${fs.statSync(out).size} B)`);
