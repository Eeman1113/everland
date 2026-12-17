// Boot work off the main thread while the assets download (the boot spawns a few of these; see Ground.classifyAsync):
// a share of the island's 0.5 m ground raster, the ocean's coast texture, the terrain mesh arrays, or (from the
// finished raster) the paved-layer arrays — pure CPU, no DOM.
import { Ground, groundGeometryBuffers } from './Ground.js';
import { coastTextureData } from './Water.js';

self.onmessage = (e) => {
  if (e.data.coast) { const d = coastTextureData(); self.postMessage({ coast: d }, [d.buffer]); return; }
  if (e.data.terrain) { const T = new Ground({ empty: true }).buildTerrain(); self.postMessage({ terrain: T }, groundGeometryBuffers(T)); return; }
  if (e.data.paved) { const layers = new Ground(e.data.paved).buildPaved(); self.postMessage({ layers }, groundGeometryBuffers({ layers })); return; }
  const g = new Ground({ part: e.data.part });
  self.postMessage({ cls: g.cls, prom: g.prom }, [g.cls.buffer, g.prom.buffer]);
};
