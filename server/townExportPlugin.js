// =====================================================================================================
// townExportPlugin.js — dev-only: lets a local everland page write server/town.json (the static description
// of the town the always-on resident server lives in; see server/TOWN_FORMAT.md).
//   In the browser console of `npm run dev`:   await __lala.exportTown()
// Same-origin JSON only; never part of the production build (apply: 'serve').
// =====================================================================================================
import fs from 'node:fs';
import path from 'node:path';

export default function townExportPlugin() {
  let root = process.cwd();
  return {
    name: 'everland-town-export',
    apply: 'serve',
    configResolved(c) { root = c.root; },
    configureServer(server) {
      server.middlewares.use('/api/town-export', (req, res) => {
        const send = (s, o) => { res.statusCode = s; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
        const origin = req.headers.origin;
        if (req.method !== 'POST' || (origin && origin.replace(/^https?:\/\//, '') !== req.headers.host) || !/^application\/json/i.test(req.headers['content-type'] || '')) return send(403, { ok: false });
        let raw = ''; req.on('data', (c) => { raw += c; if (raw.length > 4e6) req.destroy(); });
        req.on('end', () => {
          try {
            const town = JSON.parse(raw); if (town?.version !== 1) throw new Error('not a town');
            const file = path.join(root, 'server', 'town.json');
            fs.writeFileSync(file + '.tmp', JSON.stringify(town, null, 1)); fs.renameSync(file + '.tmp', file);
            send(200, { ok: true, bytes: fs.statSync(file).size, places: town.places.length, buildings: town.buildings.length, npcs: town.npcs.length });
          } catch (e) { send(400, { ok: false, error: String(e.message || e) }); }
        });
      });
    },
  };
}
