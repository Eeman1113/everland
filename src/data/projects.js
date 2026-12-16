// Project registry. Every text field below is copied from the owner's repository list (CSV supplied
// in the brief). Fields the list does not contain — year, role, achievements, images — are left null
// and rendered as "not provided" in the dossier. Nothing here is invented.
// `github` is derived from the account name in the list (github.com/Eeman1113/<repo>).

const GH = (repo) => `https://github.com/Eeman1113/${repo}`;

export const FEATURED_PROJECTS = [
  {
    id: 'rouged', slot: 'A', archetype: 'foundry', repo: 'rouged',
    name: 'rouged', sign: 'ROUGED FOUNDRY', jp: '鋳造所',
    category: 'Game Dev',
    description: 'A free browser FPS roguelike — DOOM-paced shooting with a Hades-style run structure. Every level, enemy, weapon, texture and sound is generated procedurally at runtime, so the game ships with literally zero asset files. Has seven multi-phase boss fights, 1-4 player co-op over a Node server, DualSense adaptive-trigger and gyro support, and an autopilot that can play the game itself.',
    topics: ['fps', 'roguelike', 'browser-game', 'procedural-generation', 'threejs', 'webgl', 'multiplayer', 'co-op'],
    tech: ['TypeScript', 'Three.js', 'Vite', 'WebGL', 'Web Audio API', 'Node.js', 'WebSockets', 'Gamepad API', 'GitHub Pages', 'itch.io'],
    website: 'https://eeman1113.github.io/rouged/', github: GH('rouged'),
    year: null, role: null, achievements: null, images: null,
  },
  {
    id: 'crimeradar', slot: 'B', archetype: 'radar', repo: 'crimeradar',
    name: 'crimeradar', sign: 'CRIMERADAR SURVEY WORKS', jp: '測量所',
    category: 'Civic Tech / Data Viz',
    description: "A ward-level safety map covering 43 Indian cities across 28 states and 6 union territories, in 13 languages. Per-area risk scores are derived from real city-aggregate crime totals published by NCRB and state-police annual reports, then shaded onto a MapLibre heatmap with a night-time risk multiplier, a women's-safety filter and a 'use my location' jump.",
    topics: ['civic-tech', 'crime-data', 'india', 'mapping', 'public-safety', 'open-data', 'ncrb', 'i18n', 'gis'],
    tech: ['TypeScript', 'Next.js', 'MapLibre GL', 'GeoJSON', 'Recharts', 'Tailwind CSS', 'GitHub Pages'],
    website: 'https://eeman1113.github.io/crimeradar/', github: GH('crimeradar'),
    year: null, role: null, achievements: null, images: null,
  },
  {
    id: 'openwspr', slot: 'C', archetype: 'acoustics', repo: 'openwspr',
    name: 'openwspr', sign: 'OPENWSPR ACOUSTICS', jp: '音響工房',
    category: 'Dev Tools / Audio ML',
    description: 'Local, real-time speech-to-text for your machine, written in Rust on top of whisper.cpp — no cloud, no accounts, no per-minute billing. Ships three binaries: a headless hotkey-dictation daemon that types transcribed speech into whatever app you\'re in, a menu-bar app with a floating live-partials pill, and an MCP server that exposes your meetings and dictations to Claude Desktop, Claude Code or ChatGPT. Includes a meeting notetaker with per-speaker diarization.',
    topics: ['speech-to-text', 'whisper', 'dictation', 'rust', 'mcp-server', 'local-first', 'privacy', 'meeting-notes'],
    tech: ['Rust', 'whisper.cpp', 'MCP', 'CMake', 'Homebrew', 'macOS'],
    website: null, github: GH('openwspr'),
    year: null, role: null, achievements: null, images: null,
  },
  {
    id: 'mlfs', slot: 'D', archetype: 'greenhouse', repo: 'MLFS',
    name: 'MLFS — Machine Learning From Scratch', sign: 'MLFS LEARNING LAB', jp: '学習研究所',
    category: 'Education / ML',
    description: "'Machine Learning From Scratch' — a 69-page book, plus an interactive web edition at mlfs.online where every algorithm in the book is a live, runnable Python cell. Real numpy executes in the browser through Pyodide, so you can watch gradient descent fit a line, drag a logistic decision boundary, step k-means one iteration at a time, or crank a polynomial's degree until the model overfits into a pretzel.",
    topics: ['machine-learning', 'book', 'education', 'from-scratch', 'interactive-learning', 'pyodide', 'latex'],
    tech: ['TypeScript', 'Next.js', 'Pyodide', 'Python', 'NumPy', 'LaTeX', 'Tailwind CSS', 'KaTeX'],
    website: 'https://mlfs.online', github: GH('MLFS'),
    year: null, role: null, achievements: null, images: null,
  },
  {
    id: 'race', slot: 'E', archetype: 'garage', repo: 'race_in_progress',
    name: 'race_in_progress', sign: 'RACE IN PROGRESS GARAGE', jp: '整備工場',
    category: 'Game Dev / Simulation',
    description: 'A browser vehicle simulator with real rigid-body physics, driving laser-scanned-style GLB models of the Nürburgring (Nordschleife and GP), Spa and Suzuka. Three.js renders, Rapier3D handles the vehicle dynamics, and extracted racing-line JSON gives the ideal path around each circuit. Cars are built from scratch in code, mesh by mesh, with real attention to silhouette (sloped glass, layered body, tapered cabin).',
    topics: ['racing-game', 'threejs', 'rapier3d', 'physics-simulation', 'nurburgring', 'webgl', 'vehicle-dynamics'],
    tech: ['JavaScript', 'Three.js', 'Rapier3D', 'Vite', 'WebGL', 'GLB/glTF', 'HDR'],
    website: null, github: GH('race_in_progress'),
    year: null, role: null, achievements: null, images: null,
  },
  {
    id: 'bharatvarta', slot: 'F', archetype: 'press', repo: 'Bharat_Varta',
    name: 'Bharat Varta', sign: 'BHARAT VARTA PRESS', jp: '印刷所',
    category: 'News / Editorial Web',
    description: 'A daily Indian front page that reads like a broadsheet from 1918. It aggregates live RSS from 300+ Indian outlets and re-rolls the whole page layout on every single request through a seeded rule-based band engine — same typographic rules, a different arrangement every refresh. Set in Libre Caslon with real multi-column flow and drop caps.',
    topics: ['news-aggregator', 'rss', 'india', 'vintage-design', 'newspaper', 'typography'],
    tech: ['TypeScript', 'Next.js', 'RSS', 'Tailwind CSS', 'Vercel'],
    website: 'https://bharatvarta.vercel.app', github: GH('Bharat_Varta'),
    year: null, role: null, achievements: null, images: null,
  },
  {
    id: 'chronica', slot: 'G', archetype: 'observatory', repo: 'chronica',
    name: 'chronica', sign: 'CHRONICA OBSERVATORY', jp: '年代記天文台',
    category: 'Simulation / Game Dev',
    description: 'An emergent ASCII civilization simulator that runs as one self-contained HTML file — no build step, no server. A procedurally generated continent gets settled by clans who farm, marry, raise children, trade, pray, rebel and go to war; kingdoms rise and fall, religions spread along trade roads, and every event is written into a searchable chronicle. Being rebuilt as a deterministic Rust engine where every plant, animal and person is simulated individually.',
    topics: ['simulation', 'civilization', 'ascii', 'procedural-generation', 'emergent-gameplay', 'worldbuilding', 'agent-based-simulation'],
    tech: ['JavaScript', 'HTML5 Canvas', 'Rust'],
    website: null, github: GH('chronica'),
    year: null, role: null, achievements: null, images: null,
  },
  {
    id: 'daath', slot: 'H', archetype: 'clinic', repo: 'dental_study',
    name: "Daath (dental_study)", sign: 'DAATH DIAGNOSTICS LAB', jp: '診断研究所',
    category: 'AI/ML Research / Healthcare',
    description: "'Daath' — a two-stage AI pipeline that finds dental cavities in ordinary intraoral photographs. A YOLO11m detector locates candidate lesions, then MedGemma (LoRA fine-tuned on the same dataset and GGUF-quantized to run in Ollama) writes a verdict and a rationale for each crop. Trained on a deliberately patient-safe, occlusal-only split so no patient leaks between train/val/test, and evaluated end-to-end on 332 held-out images with every rendered panel published.",
    topics: ['medical-ai', 'caries-detection', 'object-detection', 'yolo', 'medgemma', 'vision-language-model', 'lora', 'medical-imaging'],
    tech: ['Python', 'Jupyter', 'YOLO11', 'Ultralytics', 'MedGemma', 'LoRA/PEFT', 'Hugging Face', 'GGUF', 'Ollama', 'PyTorch'],
    website: null, github: GH('dental_study'),
    year: null, role: null, achievements: null, images: null,
  },
];

