import * as THREE from 'three';
import { Renderer, QUALITY } from '../renderer/Renderer.js';
import { IsoCamera } from '../renderer/Camera.js';
import { Lighting } from '../renderer/Lighting.js';
import { G } from '../renderer/shaderPatch.js';
import { tileLargeMeshes } from '../renderer/tileMesh.js';
import { GPUUploader } from '../renderer/gpuUpload.js';
import { AssetManager } from './AssetManager.js';
import { bus } from './EventBus.js';
import { World, MODEL_LIST } from '../world/World.js';
import { Ground } from '../world/Ground.js';
import { NavGrid } from '../navigation/NavGrid.js';
import { AStar } from '../navigation/AStar.js';
import { CharacterViews } from '../simulation/CharacterViews.js';
import { AgentManager } from '../simulation/AgentManager.js';
import { Player } from '../player/Player.js';
import { TransportManager } from '../transport/TransportManager.js';
import { DayNight } from '../systems/DayNight.js';
import { Weather } from '../systems/Weather.js';
import { Particles } from '../systems/Particles.js';
import { Audio } from '../systems/Audio.js';
import { SaveSystem } from '../systems/SaveSystem.js';
import { UI } from '../ui/UI.js';
import { DISTRICTS, POND } from '../data/layout.js';
import { CHARACTER_MODELS } from '../data/citizens.js';
import { FRIEND_MODELS } from '../data/friends.js';
import { CoastLife, loadOcean } from '../world/CoastLife.js';
import { brainAvailable } from '../mind/llm.js';
import '../styles/ui.css';
import { pmark } from './prof.js';

const _tmpV = new THREE.Vector3();

export class Game {
  constructor(canvas, uiRoot) {
    this.canvas = canvas; this.uiRoot = uiRoot;
    this.scene = new THREE.Scene();
    this.clock = new THREE.Clock();
    this.keys = new Set();
    this.started = false; this.paused = false;
    this.fps = 60; this.fpsAcc = 0; this.fpsN = 0; this.lowTime = 0;
    this.save = SaveSystem.load();
  }

