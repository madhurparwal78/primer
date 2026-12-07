#!/bin/sh
# Prints the current public link. Quick tunnels can be deleted by Cloudflare at any time ("Tunnel not found");
# if that happened, restarts the tunnel (which issues a NEW link). For a link that never changes, set TUNNEL_TOKEN.
set -eu
C=primer-tunnel-1
url() { docker logs "$C" 2>&1 | grep -oE "https://[a-z0-9-]+\.trycloudflare\.com" | tail -1; }
# Judge by the most recent tunnel event only (older "not found" lines can predate a successful reconnect).
last=$(docker logs "$C" 2>&1 | grep -E "Registered tunnel connection|Tunnel not found" | tail -1 || true)
if ! docker ps --format '{{.Names}}' | grep -qx "$C" || echo "$last" | grep -q "Tunnel not found"; then
  echo "Tunnel was dropped by Cloudflare; restarting (the link will change)..." >&2
  docker restart "$C" >/dev/null 2>&1 || docker compose --profile app --profile tunnel up -d tunnel >/dev/null
  i=0; while [ $i -lt 30 ] && ! docker logs --since 1m "$C" 2>&1 | grep -q "Registered tunnel connection"; do sleep 2; i=$((i+1)); done
fi
url
