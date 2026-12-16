import './styles/main.css';
import { Game } from './core/Game.js';

const game = new Game(document.getElementById('world'), document.getElementById('ui'));
game.boot().catch((e) => { console.error(e); document.getElementById('ui').innerHTML = `<div class="fatal">The town failed to load: ${e.message}</div>`; });
window.__lala = game; // handy for debugging in the console
