// node server/life/social/tools/build-renames.mjs <state.json> [history.json] [out.json]
// The town.json rename mapping for the integration agent (ids unchanged; only npcs[].name). Never renames anyone in his
// rels book or named in his log; see social/registry.mjs computeRenames and canon.mjs DUPLICATE_RESOLUTION.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeRenames } from '../registry.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [stateP, histP = path.join(here, '..', 'data', 'history.json'), out = path.join(here, '..', 'data', 'town-renames.json')] = process.argv.slice(2);
if (!stateP) { console.error('usage: build-renames.mjs <state.json> [history.json] [out.json]'); process.exit(1); }
const town = JSON.parse(fs.readFileSync(path.join(here, '..', '..', '..', 'town.json'), 'utf8'));
const rels = JSON.parse(fs.readFileSync(stateP, 'utf8')).mind.rels;
const hist = JSON.parse(fs.readFileSync(histP, 'utf8'));
const renames = computeRenames(town, { protectedIds: new Set(Object.keys(rels).filter((k) => /^n\d+$/.test(k)).map((k) => +k.slice(1))), metNames: new Set(Object.keys(hist.persons)) });
fs.writeFileSync(out, JSON.stringify({ schema: 1, apply: 'server/town.json npcs[id].name: from → to (ids unchanged)', generatedFrom: { rels: Object.keys(rels).length, loggedNames: Object.keys(hist.persons).length }, renames }, null, 1) + '\n');
console.log(`${renames.length} renames → ${out}`);
for (const r of renames) console.log(`  n${r.id}: ${r.from} → ${r.to}`);
