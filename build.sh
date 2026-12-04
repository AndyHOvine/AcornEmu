#!/bin/sh
# Build an itch.io package in dist/.
#   ./build.sh                                  package web/ as configured in web/config.js
#   ./build.sh ~/games/mygame.ssd               bundle a game (package named after the file)
#   ./build.sh mygame.ssd title="My Game" joykeys=1 --name mygame
#   ./build.sh --release                       minified package (run "npm install" once first)
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18 or newer is needed: https://nodejs.org/"
  exit 1
fi
exec node "$(dirname "$0")/tools/build.mjs" "$@"
