# The hosted resident: Takeshi, 24/7

The resident lives on a server around the clock, whether or not anyone has everland open. Browser tabs only
**watch**: they read a public, read-only presence feed, and the normal in-browser sim acts it out.

**Open it: http://38.247.185.120:5673** (the whole game, with Takeshi live in it; plain HTTP, port 5673)
- HTTPS alternative: https://singh-courses-duties-privilege.trycloudflare.com (Cloudflare quick tunnel → the same port)
- The server also serves the game: the `vite build` output in `dist/` (or `WEB_DIR`). The page detects that its own origin is the
  resident server and watches the feed from there. After changing the game, run `npm run build` and rsync `dist/` to `~/everland/app/dist/`.

## Routes (GET only, CORS `*`)
| Route | Returns |
|---|---|
| `/api/brain/health` | `{ ok, mode: 'hosted' }` |
| `/api/brain/world` | `{ clock }`: the authoritative game clock |
| `/api/brain/log?lines=N` | `{ name, lines }`: the last N lines of `log.txt` (the page's <kbd>L</kbd> life log) |
| `/api/brain/presence` | where the resident is, what they're doing, their trip, chat partner and recent speech bubbles (format in `TOWN_FORMAT.md`) |

Nothing over HTTP can write: no state, no chat, no budget. The Groq keys stay in `.env` on the server.

## Files
- `resident-server.mjs`: the always-on runtime. It runs the Mind (`src/mind/Mind.js`) and an abstract body at 10 Hz, saves `.everland-brain/state.json` every 20 s and on shutdown, and writes **`.everland-brain/log.txt`**, the human-readable life log (append-only since the first day, never rotated).
- `abstract-body.mjs`: the town without three.js, built from `town.json` (travel times, needs, wages, bills, the crowd, weather). Trips are physical: as long as the watched body needs to walk, ride his scooter or take the town's trams for real (model in its header and `TOWN_FORMAT.md`).
- `routes.json`: the browser's real A* route lengths between his places (measured on the navmesh), used to time trips.
- `brain-core.mjs`: the Groq proxy (key × model rotation on rate-limit headers), shared with the dev plugin.
- `town.json`: the town exported from a dev page (`await __lala.exportTown()`).
- `deploy/keepalive.sh`: cron runs it every minute and at boot. It starts the server and the tunnel if either isn't running.
- `deploy/update.sh`: restarts the server on new code without a seam in the life (below).

## Server layout (`administrator@38.247.185.120`, user space, no root)
```
~/everland/app/                  this repo's runtime files + .env (GROQ_API_KEYS) + .everland-brain/
~/everland/bin/cloudflared       Cloudflare's tunnel binary
~/everland/keepalive.sh          = server/deploy/keepalive.sh
~/everland/run/                  server.out, tunnel.out, tunnel.url (current public URL), keepalive.log
crontab:  * * * * * ~/everland/keepalive.sh   and   @reboot sleep 20 && ~/everland/keepalive.sh
```
Useful commands, run on the server:
```bash
tail -f ~/everland/app/.everland-brain/log.txt        # watch the life
cat ~/everland/run/tunnel.url                         # the current public URL
bash ~/everland/app/server/deploy/update.sh            # restart now, at a calm moment (same life continues)
```

## Update the deploy (from a dev machine)
```bash
rsync -az -e "ssh -p 2233" --relative package.json src/mind/ src/data/ src/simulation/Schedule.js server/ administrator@38.247.185.120:everland/app/
ssh -p 2233 administrator@38.247.185.120 'bash ~/everland/app/server/deploy/update.sh'   # new code, same life
```
`server/deploy/update.sh` runs on the server (user space) and makes the restart invisible in the resident's life:
1. waits for a calm moment (polls `/api/brain/presence`): not mid-conversation, and for the first half of the wait not
   on the way somewhere either; after `UPDATE_WAIT` seconds (default 180) it goes ahead anyway: everything survives;
2. holds `~/everland/run/keepalive.lock`, so cron's keepalive can't start a second copy meanwhile;
3. writes the marker `~/everland/run/updating` (the next boot can log "updated" instead of "start");
4. SIGTERMs the server (it saves `state.json` atomically) and waits for it to exit;
5. releases the lock and runs `~/everland/keepalive.sh` at once: the gap is about a second.

It never touches `.everland-brain/` (only the server appends to `log.txt`); its own notes go to `~/everland/run/update.log`.
On restore, the body carries on exactly: same activity and time left (no "hand over from habit" for a hosted save),
same trip mid-leg, holds and bubbles; it waits up to 30 s for the mind before deciding anything, and hands the mind
every event of those seconds (fares, wages). A conversation can't survive (the mind's half is in flight), so it ends
naturally ("… part (done)"). The mind's catch-up summary only runs for gaps over 1.5 game h, far above a restart.
If `keepalive.sh` itself changed: `cp ~/everland/app/server/deploy/keepalive.sh ~/everland/keepalive.sh` first.

Never copy a local `.everland-brain/` over the server's: the server's copy is the living one.

## The watching page
`src/mind/Watcher.js` makes the page watch the hosted resident at `HOSTED_URL`. Override it with `?resident=<url>`
(remembered per browser); `?resident=off` turns watching off. While watching, the town's clock and weather follow
the server. With no hosted resident reachable, a local `npm run dev` with `.env` falls back to the local brain.

## Caveat: the quick-tunnel URL
A free quick tunnel keeps its URL only while the `cloudflared` process lives. After a reboot or a tunnel crash
the URL changes: read it from `~/everland/run/tunnel.url` and update `HOSTED_URL`. For a permanent address, use
a named Cloudflare tunnel, which needs a Cloudflare account and a domain.

## Local testing
```bash
BRAIN_DIR=/tmp/brain-copy PORT=5674 node server/resident-server.mjs --dry   # canned fake LLM, no quota spent
```
