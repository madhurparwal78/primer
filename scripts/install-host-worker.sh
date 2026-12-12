#!/bin/sh
# Installs a launchd agent so the host worker (Claude Code / Codex CLI) survives terminal closes and restarts itself.
set -eu
DIR="$(cd "$(dirname "$0")/.." && pwd)"
NPM="$(command -v npm)"
PATHDIRS="$(dirname "$NPM")"
for c in claude codex; do p="$(command -v $c || true)"; [ -n "$p" ] && PATHDIRS="$PATHDIRS:$(dirname "$p")"; done
DEST="$HOME/Library/LaunchAgents/com.primer.worker.plist"
sed -e "s#__DIR__#$DIR#g" -e "s#__NPM__#$NPM#g" -e "s#__PATHDIRS__#$PATHDIRS#g" "$DIR/scripts/com.primer.worker.plist.template" > "$DEST"
launchctl bootout "gui/$(id -u)/com.primer.worker" 2>/dev/null || true
# bootstrap fails (error 5) outside the GUI login session, e.g. from an agent shell; load -w works there.
launchctl bootstrap "gui/$(id -u)" "$DEST" 2>/dev/null || launchctl load -w "$DEST"
echo "Installed $DEST; logs: $DIR/.worker.log"