  async boot() {
    const groundRaster = Ground.classifyAsync(); // ground raster, coast texture & ground meshes: boot workers, while the assets load
    const mark = (k) => { (this.bootTimes ||= {})[k] = Math.round(performance.now()); }; // boot phase timeline (ms since navigation)
    this.ui = new UI(this.uiRoot, this);
    this.ui.progress(0.02, 'Preparing the renderer…');
    this.r = new Renderer(this.canvas);
    this.camera = new IsoCamera();
    this.lighting = new Lighting(this.scene, this.r.renderer);
    // phones get the light preset (smaller pixel ratio, fewer citizens); tablets & desktops medium
    const coarse = matchMedia('(pointer: coarse)').matches, small = Math.min(screen.width, screen.height) < 820;
    const auto = coarse && small ? 'low' : 'medium';
    // a saved quality is honoured only if the player chose it: older builds also saved the automatic LOW fallback
    if (this.save.settings.quality && !this.save.settings.qualityChosen) this.save.settings.quality = null;
    this.r.setup(this.scene, this.camera.cam, this.save.settings.quality || auto);
    this.r.onResize = (w, h) => this.camera.resize(w, h);
    this.lighting.setShadowSize(this.r.quality.shadow);
    pmark('renderer');

    this.assets = new AssetManager((p, url) => this.ui.progress(0.05 + p * 0.7, `Loading ${url.split('/').pop()}`));
    const A = this.assets;
    const hdrLoads = Promise.all([A.loadHDR('day', 'hdri/kloofendal_48d_partly_cloudy_puresky_1k.hdr'), A.loadHDR('dusk', 'hdri/belfast_sunset_puresky_1k.hdr'), A.loadHDR('night', 'hdri/satara_night_no_lamps_1k.hdr')]); // (in parallel with the rest)
    const [grass, asphalt, paving, cobble, gravel, concrete, wood] = await Promise.all([
      A.loadPBR('grass', 'textures/ground/aerial_grass_rock'), A.loadPBR('asphalt', 'textures/ground/asphalt_02'),
      A.loadPBR('paving', 'textures/ground/rectangular_paving'), A.loadPBR('cobble', 'textures/ground/cobblestone_floor_04'),
      A.loadPBR('gravel', 'textures/ground/gravel_concrete_03'), A.loadPBR('concrete', 'textures/materials/concrete_floor_worn_001'),
      A.loadPBR('wood', 'textures/materials/wood_planks'),
      A.loadModels([...MODEL_LIST, ...[...CHARACTER_MODELS, ...FRIEND_MODELS].map((k) => [`characters/${k}`, `models/characters/${k}.glb`])]),
      loadOcean(A),
    ]);
    pmark('assets.main');
    const hdr = await hdrLoads;
    this.lighting.setEnvironments({ day: hdr[0], dusk: hdr[1], night: hdr[2] });
    mark('assets'); pmark('assets');

    this.ui.progress(0.8, 'Laying roads, raising roofs…'); await frame();
    pmark('frame0');
    this.world = new World(this.scene, this.assets, await groundRaster);
    pmark('world.ctor');
    // static geometry goes GPU-only (no JS copies kept): now for what the start screen sees, the rest after boot
    const gpu = new GPUUploader(this.r.renderer), focus = { x: -10, z: -20, r: 220 }; // around the menu camera (see below)
    await this.world.build({ grass, asphalt, paving, cobble, gravel, concrete, wood }, (f, msg) => this.ui.progress(0.8 + f * 0.08, msg), gpu, focus);
    mark('world');
    this.coast = new CoastLife(this); this.coast.build(); pmark('coast.build'); // beaches, jetties & reefs (block walkers before the nav grid)
    // the whole-island terrain / ground / ocean meshes → culling tiles (shared vertex buffers; nothing rendered yet)
    this.tiled = tileLargeMeshes(this.scene); pmark('tileLarge');
    this.scene.traverse((o) => { if (o.isMesh && o.geometry.userData.dropOnUpload) gpu.upload(o.geometry); }); gpu.finish(); // ground layers (after tiling)
    mark('coast');

    this.ui.progress(0.88, 'Mapping footpaths…'); await frame();
    pmark('frame1');
    this.nav = new NavGrid(this.world.ground, this.world.blockers, this.world.crosswalks); pmark('navgrid');
    this.astar = new AStar(this.nav); pmark('astar');
    this.world.infra?.verify(this.nav); // facility doors & work spots onto the walkable network
    pmark('infra.verify');
    mark('nav');

    this.ui.progress(0.92, 'Waking the citizens…'); await frame();
    pmark('frame2');
    this.views = new CharacterViews(this.scene, this.assets, [...CHARACTER_MODELS, ...FRIEND_MODELS]); pmark('views');
    this.player = new Player({ camera: this.camera, input: this.keys, canvas: this.canvas });
    this.player.onClick = (p) => this.pickAt(p);
    this.camera.onZoomShift = (g) => this.player.pos.set(g.x, 0, g.z);
    this.transport = new TransportManager(this.world, this.scene); pmark('transport');
    this.dayNight = new DayNight({ lighting: this.lighting, scene: this.scene, renderer: this.r.renderer, grade: this.r.grade });
    this.dayNight.hour = this.save.clock; this.dayNight.day = this.save.day; this.dayNight.timeScale = this.save.settings.timeScale || 1;
    // The resident (local only): with the brain server running, one citizen is driven by a Mind, and the town's
    // clock moves on by the real time since they were last saved — their life went on while the tab was closed.
    // A hosted resident (server/resident-server.mjs) wins: the page only watches them, its clock is theirs, and the
    // local brain stays off, so there's never a second copy of the same life.
    let brain = null, gap = 0, hosted = null;
    try { const W = await import('../mind/Watcher.js'); const h = await W.probeHosted(); if (h) hosted = { W, ...h }; } catch (e) { console.warn('[resident] hosted probe failed', e); }
    if (hosted) {
      const t = hosted.W.serverGameTime(hosted.presence); this.dayNight.day = Math.floor(t / 24) + 1; this.dayNight.hour = t - Math.floor(t / 24) * 24; this.dayNight.timeScale = 1;
    } else if (await brainAvailable()) {
      const { Resident } = await import('../mind/Body.js');
      brain = { Resident, ...(await Resident.probe()) };
      const sb = brain.saved?.body;
      if (sb && Number.isFinite(sb.gameTime)) {
        gap = Resident.gapHours(brain.saved, this.dayNight.secondsPerHour, this.dayNight.timeScale);
        const t = sb.gameTime + gap; this.dayNight.day = Math.floor(t / 24) + 1; this.dayNight.hour = t - Math.floor(t / 24) * 24;
      }
    }
    this.agents = new AgentManager({ world: this.world, nav: this.nav, astar: this.astar, views: this.views, transport: this.transport, ground: this.world.ground });
    this.agents.gameTime = (this.dayNight.day - 1) * 24 + this.dayNight.hour;
    pmark('agents.ctor'); this.coast.attach(); pmark('coast.attach'); // boats, sea life, beachgoers (before spawning: some citizens start the day on the sand)
    this.agents.spawn(this.r.quality.agents, this.dayNight.hour, this.dayNight.day);
    this.agents.setCaps(this.r.quality.visible);
    if (hosted) { this.resident = new hosted.W.WatchedResident(this, hosted.url, hosted.presence); this.resident.spawn(0); }
    else if (brain) { this.resident = new brain.Resident(this, brain.saved); this.resident.spawn(gap); }
    if (import.meta.env.DEV) this.exportTown = async () => (await import('../mind/townExport.js')).exportTown(this); // → server/town.json
    mark('agents'); pmark('agents.spawn');
    this.weather = new Weather();
    const sakuraSpots = [];
    for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2 + 0.3; sakuraSpots.push(new THREE.Vector3(Math.cos(a) * 15, 0, Math.sin(a) * 15)); }
    for (let x = -42; x <= 42; x += 7) sakuraSpots.push(new THREE.Vector3(x, 0, 44.5));
    this.particles = new Particles(this.scene, { emitters: [...this.world.factories.flatMap((f) => f.emitters), ...this.world.chimneys.map((pos) => ({ pos, kind: 'smoke' }))], sakuraSpots, lamps: this.world.lamps, pond: POND });
    this.audio = new Audio(this.save.settings);
    this.particles.extraLights = [this.transport.train.headlight];
    pmark('particles+audio');
    this.facilityAnims = this.collectFacilityAnims();
    this.applyQuality();
    this.prewarm();

