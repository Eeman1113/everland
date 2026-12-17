#!/bin/bash
# everland resident: keep the server (port 5673) and its Cloudflare quick tunnel running. cron runs this every minute.
R="$HOME/everland/run"; mkdir -p "$R"
exec 9>"$R/keepalive.lock"; flock -n 9 || exit 0
cd "$HOME/everland/app" || exit 1
if ! pgrep -f "[n]ode server/resident-server.mjs" >/dev/null; then
  echo "$(date "+%F %T") starting resident" >> "$R/keepalive.log"
  PORT=5673 QUIET=1 nohup /usr/bin/node server/resident-server.mjs >> "$R/server.out" 2>&1 9>&- &
fi
if ! pgrep -f "[c]loudflared tunnel" >/dev/null; then
  echo "$(date "+%F %T") starting tunnel" >> "$R/keepalive.log"
  nohup "$HOME/everland/bin/cloudflared" tunnel --no-autoupdate --url http://localhost:5673 > "$R/tunnel.out" 2>&1 9>&- &
  for i in $(seq 1 30); do grep -q "https://[a-z0-9-]*\.trycloudflare\.com" "$R/tunnel.out" && break; sleep 1; done
fi
URL=$(grep -o "https://[a-z0-9-]*\.trycloudflare\.com" "$R/tunnel.out" 2>/dev/null | tail -1)
[ -n "$URL" ] && [ "$URL" != "$(cat "$R/tunnel.url" 2>/dev/null)" ] && { echo "$URL" > "$R/tunnel.url"; echo "$(date "+%F %T") tunnel url $URL" >> "$R/keepalive.log"; }
exit 0