// The Community Centre houses an archive of further original work (name / domain / live URL from the list).
export const ARCHIVE = [
  ['Tetris_Gym_Web', 'Game Dev / Emulation', 'https://eeman1113.github.io/Tetris_Gym_Web/'],
  ['speed', 'Mobile / Fitness Web App', 'https://eeman1113.github.io/speed/'],
  ['roughhouse', 'Design Tooling / CAD', 'https://eeman1113.github.io/roughhouse/'],
  ['Readers', 'AI Multi-agent / Publishing', null],
  ['harley', 'Mobile App / Reverse Engineering', null],
  ['Eridian.', 'Computer Vision Research', null],
  ['ecosystem', 'Simulation / Artificial Life', 'https://eeman1113.github.io/ecosystem/'],
  ['fimsh', 'Simulation / Artificial Life', 'https://eeman1113.github.io/fimsh/'],
  ['therestory', 'Education / Content Platform', 'https://eeman1113.github.io/therestory/'],
  ['mazeology', 'Game Dev / Puzzle', 'https://eeman1113.github.io/mazeology/'],
  ['Around_Us', 'Game Dev / Geospatial', 'https://around-us-one.vercel.app'],
  ['likho', 'ML / Generative Art', 'https://likho-three.vercel.app'],
  ['dynamix', 'HCI Research / AI', 'https://eeman1113.github.io/dynamix/'],
  ['AutoCars', 'Simulation / AI', null],
  ['Hivemind', 'AI Multi-agent / Research', null],
  ['pub', 'Reading / Productivity App', null],
  ['dress', 'Web Scraping / E-commerce', 'https://dress-eosin.vercel.app'],
  ['playothello.online', 'Game Dev / AI', 'https://playothello.online/'],
  ['infiwrite', 'Writing Tool / Creative', 'https://eeman1113.github.io/infiwrite/'],
  ['Kagaz', 'Generative AI / Creative', 'https://eeman1113.github.io/Kagaz/'],
  ['home', 'AI Agents / Research', null],
  ['PyFlashlight', 'ML Systems / Education', null],
  ['rust_grammar', 'NLP Library / Backend', null],
  ['ghar', 'Maps / Navigation', null],
].map(([name, domain, url]) => ({ name, domain, url, github: GH(name) }));

// Dates come from GitHub (repo creation) or the owner's 2026 shipped-apps list.
import REPOS from './repos.json';
for (const p of FEATURED_PROJECTS) {
  const r = REPOS.find((q) => q.name.toLowerCase() === p.repo.toLowerCase());
  if (r?.created) p.year = r.shipped2026 ? `Shipped ${r.created}` : `Created ${r.created}`;
}