    pmark('prewarm');
    this.bindInput();
    mark('ready');
    this.ui.progress(1, 'Ready.');
    this.ui.showMenu();
    this.camera.goal.set(-10, 0, -20); this.camera.viewGoal = 64;
    this.r.renderer.setAnimationLoop(() => this.frame());
    setInterval(() => this.persist(), 10000);
    addEventListener('pagehide', () => this.persist());
    bus.on('ui', () => {});
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.audio.start();
    this.player.enabled = true;
    this.camera.viewGoal = 40;
    this.ui.startGame();
  }

  bindInput() {
    addEventListener('keydown', (e) => {
      if (e.repeat && ['KeyE', 'KeyM', 'KeyI', 'KeyL', 'KeyF', 'Escape'].includes(e.code)) return;
      this.keys.add(e.code);
      if (!this.started) { if (e.code === 'Enter' || e.code === 'Space') this.start(); return; }
      if (e.code === 'Escape') { if (this.ui.open) this.ui.closeSheet(); else this.ui.openSheet('pause'); }
      if (e.code === 'KeyM') this.ui.openSheet('map');
      if (e.code === 'KeyI' || e.code === 'KeyJ') this.ui.openSheet('journal');
      if (e.code === 'KeyE') this.interact();
      if (e.code === 'KeyL' && this.resident) this.ui.openSheet('reslog'); // the resident's life log
      if (e.code === 'KeyF' && !this.ui.open) this.toggleFollow(); // find and follow the resident
      if (this.following && /^(Key[WASD]|Arrow)/.test(e.code)) this.toggleFollow(false); // taking the controls back
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  /** F: fly to the resident and keep them in view wherever they go (indoors, on the tram); F / WASD / drag stops. */
  toggleFollow(on = !this.following) {
    const a = this.resident?.agent;
    if (on && !a) { this.ui.toast('Nobody to follow here: the resident only lives on a resident server.', 3); return; }
    this.following = on;
    if (on) {
      this.citizenFocus = null;
      if (!this.started) this.start();
      this.camera.viewGoal = Math.min(this.camera.viewGoal ?? 30, 24);
      this.followSnap = Math.hypot(a.pos.x - this.player.pos.x, a.pos.z - this.player.pos.z) > 90; // far away: jump, don't drift
      this.ui.toast(`Following ${a.name}. F, WASD or drag to stop.`, 3.5);
      bus.emit('ui', 'select');
    } else { this.ui.citizenCard(null); this.ui.toast('Stopped following.', 1.6); }
  }

  updateFollow(dt) {
    const a = this.resident?.agent; if (!a || (this.player.dragging && this.player.dragMoved > 8)) return this.toggleFollow(false); // a real drag, not a click
    const p = this.player.pos;
    if (this.followSnap) { p.set(a.pos.x, 0, a.pos.z); this.followSnap = false; }
    else p.lerp(_tmpV.set(a.pos.x, 0, a.pos.z), Math.min(1, dt * 4));
    this.ui.citizenCard(this.agents.describe(a));
  }

  onSheet(id, open) {
    this.paused = open && id === 'pause';
    this.player.enabled = this.started && !open;
    if (!open && id === 'dossier') this.camera.release();
  }

  // ------------------------------------------------------------ interaction
  findInteractable() {
    const p = this.player.pos;
    let best = null, bd = 12;
    for (const f of this.world.factories) { const d = Math.hypot(f.center.x - p.x, f.center.z - p.z); if (d < bd) { bd = d; best = { kind: 'factory', f, label: `Open ${f.project.sign}` }; } }
    for (const b of this.world.projectBuildings) { const d = Math.hypot(b.door.x - p.x, b.door.z - p.z); if (d < Math.min(bd, 7)) { bd = d; best = { kind: 'project', b, label: `Open ${b.project.name}` }; } }
    const ag = this.world.archiveGate; if (ag && Math.hypot(ag.x - p.x, ag.z - p.z) < 6) best = { kind: 'archive', label: 'Browse the town archive' };
    if (!best) { const a = this.agents.nearestTo(p, 3); if (a) best = { kind: 'citizen', a, label: `Follow ${a.name}` }; }
    return best;
  }

  /** Click on the map: open the building / citizen under the cursor. */
  pickAt(p) {
    if (this.ui.open) return;
    const a = this.agents.nearestTo(p, 2.2);
    if (a) { this.citizenFocus = a; this.citizenTimer = 8; bus.emit('ui', 'select'); return; }
    let best = null, bd = 9;
    for (const f of this.world.factories) { const d = Math.hypot(f.center.x - p.x, f.center.z - p.z); if (d < 13 && d < bd + 4) { bd = d - 4; best = { kind: 'factory', f }; } }
    for (const b of this.world.projectBuildings) { const d = Math.min(Math.hypot(b.center.x - p.x, b.center.z - p.z), Math.hypot(b.door.x - p.x, b.door.z - p.z)); if (d < bd) { bd = d; best = { kind: 'project', b }; } }
    const ag = this.world.archiveGate; if (ag && Math.hypot(ag.x - p.x, ag.z - p.z) < 9) best = { kind: 'archive' };
    if (!best) return;
    this.player.pos.copy(best.f?.center || best.b?.center || ag).setY(0);
    this.openIt(best);
  }

  openIt(it) {
    if (it.kind === 'factory') { this.discover(it.f); this.camera.focus(it.f.center, 30); this.ui.openDossier(it.f.project); }
    if (it.kind === 'archive') this.ui.openArchive();
    if (it.kind === 'project') { this.discoverRepo(it.b); this.camera.focus(it.b.center, 26); this.ui.openProject(it.b.project, it.b.district); }
    if (it.kind === 'citizen') { this.citizenFocus = it.a; this.citizenTimer = 7; bus.emit('ui', 'select'); }
  }

  interact() {
    const it = this.findInteractable(); if (!it || this.ui.open) return;
    this.openIt(it);
  }

  discover(f) {
    if (this.save.discovered.includes(f.project.id)) return;
    this.save.discovered.push(f.project.id); this.persist();
    bus.emit('ui', 'confirm');
    this.ui.toast(`Discovered · ${f.project.sign}  (${this.save.discovered.length}/${this.world.factories.length})`);
    if (this.tracked === f.project.id) this.tracked = null;
  }

  discoverRepo(b) {
    const id = 'repo:' + b.project.name; if (this.save.discovered.includes(id)) return;
    this.save.discovered.push(id);
    const n = this.save.discovered.filter((d) => d.startsWith('repo:')).length;
    this.ui.toast(`${b.project.name} · ${n}/${this.world.projectBuildings.length} projects visited`, 2.5);
  }

  trackFactory(id) { this.tracked = id; const f = this.world.factories.find((q) => q.project.id === id); if (f) this.ui.toast(`Marked on your map: an undiscovered factory near (${f.gate.x | 0}, ${f.gate.z | 0}).`); }

  // ------------------------------------------------------------ settings
  /** The player's choice (settings menu): persisted. The automatic fallback in trackFps() is session-only. */
  setQuality(name) { this.r.setQuality(name); this.save.settings.quality = name; this.save.settings.qualityChosen = true; this.applyQuality(); this.persist(); }
  applyQuality() {
    const q = this.r.quality;
    this.lighting.setShadowSize(q.shadow);
    this.agents?.setCaps(q.visible);
    if (this.particles) { this.particles.mult = q.particles; this.particles.setLightBudget(q.lights ?? 12); }
    if (this.started) this.prewarm(); // new light budget / shadow size = new shader variants: compile them off the frame
  }

  /** Compile every scene program for both lighting variants (daylight: no point lights; night: the lamp budget)
   *  up-front, against the scene render target (its tone-mapping differs from the canvas), so dusk, dawn and quality
   *  switches don't hitch on shader compilation. Uses KHR_parallel_shader_compile when available. */
  prewarm() {
    const r = this.r.renderer, p = this.particles; if (!p || !r.compileAsync) return;
    const prevRT = r.getRenderTarget(), live = p.lightsLive;
    try {
      r.setRenderTarget(this.r.scenePass.rt);
      for (const v of [true, false]) { p.setLightsLive(v); r.compileAsync(this.scene, this.camera.cam).catch(() => {}); }
    } finally { r.setRenderTarget(prevRT); p.lightsLive = null; if (live != null) p.setLightsLive(live); }
  }
  persist() { this.save.clock = this.dayNight?.hour ?? this.save.clock; this.save.day = this.dayNight?.day ?? 1; SaveSystem.save(this.save); }
  resetSave() { this.save.discovered = []; this.persist(); this.ui.toast('Discoveries reset.'); }

  // ------------------------------------------------------------ loop
  frame() {
    const raw = this.clock.getDelta(); const dt = Math.min(raw, 0.1); const t = this.clock.elapsedTime;
    this.trackFps(raw);
    G.uTime.value = t; G.uCloudOffset.value.set(t * 0.012, t * 0.006);
    const simDt = this.paused ? 0 : dt;
    // weather advances by the game hours that pass this frame (it used to read 0 every frame)
    const gameHours = (simDt * this.dayNight.timeScale) / this.dayNight.secondsPerHour;
    const w = this.weather.update(simDt, gameHours);
    const night = this.dayNight.update(simDt, w);
    if (!this.paused) {
      this.player.update(dt);
      const focusR = this.camera.view * 1.25 + 10;
      this.transport.update(simDt, { night, player: null, agents: this.agents.agents, hour: this.dayNight.hour, day: this.dayNight.day, gameHours, focus: this.camera.target, radius: this.camera.view * 1.4 + 40 });
      this.coast.update(simDt);
      this.agents.focus.copy(this.camera.target); this.agents.focusRadius = focusR; this.agents.timeScale = this.dayNight.timeScale;
      this.agents.update(simDt, this.dayNight.hour, this.dayNight.day);
      for (const f of this.world.factories) { for (const d of f.dynamic) d.update(t); }
      this.updateFacilityAnims(t);
      this.world.update(t, simDt, this.dayNight.hour, this.transport.trains);
    }
    if (this.started) this.camera.follow(this.player.pos);
    else { this.camera.goal.x = -10 + Math.sin(t * 0.05) * 30; this.camera.goal.z = -20 + Math.cos(t * 0.04) * 15; }
    this.camera.update(dt);
    this.lighting.update(this.camera.target, this.camera.view);
    this.particles.update(simDt, { camTarget: this.camera.target, night, rain: w.rain, wind: w.wind, scale: this.r.renderer.getPixelRatio() * (44 / this.camera.view) });
    // discoveries happen naturally by walking up to a factory
    if (this.started) {
      for (const f of this.world.factories) if (!this.save.discovered.includes(f.project.id) && Math.hypot(f.center.x - this.player.pos.x, f.center.z - this.player.pos.z) < 14 && this.camera.view < 70) this.discover(f);
      this.discT = (this.discT || 0) - dt;
      if (this.discT <= 0) { this.discT = 0.25; for (const b of this.world.projectBuildings) if (this.camera.view < 60 && Math.hypot(b.center.x - this.player.pos.x, b.center.z - this.player.pos.z) < 7) this.discoverRepo(b); }
      const it = this.ui.open ? null : this.findInteractable();
      this.ui.prompt(it?.label);
      if (this.citizenFocus) { if (this.citizenFocus.visibleInWorld) this.player.pos.lerp(this.citizenFocus.pos, Math.min(1, dt * 3)); this.citizenTimer -= dt; this.ui.citizenCard(this.citizenTimer > 0 ? this.agents.describe(this.citizenFocus) : null); if (this.citizenTimer <= 0) this.citizenFocus = null; }
    }
    if (this.following) this.updateFollow(dt);
    this.currentDistrict = this.districtAt(this.player.pos);
    this.audio.update(dt, { listener: this.camera.target, hour: this.dayNight.hour, night, weather: w, trainPos: this.transport.train.pos, crossings: this.world.crossings, factories: this.world.factories });
    const gu = this.r.grade.uniforms;
    gu.uRain.value = w.rain;
    this.r.updateTilt(this.camera, !!this.save.settings.tiltShift); // depth-aware miniature focus, scaled by zoom
    this.ui.update(dt);
    if (this.world.batch.pending) this.world.batch.drain(4); // far static chunks, a few ms per frame (nearest first)
    this.r.render();
  }

  /** Facility moving parts with their own userData.update(t) (clarifier bridges, fans, turbines…). Parts the
   *  services drive themselves (the quay crane while loading; doors via setOpen) are left to Services. */
  collectFacilityAnims() {
    const driven = new Set();
    for (const d of this.transport.services?.depots?.values() || []) for (const o of d?.dyn?.crane || []) driven.add(o);
    const list = [], wp = new THREE.Vector3();
    for (const poi of this.world.infra?.placed || []) for (const o of poi.dynamic || []) {
      if (typeof o.userData?.update !== 'function' || driven.has(o)) continue;
      o.getWorldPosition(wp); list.push({ o, x: wp.x, z: wp.z });
    }
    return list;
  }

  /** On-screen ones only (a generous box around the view; they're all small, so no frustum maths). */
  updateFacilityAnims(t) {
    const sv = this.transport.services; // depots register on the services' periodic scan: refresh the exclusions
    if (sv && sv.depots.size !== this.animDepots) { this.animDepots = sv.depots.size; this.facilityAnims = this.collectFacilityAnims(); }
    const L = this.facilityAnims; if (!L?.length) return;
    const c = this.camera.target, r = this.camera.view * 1.3 + 25;
    for (const a of L) if (Math.abs(a.x - c.x) < r && Math.abs(a.z - c.z) < r) a.o.userData.update(t);
  }

  districtAt(p) {
    for (const d of DISTRICTS) {
      if (d.circle && Math.hypot(p.x - d.circle[0], p.z - d.circle[1]) < d.circle[2]) return d;
      if (d.rect && p.x > d.rect[0] && p.x < d.rect[2] && p.z > d.rect[1] && p.z < d.rect[3]) return d;
    }
    return { id: 'town', name: 'Everland', jp: 'エバーランド' };
  }

  trackFps(dt) {
    if (dt > 0.25) return; // a stalled/background frame says nothing about real performance
    this.fpsAcc += dt; this.fpsN++;
    if (this.fpsAcc > 0.5) {
      this.fps = this.fpsN / this.fpsAcc; this.fpsAcc = 0; this.fpsN = 0;
      const watching = this.started && !document.hidden && document.hasFocus();
      if (!watching) { this.lowTime = Math.max(0, this.lowTime - 0.5); return; }
      // 1) dynamic resolution: the frame is fill-bound, so trade a little 3D resolution (DOM UI stays crisp) for
      //    frame rate before anything else. Down quickly on a dip, back up slowly, with a cool-down after a failed step up.
      const R = this.r, now = performance.now();
      this.dyn = this.dyn || { low: 0, high: 0, failUntil: 0, lastUp: 0 };
      const D = this.dyn;
      if (this.fps < 46) { D.low += 0.5; D.high = 0; } else if (this.fps > 57) { D.high += 0.5; D.low = 0; } else { D.low = Math.max(0, D.low - 0.5); D.high = 0; }
      if (!this.noDynRes && D.low >= 1.5 && R.dynScale > R.dynFloor() + 1e-3) {
        if (now - D.lastUp < 6000) D.failUntil = now + 30000; // just stepped up and dropped again: stay put for a while
        R.setDynScale(R.dynScale - (this.fps < 36 ? 0.1 : 0.05)); D.low = 0;
      } else if (!this.noDynRes && D.high >= 4 && R.dynScale < 1 && now > D.failUntil) { R.setDynScale(R.dynScale + 0.05); D.high = 0; D.lastUp = now; }
      // 2) automatic fallback (session only — never overwrites the saved choice): only when the resolution governor is
      //    already at its floor and the frame rate stays very low with the tab focused
      const floor = R.dynScale <= R.dynFloor() + 1e-3;
      if (floor && this.fps < 24) this.lowTime += 0.5; else this.lowTime = Math.max(0, this.lowTime - 0.5);
      if (this.lowTime > 8 && R.qualityName !== 'low') {
        const next = R.qualityName === 'high' ? 'medium' : 'low';
        R.setQuality(next); this.applyQuality(); this.lowTime = 0;
        this.ui.toast(`Graphics lowered to ${next.toUpperCase()} for this session to keep things smooth.`);
      }
    }
  }
}

const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
export { QUALITY };
