// =====================================================================================================
// CoastLife.js — orchestrates everything that makes the island's coast feel alive:
//   Beach.js   (static beach & jetties, reefs, NPC staff)     built before the NavGrid (blocks walkers)
//   Marine.js  (ships, ferry, boats, parasail, buoys, wakes)  after the citizens exist
//   SeaLife.js (fish, jellyfish, dolphins, manta, turtles, crabs, gulls, the whale)
// Game.js calls: loadOcean(assets) during boot → build() → attach() → update() every frame.
// =====================================================================================================
import { OceanKit, ocean } from './OceanKit.js';
import { Beach } from './Beach.js';
import { Marine } from '../transport/Marine.js';
import { SeaLife } from './SeaLife.js';
import { BeachLife } from '../simulation/BeachLife.js';

export { loadOcean } from './OceanKit.js';

export class CoastLife {
  constructor(game) { this.game = game; }

  /** Static coast (before the nav grid is built so huts / towers / kiosks block walkers). */
  build() {
    const g = this.game;
    this.kit = ocean.kit = new OceanKit(g.assets);
    this.beach = new Beach({ world: g.world, scene: g.scene, kit: this.kit });
    this.beach.build();
  }

  /** Moving things & beachgoers (needs CharacterViews and the AgentManager). */
  attach() {
    const g = this.game;
    this.beach.attach(g.views);
    this.marine = new Marine({ scene: g.scene, kit: this.kit, beach: this.beach, views: g.views });
    this.sea = new SeaLife({ scene: g.scene, kit: this.kit, beach: this.beach, marine: this.marine, game: g });
    this.life = new BeachLife({ world: g.world, beach: this.beach, kit: this.kit, scene: g.scene });
    this.life.mgr = g.agents; this.life.splashes = this.marine.wakes;
    g.agents.beachLife = this.life;
  }

  update(dt) {
    const g = this.game, cam = g.camera;
    // what the camera can see: look-at point + a radius that grows with the zoom (ortho, 3/4 view)
    const ctx = { dt, hour: g.dayNight.hour, day: g.dayNight.day, night: g.dayNight.night, focus: cam.target, radius: cam.view * 1.15 + 30, view: cam.view, camera: cam.cam, weather: g.weather, timeScale: g.dayNight.timeScale, secondsPerHour: g.dayNight.secondsPerHour };
    this.beach.update(dt, ctx);
    this.marine.update(dt, ctx);
    this.sea.update(dt, ctx);
    this.life.update(dt, ctx);
  }
}
