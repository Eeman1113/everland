#!/bin/bash
# everland resident: restart the server on new code without a visible seam in the resident's life.
# Runs ON the server (user space, no root), after the new files have been rsynced into ~/everland/app/:
#   ~/everland/app/server/deploy/update.sh          (or: bash server/deploy/update.sh from ~/everland/app)
#   UPDATE_WAIT=60 .../update.sh                    wait at most 60 s for a calm moment (default 180)
#
#   1. wait for a calm moment: GET /api/brain/presence until he is not mid-conversation and, ideally, not on the
#      way somewhere (after half the wait a trip is fine too: the trip survives the restart; after UPDATE_WAIT,
#      go ahead anyway: everything survives, a conversation just ends naturally)
#   2. hold the keepalive lock (~/everland/run/keepalive.lock), so cron's keepalive can't start a second copy
#   3. leave a marker (~/everland/run/updating) so the next boot can say "updated" instead of "start"
#   4. snapshot the brain before stopping: a copy of ~/everland/app/.everland-brain (state, log, archive, life/) goes
#      to ~/everland/brain-backups/<stamp>-pre-update/ (the last 10 are kept). Every file in it is written atomically
#      (tmp + rename) or append-only, so a copy taken while it runs is consistent per file (a torn last jsonl line is
#      tolerated on load)
#   5. SIGTERM the server: it saves .everland-brain/state.json (and life/*.json) atomically and exits; wait for that
#   6. release the lock and run ~/everland/keepalive.sh at once: the resident is back ~1-2 s later
# This script never writes, moves or rotates anything in .everland-brain/ (state.json, log.txt, life/): the server
# alone appends to log.txt. It only reads it to make the backup copy. Its own notes go to ~/everland/run/update.log.
set -u
R="$HOME/everland/run"; APP="$HOME/everland/app"; KEEP="$HOME/everland/keepalive.sh"
PORT="${PORT:-5673}"; WAIT="${UPDATE_WAIT:-180}"
NODE="${NODE:-/usr/bin/node}"; [ -x "$NODE" ] || NODE=$(command -v node)
PAT="[n]ode server/resident-server.mjs"   # the [n] keeps pgrep/pkill from matching their own command line
mkdir -p "$R"
note() { echo "$(date "+%F %T") $*" | tee -a "$R/update.log"; }

[ -x "$KEEP" ] || { note "update: $KEEP missing or not executable (cp $APP/server/deploy/keepalive.sh $KEEP)"; exit 1; }
(cd "$APP" && "$NODE" --check server/resident-server.mjs && "$NODE" --check server/abstract-body.mjs && "$NODE" --check src/mind/Mind.js \
  && for f in server/life/*/index.mjs; do "$NODE" --check "$f" || exit 1; done) \
  || { note "update: the new code doesn't parse; not restarting"; exit 1; }
BRAIN="$APP/.everland-brain"; BACK="$HOME/everland/brain-backups"
snapshot() { # a copy of the brain (read only from the live dir) → $BACK/<stamp>-pre-update/; keep the newest 10
  [ -d "$BRAIN" ] || { note "update: no brain at $BRAIN to back up"; return 0; }
  local dest="$BACK/$(date -u +%Y%m%d-%H%M%SZ)-pre-update"
  mkdir -p "$BACK" && cp -a "$BRAIN" "$dest.tmp" && mv "$dest.tmp" "$dest" \
    && note "update: brain backed up to $dest ($(du -sh "$dest" 2>/dev/null | cut -f1))" \
    || { note "update: BACKUP FAILED ($dest)"; rm -rf "$dest.tmp"; return 1; }
  ls -1d "$BACK"/*-pre-update 2>/dev/null | sort -r | tail -n +11 | while read -r old; do rm -rf -- "$old"; done
  return 0
}

# ---- 1. a calm moment
calm() { # 0 = calm enough; $1 = 1 → a trip is fine too
  local p; p=$(curl -fsS -m 3 "http://127.0.0.1:$PORT/api/brain/presence" 2>/dev/null) || return 0 # not answering: nothing to wait for
  echo "$p" | "$NODE" -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try { const p = JSON.parse(s), r = p.resident || {}, trip = r.state === "walking" || r.state === "riding";
        process.exit(p.chat ? 1 : trip && process.argv[1] !== "1" ? 1 : 0); } catch { process.exit(0); } });' "${1:-0}"
}
if pgrep -f "$PAT" >/dev/null; then
  t0=$(date +%s)
  while :; do
    el=$(( $(date +%s) - t0 ))
    if [ "$el" -ge "$WAIT" ]; then note "update: no calm moment in ${WAIT}s; going ahead (the life is saved either way)"; break; fi
    if calm $([ "$el" -ge $((WAIT / 2)) ] && echo 1 || echo 0); then note "update: calm moment after ${el}s"; break; fi
    sleep 1
  done
fi

# ---- 2. hold the keepalive lock (cron's keepalive.sh exits at once while we hold it)
exec 9>"$R/keepalive.lock"
for i in $(seq 1 30); do flock -n 9 && break; sleep 0.2; done # a keepalive run in progress takes well under a second

# ---- 3./4. marker, the backup, then SIGTERM, wait for the save and the exit
date +%s > "$R/updating"
snapshot || note "update: continuing without a backup (see above)"
PIDS=$(pgrep -f "$PAT" | tr '\n' ' ')
if [ -n "$PIDS" ]; then
  kill -TERM $PIDS 2>/dev/null
  for i in $(seq 1 100); do pgrep -f "$PAT" >/dev/null || break; sleep 0.1; done # ≤ 10 s; it normally takes ~0.3 s
  if pgrep -f "$PAT" >/dev/null; then note "update: still running after 10 s; not starting a second copy"; rm -f "$R/updating"; exit 1; fi
  note "update: stopped pid $PIDS (state saved on SIGTERM)"
else
  note "update: the server wasn't running"
fi

# ---- 6. back at once
exec 9>&- # release the lock: keepalive.sh takes it itself
"$KEEP"
for i in $(seq 1 50); do curl -fsS -m 1 "http://127.0.0.1:$PORT/api/brain/health" >/dev/null 2>&1 && break; sleep 0.1; done
if curl -fsS -m 2 "http://127.0.0.1:$PORT/api/brain/health" >/dev/null 2>&1; then note "update: back up (pid $(pgrep -f "$PAT" | tr '\n' ' '))"
else note "update: not answering yet; see $R/server.out (cron's keepalive retries every minute)"; fi
exit 0
