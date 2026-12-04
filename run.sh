#!/bin/sh
# Start AcornEmu in the browser, optionally loading a game.
#   ./run.sh
#   ./run.sh ~/games/mygame.ssd
#   ./run.sh mygame.ssd model=electron roms=0 crt=0
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18 or newer is needed: https://nodejs.org/"
  exit 1
fi
exec node "$(dirname "$0")/tools/serve.mjs" --open "$@"
