import gsap from 'gsap';
import { bus } from '../core/EventBus.js';
import { BOUNDS, DISTRICTS, TRAM_STOPS, TRAM2_STOPS, TRAM3_STOPS, SKY_STATIONS, DISTRICT_INFO } from '../data/layout.js';
import { FEATURED_PROJECTS, ARCHIVE } from '../data/projects.js';
import { WEATHER } from '../systems/Weather.js';
import { PixelMap } from './PixelMap.js';

const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NP = '<span class="np">not provided</span>';
const RM = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const D = (d) => (RM.matches ? 0 : d); // motion duration, collapsed when the user prefers reduced motion
const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
const SERIF = '"Shippori Mincho", "Hiragino Mincho ProN", serif', SANS = '"Zen Kaku Gothic New", "Hiragino Sans", system-ui, sans-serif', MONO = '"DM Mono", ui-monospace, monospace';
const INK = '#221d19', PAPER = '#f7f0e0', RED = '#c8372d';
const SHEET_TITLES = { journal: 'Project Journal', map: 'City Map', settings: 'Settings', pause: 'Paused', credits: 'Credits', dossier: 'Dossier', reslog: 'Life log' };

export class UI {
  constructor(root, game) {
    this.root = root; this.game = game; this.open = null;
    root.innerHTML = `
      <div class="loading overlay" id="loading" role="status" aria-live="polite">
        <div class="load-frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
        <p class="load-vert left" aria-hidden="true">まちは、いつも生きている</p>
        <p class="load-vert right" aria-hidden="true">二〇二六 · 第一版</p>
        <div class="load-inner">
          <div class="hanko big" aria-hidden="true"><span>楽</span></div>
          <h1 class="title">ever<span>land</span></h1>
          <p class="kana"><b>エバーランド</b> · a living miniature town</p>
          <div class="brush" aria-hidden="true"><i id="loadbar"></i></div>
          <div class="load-row"><span class="load-msg" id="loadmsg">Unfolding the town…</span><span class="load-pct" id="loadpct">0%</span></div>
        </div>
      </div>
      <div class="menu overlay hidden" id="menu">
        <div class="menu-card washi" role="dialog" aria-labelledby="menuTitle">
          <div class="menu-top"><div class="hanko small" aria-hidden="true"><span>楽</span></div><span class="menu-no">No. 2026 · 町の案内</span></div>
          <h1 class="title" id="menuTitle">ever<span>land</span></h1>
          <p class="kana">エバーランド</p>
          <p class="byline">Made by <b>Eeman Majumder</b> to showcase his projects · <a href="https://github.com/Eeman1113" target="_blank" rel="noopener">github.com/Eeman1113</a></p>
          <p class="tag">A small city that keeps living without you. Every building is a real project — glide over the roofs, watch the people, and click a door to look inside.</p>
          <div class="menu-actions">
            <button class="btn primary" data-act="start">Enter the town <span aria-hidden="true">→</span></button>
            <button class="btn" data-act="settings">Settings</button>
            <button class="btn" data-act="credits">Credits</button>
          </div>
          <dl class="keys" aria-label="Controls">
            <div><dt><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></dt><dd>glide</dd></div>
            <div><dt><kbd>Drag</kbd></dt><dd>pan</dd></div>
            <div><dt><kbd>Wheel</kbd></dt><dd>zoom</dd></div>
            <div><dt><kbd>Shift</kbd></dt><dd>faster</dd></div>
            <div><dt><kbd>Click</kbd></dt><dd>open building</dd></div>
            <div><dt><kbd>E</kbd></dt><dd>inspect nearby</dd></div>
            <div><dt><kbd>M</kbd></dt><dd>city map</dd></div>
            <div><dt><kbd>I</kbd></dt><dd>journal</dd></div>
            <div><dt><kbd>F</kbd> / <kbd>L</kbd></dt><dd>follow the resident / their life log</dd></div>
            <div><dt><kbd>Esc</kbd></dt><dd>pause</dd></div>
          </dl>
          <p class="menu-foot">Press <kbd>Enter</kbd> to begin</p>
        </div>
      </div>
      <div id="bubbles" aria-hidden="true"></div>
      <div class="rotate overlay" id="rotate" aria-live="polite">
        <div class="rotate-card"><div class="phone" aria-hidden="true"></div><b>Turn your phone sideways</b><p>everland is best in landscape.</p><button class="btn" data-act="fullscreen">Go fullscreen</button></div>
      </div>
      <div class="hud hidden" id="hud">
        <div class="hud-tl panel-lite washi">
          <div class="clock"><b id="hudTime">07:15</b><span id="hudPeriod">Morning</span></div>
          <div class="dayline" aria-hidden="true"><i id="hudSun"></i></div>
          <div class="hud-sub"><span id="hudDay">Day 1</span><span class="dot" aria-hidden="true">·</span><span id="hudWeather">☀ Clear</span></div>
          <div class="hud-district"><span id="hudDistJp">駅前</span><span id="hudDist">Station District</span></div>
        </div>
        <div class="hud-tr">
          <div class="mm-ring"><canvas id="minimap" aria-label="Minimap"></canvas><span class="mm-n" aria-hidden="true">N</span></div>
          <div class="mm-legend panel-lite"><span><i class="lg-f"></i>factory</span><span><i class="lg-d"></i>found</span><span><i class="lg-y"></i>you</span><button class="mm-open" data-act="map" aria-label="Open city map">Map <kbd>M</kbd></button></div>
        </div>
        <div class="hud-bl panel-lite" id="hudHint"><span class="k-only"><kbd>WASD</kbd> glide</span><span class="k-only"><kbd>Wheel</kbd> zoom</span><span class="k-only"><kbd>Click</kbd> building</span><span class="k-only"><kbd>M</kbd> map</span><span class="k-only"><kbd>I</kbd> journal</span><span class="t-only">Drag to glide · Pinch to zoom · Tap a building</span></div>
        <div class="hud-br panel-lite" id="hudStats" aria-hidden="true"></div>
        <div class="prompt hidden" id="prompt" role="button" tabindex="0"><kbd>E</kbd><span id="promptText"></span></div>
        <div class="touchbar" id="touchbar" aria-label="Touch controls">
          <button data-act="map" aria-label="City map">🗺<span>Map</span></button>
          <button data-act="journal" aria-label="Journal">📖<span>Journal</span></button>
          <button data-act="settings" aria-label="Settings">⚙<span>Settings</span></button>
          <button data-act="fullscreen" aria-label="Fullscreen">⛶<span>Full</span></button>
          <button data-act="pause" aria-label="Pause">⏸<span>Pause</span></button>
        </div>
        <div class="toast" id="toast" role="status" aria-live="polite"></div>
        <div class="citizen panel-lite washi hidden" id="citizen" aria-live="polite"></div>
      </div>
      ${['dossier', 'journal', 'map', 'settings', 'pause', 'credits', 'reslog'].map((id) => `<div class="sheet overlay hidden" id="${id}" role="dialog" aria-modal="true" aria-label="${SHEET_TITLES[id]}"></div>`).join('')}`;
    this.$ = (id) => root.querySelector('#' + id);
    root.addEventListener('click', (e) => this.onClick(e));
    root.addEventListener('keydown', (e) => this.onKey(e));
    // focus rings: show for keyboard navigation, hide for programmatic focus after pointer use
    addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key.startsWith('Arrow')) root.classList.add('kbd'); }, true);
    addEventListener('pointerdown', () => root.classList.remove('kbd'), true);
    // click on the dim backdrop (outside the paper) closes the sheet
    root.querySelectorAll('.sheet').forEach((s) => s.addEventListener('pointerdown', (e) => { if (e.target === s) this.closeSheet(); }));
    this.bubbles = new Map();
    const touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    document.documentElement.classList.toggle('touch', touch);
    root.querySelector('#prompt')?.addEventListener('click', () => this.game.interact());
    this.toastTimer = 0;
    this.journalTab = 'factories';
    this.mapView = { zoom: 1, cx: (BOUNDS.minX + BOUNDS.maxX) / 2, cz: (BOUNDS.minZ + BOUNDS.maxZ) / 2 };
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.introAnim();
  }

  introAnim() {
    if (RM.matches) return;
    const l = this.$('loading');
    gsap.fromTo(l.querySelector('.hanko'), { scale: 1.6, rotate: -14, opacity: 0 }, { scale: 1, rotate: -4, opacity: 1, duration: 0.7, ease: 'back.out(2.2)', delay: 0.1 });
    gsap.fromTo(l.querySelectorAll('.title, .kana, .brush, .load-row'), { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: 0.8, stagger: 0.09, ease: 'power3.out', delay: 0.35 });
    gsap.fromTo(l.querySelectorAll('.load-vert'), { opacity: 0 }, { opacity: 1, duration: 1.4, delay: 0.8 });
  }

  // ------------------------------------------------------------ loading / menu
  progress(p, msg) {
    const pct = Math.round(Math.max(0, Math.min(1, p)) * 100);
    this.$('loadbar').style.width = `${pct}%`; this.$('loadpct').textContent = `${pct}%`;
    if (msg) this.$('loadmsg').textContent = msg;
  }

  showMenu() {
    const l = this.$('loading'), m = this.$('menu');
    gsap.to(l, { opacity: 0, duration: D(0.8), delay: D(0.2), onComplete: () => l.classList.add('hidden') });
    m.classList.remove('hidden');
    const card = m.querySelector('.menu-card');
    gsap.fromTo(card, { y: 30, opacity: 0 }, { y: 0, opacity: 1, duration: D(1), delay: D(0.35), ease: 'power3.out' });
    gsap.fromTo(card.querySelectorAll('.menu-top, .title, .kana, .tag, .menu-actions, .keys > div, .menu-foot'), { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: D(0.6), stagger: D(0.04), delay: D(0.55), ease: 'power2.out' });
    setTimeout(() => { if (!this.game.started && !this.open) card.querySelector('[data-act="start"]')?.focus({ preventScroll: true }); }, RM.matches ? 0 : 900);
  }

  startGame() {
    if (this.mapBase) return;
    const m = this.$('menu');
    if (this.open) this.closeSheet(true);
    gsap.to(m, { opacity: 0, duration: D(0.7), onComplete: () => m.classList.add('hidden') });
    const hud = this.$('hud'); hud.classList.remove('hidden');
    gsap.fromTo(hud.querySelectorAll('.hud-tl, .hud-tr, .hud-bl, .hud-br'), { opacity: 0, y: -8 }, { opacity: 1, y: 0, stagger: D(0.08), duration: D(0.6), delay: D(0.4) });
    this.buildMinimapBase();
    this.toast('Welcome to everland. Glide anywhere and click a building to open its project.');
    document.activeElement?.blur?.();
  }

  onClick(e) {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act; bus.emit('ui', 'click');
    const G = this.game;
    switch (act) {
      case 'start': G.start(); break;
      case 'settings': this.openSheet('settings'); break;
      case 'pause': this.openSheet('pause'); break;
      case 'fullscreen': {
        const el = document.documentElement;
        const req = el.requestFullscreen || el.webkitRequestFullscreen;
        const done = () => screen.orientation?.lock?.('landscape').catch(() => {});
        if (!document.fullscreenElement && req) { try { const r = req.call(el); r?.then ? r.then(done).catch(() => {}) : done(); } catch { /* not allowed */ } }
        else if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
        break;
      }
      case 'credits': this.openSheet('credits'); break;
      case 'close': case 'resume': this.closeSheet(); break;
      case 'back': this.openSheet(this.returnTo || 'journal', { keepReturn: true }); break;
      case 'journal': this.openSheet('journal'); break;
      case 'map': this.openSheet('map'); break;
      case 'jtab': this.journalTab = b.dataset.v; this.renderJournal(true); break;
      case 'jdist': this.jDistrict = b.dataset.v; this.filterJournal(); break;
      case 'project': { const pb = G.world.projectBuildings[+b.dataset.i]; if (pb) { this.returnTo = 'journal'; this.openProject(pb.project, pb.district, true); } break; }
      case 'goto': { const pb = G.world.projectBuildings[+b.dataset.i]; if (pb) { G.player.pos.set(pb.door.x, G.player.pos.y, pb.door.z); G.player.clamp?.(); this.closeSheet(); this.toast(`Gliding to ${pb.project.name}.`, 2.5); } break; }
      case 'quality': G.setQuality(b.dataset.v); this.renderSettings(b); break;
      case 'weather': G.weather.set(b.dataset.v, b.dataset.v !== 'auto'); if (b.dataset.v === 'auto') G.weather.locked = false; this.renderSettings(b); break;
      case 'time': G.dayNight.timeScale = +b.dataset.v; G.save.settings.timeScale = +b.dataset.v; this.renderSettings(b); break;
      case 'skip': G.dayNight.hour = (G.dayNight.hour + 3) % 24; this.toast(`Skipped ahead to ${G.dayNight.timeString}.`, 2); break;
      case 'tilt': G.save.settings.tiltShift = !G.save.settings.tiltShift; this.renderSettings(b); break;
      case 'reset':
        if (!this.resetArmed) { this.resetArmed = true; b.textContent = 'Click again to confirm'; b.classList.add('armed'); clearTimeout(this.resetT); this.resetT = setTimeout(() => { this.resetArmed = false; if (this.open === 'settings') this.renderSettings(); }, 4000); }
        else { this.resetArmed = false; G.resetSave(); this.renderSettings(b); }
        break;
      case 'dossier': this.returnTo = 'journal'; this.openDossier(FEATURED_PROJECTS.find((p) => p.id === b.dataset.id), true); break;
      case 'track': G.trackFactory(b.dataset.id); this.closeSheet(); break;
      case 'zoom': this.zoomMap(b.dataset.v === 'in' ? 1.5 : b.dataset.v === 'out' ? 1 / 1.5 : 0); break;
    }
  }

  onKey(e) {
    if (!this.open) return;
    const sheet = this.$(this.open);
    if (e.key === 'Tab') { // keep focus inside the open sheet
      const f = [...sheet.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null);
      if (!f.length) return; const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
      else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
    }
    // text fields swallow game hotkeys (M / I / E / WASD); Esc still closes
    if (e.target.matches?.('input[type=search], input[type=text]')) {
      e.stopPropagation();
      if (e.key === 'Escape') { if (e.target.value) { e.target.value = ''; this.filterJournal(); } else this.closeSheet(); }
    }
    if (e.target.id === 'bigmap') {
      const k = e.key, step = 40 / (this.mapScale || 1);
      if (k === '+' || k === '=') this.zoomMap(1.5); else if (k === '-' || k === '_') this.zoomMap(1 / 1.5); else if (k === '0') this.zoomMap(0);
      else if (k.startsWith('Arrow')) { this.mapView.cx += k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0; this.mapView.cz += k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0; this.clampMapView(); this.mapDirty = true; e.preventDefault(); }
      else return;
      e.stopPropagation();
    }
  }

  // ------------------------------------------------------------ sheets
  openSheet(id, opts = {}) {
    if (this.open === id && !opts.force) { this.closeSheet(); return; }
    if (!this.open) this.lastFocus = document.activeElement;
    if (this.open) this.closeSheet(true, true);
    if (!opts.keepReturn && id !== 'dossier') this.returnTo = null;
    const el = this.$(id);
    if (id === 'journal') this.renderJournal();
    if (id === 'map') this.renderMap();
    if (id === 'settings') this.renderSettings();
    if (id === 'pause') this.renderPause();
    if (id === 'credits') this.renderCredits();
    if (id === 'reslog') this.renderResLog();
    el.classList.remove('hidden'); this.open = id;
    gsap.killTweensOf(el); gsap.fromTo(el, { opacity: 0 }, { opacity: 1, duration: D(0.3) });
    const paper = el.querySelector('.paper');
    gsap.fromTo(paper, { y: 22, rotate: -0.5, opacity: 0 }, { y: 0, rotate: 0, opacity: 1, duration: D(0.5), ease: 'power3.out', clearProps: 'transform' });
    // focus the first meaningful control (not the close button) so keyboard users land inside the sheet
    const target = paper.querySelector('[data-autofocus]') || paper.querySelector('.paper-body ' + FOCUSABLE) || paper.querySelector('.x');
    target?.focus({ preventScroll: true });
    bus.emit('ui', id === 'journal' || id === 'dossier' ? 'open' : 'select');
    this.$('menu')?.classList.toggle('behind', true);
    this.game.onSheet(id, true);
  }

  closeSheet(instant, switching) {
    if (!this.open) return;
    const el = this.$(this.open), id = this.open; this.open = null;
    gsap.killTweensOf(el);
    if (instant) el.classList.add('hidden');
    else gsap.to(el, { opacity: 0, duration: D(0.22), onComplete: () => { if (this.open !== id) el.classList.add('hidden'); } });
    if (id === 'map') { this.mapRO?.disconnect(); this.mapRO = null; }
    if (id === 'journal' || id === 'dossier') bus.emit('ui', 'close');
    if (!this.open) this.$('menu')?.classList.remove('behind');
    this.game.onSheet(id, false);
    if (!switching) {
      const lf = this.lastFocus; this.lastFocus = null;
      if (lf && lf.isConnected && lf !== document.body && this.root.contains(lf) && lf.offsetParent !== null) lf.focus({ preventScroll: true }); else document.activeElement?.blur?.();
    }
  }

  paper(title, jp, body, cls = '', extra = '') {
    const back = this.returnTo && cls === 'dossier' ? `<button class="back" data-act="back"><span aria-hidden="true">←</span> ${esc(SHEET_TITLES[this.returnTo] || 'Back')}</button>` : '';
    return `<div class="paper washi ${cls}">
      <header class="paper-head">${back}<span class="jp">${jp}</span><h2>${title}</h2>${extra}
        <button class="x" data-act="close" aria-label="Close (Esc)"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button></header>
      <div class="paper-body">${body}</div></div>`;
  }

  stamp(on) { return `<div class="stamp ${on ? 'on' : ''}" aria-label="${on ? 'Discovered' : 'Not yet discovered'}">発見<small>${on ? 'DISCOVERED' : 'UNVISITED'}</small></div>`; }

  openDossier(p, fromJournal) {
    if (!p) return;
    if (!fromJournal) this.returnTo = null;
    const el = this.$('dossier');
    const discovered = this.game.save.discovered.includes(p.id);
    const links = [p.website && `<a class="btn primary" href="${esc(p.website)}" target="_blank" rel="noopener">Visit website <span aria-hidden="true">↗</span></a>`, p.github && `<a class="btn" href="${esc(p.github)}" target="_blank" rel="noopener">GitHub repository <span aria-hidden="true">↗</span></a>`].filter(Boolean).join('');
    const chips = (a, soft) => (a?.length ? `<ul class="chips ${soft ? 'soft' : ''}">${a.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : NP);
    el.innerHTML = this.paper(esc(p.name), `${esc(p.jp)} · Featured factory`, `
      <div class="dossier-grid">
        <div class="dossier-main">
          <p class="sign">${esc(p.sign)}</p>
          <p class="desc">${esc(p.description)}</p>
          <div class="links">${links}</div>
        </div>
        <aside class="facts"><dl>
          <div><dt>Category</dt><dd>${esc(p.category)}</dd></div>
          <div><dt>Date</dt><dd>${p.year ? esc(p.year) : NP}</dd></div>
          <div><dt>Role</dt><dd>${p.role ? esc(p.role) : NP}</dd></div>
          <div><dt>Repository</dt><dd class="mono">${esc(p.repo)}</dd></div>
          <div><dt>Technologies</dt><dd>${chips(p.tech)}</dd></div>
          <div><dt>Topics</dt><dd>${chips(p.topics, true)}</dd></div>
          <div><dt>Achievements</dt><dd>${p.achievements ? esc(p.achievements) : NP}</dd></div>
        </dl></aside>
      </div>
      <p class="fine">All details come from the project list supplied by the owner. Fields marked “not provided” were not in that list and have not been filled in.</p>`, 'dossier', this.stamp(discovered));
    this.openSheet('dossier', { force: true, keepReturn: true });
  }

  openProject(p, district, fromJournal) {
    if (!fromJournal) this.returnTo = null;
    const el = this.$('dossier');
    const id = 'repo:' + p.name; const discovered = this.game.save.discovered.includes(id);
    const gh = p.noRepo ? null : `https://github.com/Eeman1113/${encodeURIComponent(p.name)}`;
    const links = [p.website && `<a class="btn primary" href="${esc(p.website)}" target="_blank" rel="noopener">Visit website <span aria-hidden="true">↗</span></a>`, gh && `<a class="btn" href="${gh}" target="_blank" rel="noopener">GitHub repository <span aria-hidden="true">↗</span></a>`].filter(Boolean).join('');
    const info = DISTRICT_INFO[district] || {};
    el.innerHTML = this.paper(esc(p.name), `${esc(info.jp || '')} · ${esc(info.name || district || '')}`, `
      <div class="dossier-grid">
        <div class="dossier-main">
          <p class="sign">${p.shipped2026 ? '★ SHIPPED IN 2026' : p.fork ? 'FORK · REFERENCE COPY' : 'REPOSITORY'}</p>
          <p class="desc">${p.description ? esc(p.description) : '<span class="np">No description on GitHub.</span>'}</p>
          <div class="links">${links || '<span class="np">No public link.</span>'}</div>
        </div>
        <aside class="facts"><dl>
          <div><dt>District</dt><dd>${esc(info.name || district)}</dd></div>
          <div><dt>${p.shipped2026 ? 'Shipped' : 'Created'}</dt><dd>${p.created ? esc(p.created) : NP}</dd></div>
          <div><dt>Language</dt><dd>${p.language ? esc(p.language) : NP}</dd></div>
          <div><dt>Role</dt><dd>${p.fork ? 'Fork (upstream project)' : p.noRepo ? 'Live app (no public repository)' : 'Owner'}</dd></div>
          <div><dt>Topics</dt><dd>${p.topics?.length ? `<ul class="chips soft">${p.topics.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : NP}</dd></div>
          <div><dt>Stars</dt><dd class="mono">★ ${p.stars ?? 0}</dd></div>
        </dl></aside>
      </div>
      <p class="fine">From the public GitHub repository list${p.shipped2026 ? ' and the owner\'s 2026 shipped-apps list' : ''}. Nothing here is invented.</p>`, 'dossier', this.stamp(discovered));
    this.openSheet('dossier', { force: true, keepReturn: true });
  }

  openArchive() {
    this.returnTo = null;
    const el = this.$('dossier');
    el.innerHTML = this.paper('Town Archive', '公民館 · 記録室', `
      <p class="desc lead">The community centre keeps a catalogue of other original work from the owner's repository list.</p>
      <ul class="archive">${ARCHIVE.map((a) => `<li><b>${esc(a.name)}</b><span>${esc(a.domain)}</span><span class="links-sm">${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">live ↗</a>` : ''}<a href="${esc(a.github)}" target="_blank" rel="noopener">repo ↗</a></span></li>`).join('')}</ul>`, 'dossier');
    this.openSheet('dossier', { force: true });
  }

  // ------------------------------------------------------------ journal
  renderJournal(keepFocus) {
    const g = this.game, d = g.save.discovered, tab = this.journalTab;
    const fFound = FEATURED_PROJECTS.filter((p) => d.includes(p.id)).length;
    const pbs = g.world.projectBuildings, pFound = pbs.filter((b) => d.includes('repo:' + b.project.name)).length;
    const tabs = [['factories', '概要', 'Overview', `${fFound}/${FEATURED_PROJECTS.length} factories`], ['projects', '全作品', 'All projects', `${pFound}/${pbs.length}`]];
    let body = '';
    if (tab !== 'projects') {
      const s = g.agents.stats();
      body = `<h3 class="first">Featured factories <small>${fFound} of ${FEATURED_PROJECTS.length} discovered</small></h3><ol class="factory-grid">${FEATURED_PROJECTS.map((p, i) => {
        const found = d.includes(p.id);
        return `<li class="fcard ${found ? 'found' : ''}"><span class="num">${String(i + 1).padStart(2, '0')}</span>
          <div class="fmeta"><b>${found ? esc(p.name) : 'Undiscovered'}</b><small>${found ? esc(p.category) : `${esc(p.jp)} · somewhere in town`}</small></div>
          ${found ? `<button class="btn tiny" data-act="dossier" data-id="${p.id}">Dossier</button>` : `<button class="btn tiny ghost" data-act="track" data-id="${p.id}">Show on map</button>`}</li>`;
      }).join('')}</ol>
        <h3>Every project in town</h3><div class="districts">${this.districtProgress()}</div>
        <h3>Citizens right now</h3>
        <dl class="ledger">${[['Citizens', s.total], ['Working', s.working], ['On the move', s.walking], ['Indoors', s.indoors], ['On trams', s.riding], ['Out of town', s.away]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
    } else {
      const by = new Map();
      pbs.forEach((b, i) => { if (!by.has(b.district)) by.set(b.district, []); by.get(b.district).push([b, i]); });
      const chips = [['all', 'All', pbs.length], ...[...by].map(([k, v]) => [k, DISTRICT_INFO[k]?.name || k, v.length])];
      this.jDistrict = this.jDistrict && (this.jDistrict === 'all' || by.has(this.jDistrict)) ? this.jDistrict : 'all';
      body = `<div class="jtools">
          <label class="search"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            <input type="search" id="jsearch" placeholder="Search ${pbs.length} projects — name, language, topic" aria-label="Search projects" autocomplete="off" spellcheck="false" value="${esc(this.jQuery || '')}" data-autofocus></label>
          <div class="dchips" role="group" aria-label="Filter by district">${chips.map(([k, n, c]) => `<button class="dchip ${this.jDistrict === k ? 'on' : ''}" data-act="jdist" data-v="${k}" aria-pressed="${this.jDistrict === k}">${esc(n)} <small>${c}</small></button>`).join('')}</div>
        </div>
        <p class="jcount" id="jcount" aria-live="polite"></p>
        <div class="plist">${[...by].map(([k, list]) => {
          const info = DISTRICT_INFO[k] || {}, f = list.filter(([b]) => d.includes('repo:' + b.project.name)).length;
          return `<section class="pgroup" data-d="${k}"><h4><span class="jp">${esc(info.jp || '')}</span>${esc(info.name || k)}<small>${f}/${list.length} visited</small></h4><ul>${list.map(([b, i]) => {
            const p = b.project, seen = d.includes('repo:' + p.name), key = `${p.name} ${p.language || ''} ${(p.topics || []).join(' ')} ${p.description || ''}`.toLowerCase();
            return `<li data-k="${esc(key)}"><button class="prow ${seen ? 'seen' : ''}" data-act="project" data-i="${i}"><i class="seal" aria-label="${seen ? 'visited' : 'not visited'}"></i><b>${esc(p.name)}</b>${p.shipped2026 ? '<em title="Shipped in 2026">★</em>' : ''}<small>${esc(p.language || '—')}</small></button><button class="go" data-act="goto" data-i="${i}" aria-label="Glide to ${esc(p.name)}" title="Glide there">→</button></li>`;
          }).join('')}</ul></section>`;
        }).join('')}</div>`;
    }
    const seal = `<div class="jseal" aria-label="${fFound + pFound} of ${FEATURED_PROJECTS.length + pbs.length} places discovered"><b>${fFound + pFound}</b><small>of ${FEATURED_PROJECTS.length + pbs.length}</small></div>`;
    this.$('journal').innerHTML = this.paper('Project Journal', '日誌 · Everything in town', `
      <div class="tabs" role="tablist">${tabs.map(([k, jp, n, c]) => `<button role="tab" class="tab ${tab === k ? 'on' : ''}" data-act="jtab" data-v="${k}" aria-selected="${tab === k}" ${tab === k ? '' : 'tabindex="-1"'}><span class="jp">${jp}</span>${n}${c ? `<small>${c}</small>` : ''}</button>`).join('')}</div>
      <div class="tabpanel" role="tabpanel">${body}</div>`, 'journal', seal);
    const tl = this.$('journal').querySelector('.tabs');
    tl.addEventListener('keydown', (e) => { // arrow keys move between tabs
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const order = tabs.map((t) => t[0]), i = Math.max(0, order.indexOf(this.journalTab)), n = order[(i + (e.key === 'ArrowRight' ? 1 : -1) + order.length) % order.length];
      this.journalTab = n; this.renderJournal(true); e.preventDefault();
    });
    if (tab === 'projects') {
      const inp = this.$('jsearch');
      inp.addEventListener('input', () => { this.jQuery = inp.value; this.filterJournal(); });
      this.filterJournal();
    }
    if (keepFocus) (this.$('journal').querySelector('.tab.on'))?.focus({ preventScroll: true });
  }

  filterJournal() {
    const el = this.$('journal'); if (!el) return;
    const q = (this.jQuery || '').trim().toLowerCase(), dist = this.jDistrict || 'all'; let n = 0;
    el.querySelectorAll('.dchip').forEach((c) => { const on = c.dataset.v === dist; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); });
    el.querySelectorAll('.pgroup').forEach((sec) => {
      const showD = dist === 'all' || sec.dataset.d === dist; let m = 0;
      sec.querySelectorAll('li').forEach((li) => { const ok = showD && (!q || li.dataset.k.includes(q)); li.hidden = !ok; if (ok) m++; });
      sec.hidden = !m; n += m;
    });
    const c = this.$('jcount'); if (c) c.textContent = n ? `${n} project${n === 1 ? '' : 's'}${q ? ` matching “${q}”` : ''}` : `No projects match “${q}”.`;
  }

  districtProgress() {
    const g = this.game, by = {};
    for (const b of g.world.projectBuildings) { const k = b.district; by[k] ??= { n: 0, f: 0 }; by[k].n++; if (g.save.discovered.includes('repo:' + b.project.name)) by[k].f++; }
    const total = g.world.projectBuildings.length, found = Object.values(by).reduce((s, v) => s + v.f, 0);
    return `<p class="progress-line">${found} / ${total} project buildings visited</p>` + Object.entries(by).map(([k, v]) => `<div class="drow"><span>${esc(DISTRICT_INFO[k]?.jp || '')}</span><b>${esc(DISTRICT_INFO[k]?.name || k)}</b><div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="${v.n}" aria-valuenow="${v.f}"><i style="width:${(v.f / v.n) * 100}%"></i></div><small>${v.f}/${v.n}</small></div>`).join('');
  }

  // ------------------------------------------------------------ settings / pause / credits
  renderSettings(focusFrom) {
    const G = this.game, st = G.save.settings, q = G.r.qualityName, w = G.weather.locked ? G.weather.state : 'auto', ts = +G.dayNight.timeScale;
    const opt = (act, v, cur, label) => { const on = String(cur) === String(v); return `<button class="seg ${on ? 'on' : ''}" data-act="${act}" data-v="${v}" aria-pressed="${on}">${label}</button>`; };
    const vol = (key, label, val) => `<div class="setting"><label for="vol-${key}">${label}</label><div class="range"><input type="range" id="vol-${key}" min="0" max="1" step="0.05" value="${val}" data-vol="${key}"><output for="vol-${key}">${Math.round(val * 100)}%</output></div></div>`;
    this.$('settings').innerHTML = this.paper('Settings', '設定', `
      <section class="sgroup"><h4>Display</h4>
        <div class="setting"><span class="lbl" id="l-gfx">Graphics</span><div class="segs" role="group" aria-labelledby="l-gfx">${opt('quality', 'low', q, 'Low')}${opt('quality', 'medium', q, 'Medium')}${opt('quality', 'high', q, 'High')}</div></div>
        <div class="setting"><span class="lbl" id="l-tilt">Miniature tilt-shift</span><div class="segs" role="group" aria-labelledby="l-tilt"><button class="switch ${st.tiltShift ? 'on' : ''}" data-act="tilt" role="switch" aria-checked="${!!st.tiltShift}" aria-labelledby="l-tilt"><i></i><span>${st.tiltShift ? 'On' : 'Off'}</span></button></div></div>
      </section>
      <section class="sgroup"><h4>Sound</h4>
        ${vol('master', 'Master volume', st.master)}${vol('bgm', 'Music (lo-fi)', st.bgm ?? 0.5)}${vol('music', 'Ambience', st.music)}${vol('sfx', 'Effects', st.sfx)}
      </section>
      <section class="sgroup"><h4>Time &amp; weather</h4>
        <div class="setting"><span class="lbl" id="l-time">Time speed</span><div class="segs" role="group" aria-labelledby="l-time">${[[0.5, '½×'], [1, '1×'], [3, '3×'], [8, '8×']].map(([v, l]) => opt('time', v, ts, l)).join('')}${[0.5, 1, 3, 8].includes(ts) ? '' : `<button class="seg on" aria-pressed="true" disabled title="Current speed (set elsewhere)">${+ts.toFixed(2)}×</button>`}</div></div>
        <div class="setting"><span class="lbl" id="l-wx">Weather</span><div class="segs" role="group" aria-labelledby="l-wx">${opt('weather', 'auto', w, 'Auto')}${Object.entries(WEATHER).map(([k, v]) => opt('weather', k, w, `<span aria-hidden="true">${v.icon}</span> ${v.label}`)).join('')}</div></div>
        <div class="setting"><span class="lbl">Time of day</span><div class="segs"><button class="seg" data-act="skip">Skip 3 hours <span aria-hidden="true">→</span></button></div></div>
      </section>
      <section class="sgroup"><h4>Save data</h4>
        <div class="setting"><span class="lbl">Discoveries</span><div class="segs"><button class="seg danger" data-act="reset">Reset discoveries</button><small class="hint">Clears your journal progress on this device.</small></div></div>
      </section>`, 'settings');
    this.$('settings').querySelectorAll('[data-vol]').forEach((inp) => inp.addEventListener('input', () => {
      st[inp.dataset.vol] = +inp.value; inp.nextElementSibling.textContent = `${Math.round(inp.value * 100)}%`; inp.style.setProperty('--v', inp.value); G.audio.applyVolumes(); G.persist();
    }));
    this.$('settings').querySelectorAll('[data-vol]').forEach((inp) => inp.style.setProperty('--v', inp.value));
    if (focusFrom?.dataset) { // keep keyboard focus on the control that was pressed
      const sel = `[data-act="${focusFrom.dataset.act}"]${focusFrom.dataset.v !== undefined ? `[data-v="${focusFrom.dataset.v}"]` : ''}`;
      this.$('settings').querySelector(sel)?.focus({ preventScroll: true });
    }
  }

  renderPause() {
    const g = this.game, d = g.save.discovered, w = WEATHER[g.weather.state];
    const fFound = FEATURED_PROJECTS.filter((p) => d.includes(p.id)).length, pFound = g.world.projectBuildings.filter((b) => d.includes('repo:' + b.project.name)).length;
    this.$('pause').innerHTML = this.paper('Paused', '一時停止 · a breath', `
      <p class="desc lead">The town holds its breath while you're away.</p>
      <dl class="pause-facts"><div><dt>Time</dt><dd>${esc(g.dayNight.timeString)} · Day ${g.dayNight.day}</dd></div><div><dt>Weather</dt><dd>${w ? `${w.icon} ${esc(w.label)}` : ''}</dd></div><div><dt>Factories</dt><dd>${fFound} / ${FEATURED_PROJECTS.length}</dd></div><div><dt>Projects</dt><dd>${pFound} / ${g.world.projectBuildings.length}</dd></div></dl>
      <div class="pause-menu">
        <button class="btn primary" data-act="resume" data-autofocus>Resume <kbd>Esc</kbd></button>
        <button class="btn" data-act="journal">Journal <kbd>I</kbd></button>
        <button class="btn" data-act="map">City map <kbd>M</kbd></button>
        <button class="btn" data-act="settings">Settings</button>
        <button class="btn" data-act="credits">Credits</button>
      </div>`, 'pause');
  }

  /** The resident's persistent life log (log.txt on the resident server), newest first; refreshes while open. */
  renderResLog() {
    const res = this.game.resident, name = res?.agent?.name || 'The resident';
    this.$('reslog').innerHTML = this.paper(`${esc(name)}'s life`, '日記 · the life log', `
      <p class="rl-sub" id="rlSub">Everything ${esc(name.split(' ')[0])} has done, thought and said: written on the server as it happens, whether or not anyone is watching.${res?.url ? ` <a href="${esc(res.url)}/lifelog" target="_blank" rel="noopener">Open the whole life: searchable log, his live brain, charts ↗</a>` : ''}</p>
      <ol class="rl-list" id="rlList"><li class="rl-empty">Reading the log…</li></ol>`, 'reslog');
    const load = async () => {
      if (this.open !== 'reslog' && this.rlLoaded) return;
      this.rlLoaded = true;
      const list = this.$('rlList'); if (!list) return;
      let data = null;
      if (res?.url) { const W = await import('../mind/Watcher.js'); data = await W.fetchLog(res.url, 500); }
      if (!data?.lines) { list.innerHTML = `<li class="rl-empty">${res?.url ? 'The resident server did not answer. Try again in a moment.' : 'The life log lives on the resident server; this page is not watching a hosted resident.'}</li>`; return; }
      const rows = data.lines.slice().reverse().map((l) => {
        const parts = l.split(' | '), wall = parts.length >= 3 ? parts[0] : '', game = parts.length >= 3 ? parts[1] : '', text = parts.length >= 3 ? parts.slice(2).join(' | ') : l;
        const sys = /^\[(server|groq|error)\]/.test(text), say = /says “|→ [^:]+: “|: “/.test(text), deep = /reflects:|story so far|while away|plans the day/.test(text);
        return `<li class="rl-row${sys ? ' sys' : ''}${say ? ' say' : ''}${deep ? ' deep' : ''}" title="${esc(wall)}"><time>${esc(game)}</time><span>${esc(text.replace(/^· /, ''))}</span></li>`;
      });
      const keepTop = list.parentElement?.scrollTop ?? 0;
      list.innerHTML = rows.join('') || '<li class="rl-empty">Nothing written yet.</li>';
      if (list.parentElement) list.parentElement.scrollTop = keepTop;
      clearTimeout(this.rlTimer); this.rlTimer = setTimeout(() => { if (this.open === 'reslog') load(); }, 5000);
    };
    this.rlLoaded = false; load();
  }

  renderCredits() {
    const a = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;
    this.$('credits').innerHTML = this.paper('Credits', '謝辞 · with thanks', `
      <dl class="credit-list">
        <div><dt>Engine</dt><dd>Built with ${a('https://threejs.org', 'three.js')}, ${a('https://gsap.com', 'GSAP')} and ${a('https://howlerjs.com', 'Howler.js')}.</dd></div>
        <div><dt>Models &amp; sounds</dt><dd>${a('https://kenney.nl', 'Kenney')} (CC0). Trees and bushes by Quaternius and Isa Lousberg (CC0, via Poly Pizza); the buses are Quaternius’ LowPoly Public Transport “Bus” and “SchoolBus” (CC0). Factory models: “Factory” by Poly by Google (CC-BY) and “Factory” by Robert Schlyter (CC-BY), via Poly Pizza.</dd></div>
        <div><dt>Textures</dt><dd>HDRIs and textures by ${a('https://polyhaven.com', 'Poly Haven')} (CC0).</dd></div>
        <div><dt>Pixel map</dt><dd>Drawn with the ${a('https://github.com/mankidev/codixel', 'codixel')} core (MIT).</dd></div>
        <div><dt>Type</dt><dd>Shippori Mincho, Zen Kaku Gothic New and DM Mono, via Google Fonts (SIL OFL).</dd></div>
        <div><dt>Trees &amp; sakura</dt><dd>Tree &amp; foliage generator from ${a('https://github.com/norio/tokyo-platform', 'tokyo-platform')} by norio (MIT).</dd></div>
        <div><dt>Water</dt><dd>Technique &amp; textures after Uber Stylized Water by MatrixRex and ${a('https://github.com/norio/three-stylized-water', 'three-stylized-water')} by norio (MIT).</dd></div>
        <div><dt>Original work</dt><dd>Japanese architecture, trams, stations, shrine, ambience audio and the lo-fi soundtrack are original procedural work made for this town.</dd></div>
        <div><dt>Made by</dt><dd>${a('https://github.com/Eeman1113', 'Eeman Majumder')} — every building is one of his projects.</dd></div>
      </dl>
      <p class="fine">Full list: assets/ATTRIBUTIONS.md</p>`, 'credits');
  }

  // ------------------------------------------------------------ maps
  buildMinimapBase() {
    this.pixelMap = new PixelMap(this.game);
    this.mapBase = this.pixelMap.canvas;
    const mm = this.$('minimap'); this.mmSize = 0; this.sizeMinimap(mm);
    addEventListener('resize', () => { this.mmSize = 0; this.dpr = Math.min(2, devicePixelRatio || 1); });
  }

  sizeMinimap(mm) {
    if (this.mmSize) return;
    const css = mm.clientWidth || 200; const dpr = this.dpr; this.mmSize = css * dpr;
    mm.width = css * dpr; mm.height = css * dpr; this.mmCss = css; this.mmDirty = true; // resizing clears the canvas
  }

  /**
   * Draw the pixel map. v = { cx, cz, scale (css px per metre), w, h (css px), dpr, full }.
   * The pixel layer is placed on device-pixel boundaries with smoothing off so every metre stays a crisp block.
   */
  drawMap(ctx, v) {
    const g = this.game, { cx, cz, scale, w, h, dpr, full } = v;
    const toX = (wx) => (wx - cx) * scale + w / 2, toY = (wz) => (wz - cz) * scale + h / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#16507f'; ctx.fillRect(0, 0, w, h); // open sea beyond the pixel map's island edge
    ctx.imageSmoothingEnabled = false;
    const ox = Math.round(toX(BOUNDS.minX) * dpr) / dpr, oy = Math.round(toY(BOUNDS.minZ) * dpr) / dpr;
    ctx.drawImage(this.mapBase, ox, oy, Math.round(this.pixelMap.W * scale * dpr) / dpr, Math.round(this.pixelMap.H * scale * dpr) / dpr);
    const disc = g.save.discovered, hits = [];
    // visited project buildings: small vermilion seal on the door
    if (full) for (const b of g.world.projectBuildings) {
      const X = toX(b.door.x), Y = toY(b.door.z); if (X < -10 || Y < -10 || X > w + 10 || Y > h + 10) continue;
      const seen = disc.includes('repo:' + b.project.name);
      if (seen || scale > 3) { ctx.fillStyle = seen ? RED : 'rgba(247,240,224,0.9)'; ctx.strokeStyle = 'rgba(34,29,25,0.8)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(X, Y, scale > 3 ? 3 : 2.2, 0, 7); ctx.fill(); if (scale > 3) ctx.stroke(); }
      hits.push({ x: X, y: Y, r: Math.max(6, scale * 2), kind: 'project', ref: b, label: b.project.name });
    }
    // featured factories: ink-bordered seals (gold = undiscovered, vermilion = found)
    for (const f of g.world.factories) {
      const found = disc.includes(f.project.id), tracked = g.tracked === f.project.id;
      const X = toX(f.gate.x), Y = toY(f.gate.z), r = full ? 7 : 4.5;
      ctx.fillStyle = 'rgba(20,14,8,0.35)'; ctx.fillRect(X - r + 1.5, Y - r + 2, r * 2, r * 2);
      ctx.fillStyle = found ? RED : '#f2c230'; ctx.strokeStyle = INK; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.rect(X - r, Y - r, r * 2, r * 2); ctx.fill(); ctx.stroke();
      if (full) { ctx.fillStyle = found ? '#fff6ec' : INK; ctx.font = `800 ${found ? 9 : 10}px ${SERIF}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(found ? '工' : '?', X, Y + 0.5); ctx.textAlign = 'left'; }
      if (tracked) { const pr = r + 6 + (RM.matches ? 0 : Math.sin(performance.now() / 220) * 2); ctx.strokeStyle = RED; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(X, Y, pr, 0, 7); ctx.stroke(); ctx.strokeStyle = 'rgba(255,246,236,0.8)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(X, Y, pr + 2, 0, 7); ctx.stroke(); }
      if (full) hits.push({ x: X, y: Y, r: 11, kind: 'factory', ref: f, label: found ? f.project.name : 'Undiscovered factory', prio: 1 });
    }
    if (full) this.drawLabels(ctx, toX, toY, v);
    // the resident: a gold star wherever they are (indoors and on the tram too), so they can always be found
    const ra = g.resident?.agent;
    if (ra) {
      const X = toX(ra.pos.x), Y = toY(ra.pos.z), R = full ? 8 : 5.5, pulse = RM.matches ? 0 : Math.sin(performance.now() / 300) * 1.2;
      ctx.save(); ctx.translate(X, Y);
      ctx.fillStyle = 'rgba(255, 207, 74, 0.28)'; ctx.beginPath(); ctx.arc(0, 0, R + 4 + pulse, 0, 7); ctx.fill();
      ctx.beginPath(); for (let k = 0; k < 10; k++) { const r = k % 2 ? R * 0.45 : R, an = -Math.PI / 2 + (k * Math.PI) / 5; ctx.lineTo(Math.cos(an) * r, Math.sin(an) * r); } ctx.closePath();
      ctx.fillStyle = '#ffcf4a'; ctx.strokeStyle = INK; ctx.lineWidth = 1.4; ctx.lineJoin = 'round'; ctx.fill(); ctx.stroke();
      if (full) { ctx.font = `700 12px ${SERIF}`; ctx.textBaseline = 'middle'; const t = ra.name; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(247,240,224,0.95)'; ctx.strokeText(t, R + 5, 0); ctx.fillStyle = INK; ctx.fillText(t, R + 5, 0); }
      ctx.restore();
      if (full) hits.push({ x: X, y: Y, r: 12, kind: 'resident', ref: ra, label: `${ra.name}: press L for the life log`, prio: 2 });
    }
    // player arrow with a soft view wedge
    // (following the resident with F: the arrow is them, so it points the way they're facing)
    const p = g.player.pos, yaw = g.following && ra ? ra.yaw : g.player.yaw; ctx.save(); ctx.translate(toX(p.x), toY(p.z)); ctx.rotate(-yaw + Math.PI);
    ctx.fillStyle = 'rgba(255,246,236,0.22)'; ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, full ? 34 : 26, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55); ctx.closePath(); ctx.fill();
    ctx.fillStyle = RED; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(6, 6); ctx.lineTo(0, 3); ctx.lineTo(-6, 6); ctx.closePath(); ctx.stroke(); ctx.fill();
    ctx.restore();
    if (full) this.mapHits = hits;
  }

  /**
   * One collision-aware layout pass for every map label. Priority: reserved markers & controls > district
   * plates > Hana Line stations > factory tags > tram stops > project names (zoomed in). A label that cannot
   * find a free slot is skipped — nothing is ever drawn on top of another label or marker.
   */
  drawLabels(ctx, toX, toY, v) {
    const g = this.game, { w: W, h: H, scale } = v, boxes = [];
    const hit = (b, pad = 3) => boxes.some((o) => b.x < o.x + o.w + pad && b.x + b.w + pad > o.x && b.y < o.y + o.h + pad && b.y + b.h + pad > o.y);
    const inside = (b) => b.x >= 4 && b.y >= 4 && b.x + b.w <= W - 4 && b.y + b.h <= H - 4;
    const place = (w, h, anchors, pad) => { for (const [x, y] of anchors) { const b = { x: Math.round(x), y: Math.round(y), w, h }; if (inside(b) && !hit(b, pad)) { boxes.push(b); return b; } } return null; };
    const around = (X, Y, w, h, rings = [9, 18, 30]) => { // candidate boxes radiating from a point (right, left, above, below, diagonals)
      const out = []; for (const d of rings) out.push([X + d, Y - h / 2], [X - w - d, Y - h / 2], [X - w / 2, Y - h - d], [X - w / 2, Y + d], [X + d * 0.75, Y - h - d * 0.6], [X + d * 0.75, Y + d * 0.6], [X - w - d * 0.75, Y - h - d * 0.6], [X - w - d * 0.75, Y + d * 0.6]);
      return out;
    };
    const leader = (X, Y, b) => { // hairline from the anchor to the nearest edge of a displaced label
      const nx = Math.max(b.x, Math.min(X, b.x + b.w)), ny = Math.max(b.y, Math.min(Y, b.y + b.h)); if (Math.hypot(nx - X, ny - Y) < 10) return;
      ctx.strokeStyle = 'rgba(34,29,25,0.7)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(nx, ny); ctx.stroke();
    };
    for (const r of this.mapReserve || []) boxes.push(r); // DOM controls overlaying the canvas
    for (const f of g.world.factories) boxes.push({ x: toX(f.gate.x) - 9, y: toY(f.gate.z) - 9, w: 18, h: 18 });
    boxes.push({ x: toX(g.player.pos.x) - 11, y: toY(g.player.pos.z) - 11, w: 22, h: 22 });
    // point features (stations, stops): their dots are drawn and reserved first so no plate can cover them
    const seenStop = new Set(), points = [];
    for (const st of SKY_STATIONS) points.push([toX(st.x), toY(st.z), `花 ${st.name.replace(' Station', '')}`, { bg: 'rgba(122, 36, 64, 0.94)', fg: '#fde9ee', dot: '#f29ab6' }]);
    for (const st of [...TRAM_STOPS, ...TRAM2_STOPS, ...(TRAM3_STOPS || [])]) { if (seenStop.has(st.name)) continue; seenStop.add(st.name); points.push([toX(st.x), toY(st.z), st.name, { bg: 'rgba(24, 34, 30, 0.92)', fg: '#f6efe0', dot: '#5fd39a' }]); }
    for (const [X, Y, , o] of points) {
      if (X < -20 || Y < -20 || X > W + 20 || Y > H + 20) continue;
      ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(X, Y, 4.2, 0, 7); ctx.fill(); ctx.fillStyle = o.dot; ctx.beginPath(); ctx.arc(X, Y, 3, 0, 7); ctx.fill();
      boxes.push({ x: X - 5, y: Y - 5, w: 10, h: 10 });
    }
    ctx.textBaseline = 'middle';
    const halo = (text, x, y, fill, stroke = 'rgba(247,240,224,0.92)', lw = 3) => { ctx.lineJoin = 'round'; ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.strokeText(text, x, y); ctx.fillStyle = fill; ctx.fillText(text, x, y); };
    // district plates (water gets an italic label floating on the river instead of a plate)
    for (const d of DISTRICTS) {
      const [x0, z0, x1, z1] = d.rect || [d.circle[0], d.circle[1], d.circle[0], d.circle[1]];
      const X = toX((x0 + x1) / 2), Y = toY((z0 + z1) / 2);
      if (X < -40 || Y < -40 || X > W + 40 || Y > H + 40) continue;
      if (d.id === 'river') {
        ctx.font = `italic 700 13px ${SERIF}`; const t = `${d.name} · ${d.jp}`, tw = ctx.measureText(t).width;
        const ax = toX(-75); const b = place(tw + 6, 18, [[ax - tw / 2, toY(66) - 9], [toX(-190) - tw / 2, toY(64) - 9], [toX(185) - tw / 2, toY(62) - 9], [X - tw / 2, Y - 9]], 2); if (!b) continue;
        halo(t, b.x + 3, b.y + 9.5, '#eaf6f6', 'rgba(20,60,96,0.85)', 3.5); continue;
      }
      ctx.font = `800 14px ${SERIF}`; const wEn = ctx.measureText(d.name).width;
      ctx.font = `700 9px ${SERIF}`; const wJp = ctx.measureText(d.jp).width;
      const w = Math.ceil(Math.max(wEn, wJp) + 28), h = 36;
      const cands = []; for (const [ox, oy] of [[0, 0], [0, -42], [0, 42], [-w * 0.62, 0], [w * 0.62, 0], [-w * 0.55, -42], [w * 0.55, -42], [-w * 0.55, 42], [w * 0.55, 42], [0, -84], [0, 84]]) cands.push([X + ox - w / 2, Y + oy - h / 2]);
      const b = place(w, h, cands); if (!b) continue;
      ctx.save(); ctx.shadowColor = 'rgba(10, 8, 20, 0.4)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
      ctx.fillStyle = 'rgba(247, 240, 224, 0.97)'; roundRect(ctx, b.x, b.y, w, h, 10); ctx.fill(); ctx.restore();
      ctx.strokeStyle = INK; ctx.lineWidth = 1.25; roundRect(ctx, b.x + 0.5, b.y + 0.5, w - 1, h - 1, 9.5); ctx.stroke();
      ctx.fillStyle = RED; ctx.fillRect(b.x + 8, b.y + h / 2 - 1.5, 3, 3); ctx.fillRect(b.x + w - 11, b.y + h / 2 - 1.5, 3, 3);
      ctx.textAlign = 'center'; const cx = b.x + w / 2;
      ctx.font = `700 9px ${SERIF}`; ctx.fillStyle = RED; ctx.fillText(d.jp, cx, b.y + 11);
      ctx.font = `800 14px ${SERIF}`; ctx.fillStyle = INK; ctx.fillText(d.name, cx, b.y + 24.5);
      ctx.textAlign = 'left';
    }
    // point labels share one routine: dot on the anchor, tag in the first free slot, leader if displaced
    const tag = (X, Y, text, { bg, fg, dot, font = `700 11px ${SANS}`, hgt = 18 }) => {
      if (X < -20 || Y < -20 || X > W + 20 || Y > H + 20) return;
      ctx.font = font; const w = Math.ceil(ctx.measureText(text).width + (dot ? 22 : 14));
      const b = place(w, hgt, around(X, Y, w, hgt)); if (!b) return;
      leader(X, Y, b);
      ctx.fillStyle = bg; roundRect(ctx, b.x, b.y, w, hgt, hgt / 2); ctx.fill();
      if (dot) { ctx.fillStyle = dot; ctx.beginPath(); ctx.arc(b.x + 9.5, b.y + hgt / 2, 3.2, 0, 7); ctx.fill(); }
      ctx.fillStyle = fg; ctx.fillText(text, b.x + (dot ? 17 : 7), b.y + hgt / 2 + 0.5);
    };
    const stations = points.slice(0, SKY_STATIONS.length), stops = points.slice(SKY_STATIONS.length);
    for (const [X, Y, t, o] of stations) tag(X, Y, t, o);
    for (const f of g.world.factories) {
      const found = g.save.discovered.includes(f.project.id), label = found ? f.project.name : 'Undiscovered';
      if (!found && scale < this.fitScale * 1.8) continue; // the gold “?” seal already says it; name tags appear on zoom
      tag(toX(f.gate.x), toY(f.gate.z), label, { bg: found ? 'rgba(200, 55, 45, 0.96)' : 'rgba(242, 194, 48, 0.97)', fg: found ? '#fff6ec' : INK, hgt: 17 });
    }
    for (const [X, Y, t, o] of stops) tag(X, Y, t, o);
    // zoomed in: name every project building in view
    if (scale > 2.6) {
      ctx.font = `500 10px ${MONO}`;
      for (const b of g.world.projectBuildings) {
        const X = toX(b.door.x), Y = toY(b.door.z); if (X < 0 || Y < 0 || X > W || Y > H) continue;
        const t = b.project.name.length > 22 ? b.project.name.slice(0, 21) + '…' : b.project.name, tw = Math.ceil(ctx.measureText(t).width) + 4;
        const bx = place(tw, 13, [[X + 5, Y - 6.5], [X - tw - 5, Y - 6.5], [X - tw / 2, Y - 18], [X - tw / 2, Y + 5]], 1); if (!bx) continue;
        halo(t, bx.x + 2, bx.y + 7, g.save.discovered.includes('repo:' + b.project.name) ? '#8f2018' : INK, 'rgba(247,240,224,0.95)', 3);
      }
    }
    ctx.textBaseline = 'alphabetic';
    this.labelBoxes = boxes; // exposed for layout checks
  }

  renderMap() {
    const el = this.$('map');
    const sw = (cls, label) => `<li><i class="sw ${cls}" aria-hidden="true"></i>${label}</li>`;
    el.innerHTML = this.paper('City Map', '地図 · live, 1 pixel = 1 metre', `
      <div class="map-wrap">
        <div class="map-stage" id="mapStage">
          <canvas id="bigmap" tabindex="0" aria-label="City map. Drag or use arrow keys to pan, scroll or plus and minus to zoom, click a marker to open it."></canvas>
          <div class="map-tip hidden" id="mapTip" role="tooltip"></div>
          <div class="map-ctrl" id="mapCtrl"><button data-act="zoom" data-v="in" aria-label="Zoom in">+</button><button data-act="zoom" data-v="out" aria-label="Zoom out">−</button><button data-act="zoom" data-v="fit" aria-label="Fit whole town" class="fit">⤢</button></div>
          <div class="map-scale" aria-hidden="true"><i id="mapScaleBar"></i><span id="mapScaleTxt">50 m</span></div>
        </div>
        <aside class="map-legend" aria-label="Legend">
          <h4>Legend</h4>
          <ul>
            ${sw('sw-you', 'You')}${sw('sw-fac', 'Featured factory')}${sw('sw-found', 'Factory · discovered')}${sw('sw-visit', 'Project · visited')}
            ${sw('sw-tram', 'Tram stop')}${sw('sw-hana', 'Hana Line station')}${this.game.resident ? sw('sw-res', `${esc(this.game.resident.agent?.name || 'The resident')} · <kbd>F</kbd> follow · <kbd>L</kbd> life log`) : ''}${sw('sw-people', 'Citizens, live')}${sw('sw-train', 'Trains &amp; trams, live')}${sw('sw-bus', 'Ever Bus lines · stops')}
          </ul>
          <p class="map-help"><kbd>Scroll</kbd> zoom · <kbd>Drag</kbd> pan · <kbd>Click</kbd> a marker to open it · zoom in to read every project name</p>
        </aside>
      </div>`, 'map');
    const cv = this.$('bigmap'), stage = this.$('mapStage');
    this.mapView.zoom = Math.max(1, this.mapView.zoom || 1);
    const size = () => {
      const r = stage.getBoundingClientRect(); const w = Math.max(200, Math.floor(r.width)), hh = Math.max(200, Math.floor(r.height));
      cv.style.width = w + 'px'; cv.style.height = hh + 'px'; cv.width = Math.round(w * this.dpr); cv.height = Math.round(hh * this.dpr);
      this.mapCss = { w, h: hh };
      const c = this.$('mapCtrl')?.getBoundingClientRect(), s = stage.querySelector('.map-scale')?.getBoundingClientRect();
      this.mapReserve = [c, s].filter(Boolean).map((q) => ({ x: q.left - r.left - 4, y: q.top - r.top - 4, w: q.width + 8, h: q.height + 8 }));
      this.clampMapView(); this.mapDirty = true;
    };
    this.mapRO?.disconnect(); this.mapRO = new ResizeObserver(size); this.mapRO.observe(stage); size();
    // pointer: drag to pan, wheel to zoom about the cursor, click a marker to open it, hover for a tooltip
    let drag = null;
    cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, cx: this.mapView.cx, cz: this.mapView.cz, moved: 0 }; cv.setPointerCapture(e.pointerId); cv.classList.add('grabbing'); });
    cv.addEventListener('pointermove', (e) => {
      if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.moved = Math.max(drag.moved, Math.hypot(dx, dy)); this.mapView.cx = drag.cx - dx / this.mapScale; this.mapView.cz = drag.cz - dy / this.mapScale; this.clampMapView(); this.mapDirty = true; }
      this.mapHover(e);
    });
    const end = (e) => { if (!drag) return; const click = drag.moved < 5; drag = null; cv.classList.remove('grabbing'); if (click) this.mapClick(e); };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', () => { drag = null; cv.classList.remove('grabbing'); });
    cv.addEventListener('pointerleave', () => this.$('mapTip')?.classList.add('hidden'));
    cv.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); this.zoomMap(Math.exp(-e.deltaY * 0.0022), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    cv.addEventListener('dblclick', (e) => { const r = cv.getBoundingClientRect(); this.zoomMap(2, e.clientX - r.left, e.clientY - r.top); });
  }

  get fitScale() { const c = this.mapCss || { w: 800, h: 760 }; return Math.min(c.w / this.pixelMap.W, c.h / this.pixelMap.H); }
  get mapScale() { return this.fitScale * this.mapView.zoom; }

  zoomMap(f, px, py) {
    const v = this.mapView, c = this.mapCss; if (!c) return;
    if (!f) { v.zoom = 1; v.cx = (BOUNDS.minX + BOUNDS.maxX) / 2; v.cz = (BOUNDS.minZ + BOUNDS.maxZ) / 2; this.mapDirty = true; return; }
    px ??= c.w / 2; py ??= c.h / 2;
    const s0 = this.mapScale, wx = v.cx + (px - c.w / 2) / s0, wz = v.cz + (py - c.h / 2) / s0; // keep the point under the cursor fixed
    v.zoom = Math.max(1, Math.min(7, v.zoom * f));
    const s1 = this.mapScale; v.cx = wx - (px - c.w / 2) / s1; v.cz = wz - (py - c.h / 2) / s1;
    this.clampMapView(); this.mapDirty = true;
  }

  clampMapView() {
    const v = this.mapView, c = this.mapCss; if (!c || !this.pixelMap) return; const s = this.mapScale;
    const hw = c.w / 2 / s, hh = c.h / 2 / s, mx = (BOUNDS.minX + BOUNDS.maxX) / 2, mz = (BOUNDS.minZ + BOUNDS.maxZ) / 2;
    v.cx = hw * 2 >= BOUNDS.maxX - BOUNDS.minX ? mx : Math.max(BOUNDS.minX + hw, Math.min(BOUNDS.maxX - hw, v.cx));
    v.cz = hh * 2 >= BOUNDS.maxZ - BOUNDS.minZ ? mz : Math.max(BOUNDS.minZ + hh, Math.min(BOUNDS.maxZ - hh, v.cz));
  }

  mapPick(e) {
    const r = this.$('bigmap').getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let best = null, bd = 1e9;
    for (const t of this.mapHits || []) { const d = Math.hypot(t.x - x, t.y - y) - (t.prio ? 4 : 0); if (d < t.r && d < bd) { bd = d; best = t; } }
    return best;
  }
  mapHover(e) {
    const t = this.mapPick(e), tip = this.$('mapTip'), cv = this.$('bigmap'); if (!tip) return;
    cv.classList.toggle('pointing', !!t);
    if (!t) { tip.classList.add('hidden'); return; }
    tip.textContent = t.label; tip.classList.remove('hidden');
    tip.style.transform = `translate(${Math.round(t.x)}px, ${Math.round(t.y - 14)}px) translate(-50%, -100%)`;
  }
  mapClick(e) {
    const t = this.mapPick(e); if (!t) return; const g = this.game;
    if (t.kind === 'factory') { if (g.save.discovered.includes(t.ref.project.id)) { this.returnTo = 'map'; this.openDossier(t.ref.project, true); } else { g.trackFactory(t.ref.project.id); this.mapDirty = true; } }
    else if (t.kind === 'project') { this.returnTo = 'map'; this.openProject(t.ref.project, t.ref.district, true); }
    else if (t.kind === 'resident') this.openSheet('reslog');
  }

  // ------------------------------------------------------------ per-frame HUD
  update(dt) {
    const g = this.game;
    if (!this.mapBase) return;
    const dn = g.dayNight;
    if (dn.timeString !== this.lastTime) {
      this.lastTime = dn.timeString; this.$('hudTime').textContent = dn.timeString; this.$('hudPeriod').textContent = dn.period; this.$('hudDay').textContent = `Day ${dn.day}`;
      this.$('hudSun').style.left = `${(dn.hour / 24) * 100}%`; this.$('hudSun').classList.toggle('moon', dn.hour < 5.5 || dn.hour > 19.5);
    }
    const w = WEATHER[g.weather.state]; if (w && w !== this.lastW) { this.lastW = w; this.$('hudWeather').textContent = `${w.icon} ${w.label}`; }
    const d = g.currentDistrict; if (d && d.id !== this.lastDistrict) { this.lastDistrict = d.id; this.$('hudDist').textContent = d.name; this.$('hudDistJp').textContent = d.jp; gsap.fromTo('#hudDist, #hudDistJp', { opacity: 0, x: -6 }, { opacity: 1, x: 0, duration: D(0.6) }); }
    const mm = this.$('minimap'); this.sizeMinimap(mm);
    const s = this.mmCss, pp = g.player.pos;
    // big map closed: only animate the minimap's window of the pixel map (scale 2 css px per metre, +margin)
    let view = null;
    if (this.open !== 'map') { const hw = s / 4 + 6, [px, py] = this.pixelMap.px(pp.x, pp.z); view = { x0: px - hw, y0: py - hw, x1: px + hw, y1: py + hw }; }
    const fresh = this.pixelMap.update(dt, view);
    const myaw = g.following && g.resident?.agent ? g.resident.agent.yaw : g.player.yaw;
    if (fresh || g.tracked || this.mmX !== pp.x || this.mmZ !== pp.z || this.mmYaw !== myaw || this.mmDirty) {
      this.mmX = pp.x; this.mmZ = pp.z; this.mmYaw = myaw; this.mmDirty = false;
      this.drawMap(mm.getContext('2d'), { cx: pp.x, cz: pp.z, scale: 2, w: s, h: s, dpr: this.dpr, full: false });
    }
    if (this.open === 'map' && (fresh || this.mapDirty || g.tracked)) {
      const bm = this.$('bigmap'); if (bm && this.mapCss) {
        this.mapDirty = false; const sc = this.mapScale;
        this.drawMap(bm.getContext('2d'), { cx: this.mapView.cx, cz: this.mapView.cz, scale: sc, w: this.mapCss.w, h: this.mapCss.h, dpr: this.dpr, full: true });
        const m = [10, 25, 50, 100, 200].find((q) => q * sc >= 56) || 200; this.$('mapScaleBar').style.width = `${Math.round(m * sc)}px`; this.$('mapScaleTxt').textContent = `${m} m`;
      }
    }
    this.statsT = (this.statsT || 0) - dt;
    if (this.statsT <= 0) {
      this.statsT = 0.5; const st = g.agents.stats(); const fps = g.fps | 0;
      this.$('hudStats').innerHTML = `<span><b>${st.total}</b> citizens</span><span><b>${st.visible}</b> nearby</span><span><b>${fps}</b> fps</span>`;
    }
    this.toastTimer -= dt; if (this.toastTimer < 0) this.$('toast').classList.remove('show');
    this.updateBubbles();
  }

  prompt(text) {
    const p = this.$('prompt');
    if (text) {
      if (this.$('promptText').textContent !== text) this.$('promptText').textContent = text;
      if (p.classList.contains('hidden')) { p.classList.remove('hidden'); gsap.fromTo(p, { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: D(0.25) }); }
    } else if (!p.classList.contains('hidden')) p.classList.add('hidden');
  }

  citizenCard(info) {
    const el = this.$('citizen'), hud = this.$('hud');
    if (!info) { if (!el.classList.contains('hidden')) { el.classList.add('hidden'); hud.classList.remove('has-card'); } return; }
    const pct = (v, inv) => Math.round((inv ? 1 - v : v) * 100);
    const bar = (label, v) => `<span>${label}</span><div class="need" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${v}"><i style="width:${v}%" class="${v < 30 ? 'low' : ''}"></i></div>`;
    const html = `<div class="cz-head"><span class="cz-av" aria-hidden="true">${esc(info.name[0] || '?')}</span><div><b>${esc(info.name)}</b><small>${esc(info.occupation)} · ${esc(info.personality)}</small></div></div><p>${esc(info.activity)}</p>
      <div class="needs">${bar('Fed', pct(info.needs.hunger, true))}${bar('Rested', pct(info.needs.energy))}${bar('Social', pct(info.needs.social, true))}</div>`;
    if (html !== this.lastCard) { this.lastCard = html; el.innerHTML = html; }
    if (el.classList.contains('hidden')) { el.classList.remove('hidden'); hud.classList.add('has-card'); gsap.fromTo(el, { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: D(0.3) }); }
  }

  toast(msg, t = 5) {
    const el = this.$('toast'); el.textContent = msg; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show'); this.toastTimer = t;
  }

  updateBubbles() {
    const g = this.game, cam = g.camera.cam, layer = this.$('bubbles');
    const live = new Set(), vw = innerWidth, vh = innerHeight;
    const list = [];
    // HUD panels are obstacles: a bubble that would sit under one is hidden instead of overlapping it
    const placed = [];
    if (!this.open && g.agents.agents.some((a) => a.view && a.chatText)) {
      // HUD rects are re-measured at most ~3x/s (getBoundingClientRect forces a layout after the bubble writes)
      const now = performance.now();
      if (!this.hudRects || now - this.hudRectsT > 300) {
        this.hudRectsT = now; this.hudRects = [];
        for (const sel of ['.hud-tl', '.hud-tr', '.hud-bl', '.hud-br', '#citizen:not(.hidden)', '#prompt:not(.hidden)', '#toast.show']) {
          const el = this.root.querySelector(sel); if (!el) continue; const r = el.getBoundingClientRect(); if (!r.width) continue;
          this.hudRects.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 + 0, w: r.width + 8, h: r.height + 8, hud: true });
        }
      }
      placed.push(...this.hudRects);
    }
    for (const a of g.agents.agents) {
      if (!a.view || !a.chatText || this.open) continue;
      const p = a.view.root.position.clone(); p.y += a.resident ? 2.55 : 2.3; p.project(cam);
      if (Math.abs(p.x) > 0.98 || Math.abs(p.y) > 0.98 || p.z > 1) continue;
      list.push([a, (p.x * 0.5 + 0.5) * vw, (-p.y * 0.5 + 0.5) * vh]);
    }
    list.sort((a, b) => b[2] - a[2]); // nearest the bottom first; later bubbles step upward to avoid overlaps
    for (const [a, x, y0] of list) {
      let b = this.bubbles.get(a.id);
      if (!b) { b = h('div', 'bubble'); layer.appendChild(b); this.bubbles.set(a.id, b); }
      if (b._long !== !!a.mindBubble) { b._long = !!a.mindBubble; b.classList.toggle('long', b._long); b._w = 0; } // the resident's (and their partners') lines wrap
      if (b.textContent !== a.chatText || !b._w) { b.textContent = a.chatText; b._w = b.offsetWidth; b._h = b.offsetHeight; }
      const bw = b._w || 80, bh = b._h || 22; let y = y0, ok = true;
      // boxes are centred on (x, y - bh/2) since the bubble hangs above its anchor
      const clash = (yy) => placed.find((q) => Math.abs(q.x - x) < (q.w + bw) / 2 + 4 && Math.abs(q.y - (yy - bh / 2)) < (q.h + bh) / 2 + 2);
      for (let k = 0; k < 4; k++) { const o = clash(y); if (!o) break; if (o.hud) { ok = false; break; } y = o.y - o.h / 2 - 3; }
      if (ok && (clash(y) || y0 - y > 60 || y - bh < 4)) ok = false; // at most one lift of ~60 px; otherwise skip this one
      b.classList.toggle('off', !ok);
      if (ok) placed.push({ x, y: y - bh / 2, w: bw, h: bh });
      b.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      b.classList.toggle('lifted', y !== y0);
      live.add(a.id);
    }
    for (const [id, b] of this.bubbles) if (!live.has(id)) { b.remove(); this.bubbles.delete(id); }
    this.updateResidentMark(layer, cam, vw, vh);
    if (g.resident && !this.rlHint) { this.rlHint = true; this.$('hudHint')?.insertAdjacentHTML('beforeend', `<span><kbd>F</kbd> follow ${esc(g.resident.agent?.name?.split(' ')[0] || 'resident')}</span><span><kbd>L</kbd> life log</span>`); }
  }

  /** A tiny pale star over the resident's head (local brain only) — easy to find if you know to look. */
  updateResidentMark(layer, cam, vw, vh) {
    const a = this.game.resident?.agent;
    let m = this.residentMark;
    if (!a) { if (m) { m.remove(); this.residentMark = null; } return; }
    if (!m) { m = this.residentMark = h('div', 'resident-mark'); m.textContent = '★'; layer.appendChild(m); }
    const v = a.view; let show = !!v && !this.open && !v.leaving;
    if (show) {
      const p = v.root.position.clone(); p.y += 2.05 * (a.size || 1); p.project(cam);
      show = Math.abs(p.x) < 0.98 && Math.abs(p.y) < 0.98 && p.z <= 1;
      if (show) m.style.transform = `translate(${((p.x * 0.5 + 0.5) * vw).toFixed(1)}px, ${((-p.y * 0.5 + 0.5) * vh).toFixed(1)}px) translate(-50%, -100%)`;
    }
    m.classList.toggle('off', !show);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
