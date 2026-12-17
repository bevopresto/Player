#!/bin/bash
# Player for Mac. Double-click this file to start the helper; it opens the Player in your browser.
# It runs the same app as start.bat on Windows, from the folder above this one.
cd "$(dirname "$0")/.." || exit 1
# Apps started from Finder don't see Homebrew's folder, so add it (Apple-chip and Intel Macs).
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
printf '\033]0;Player\007'
if ! command -v node >/dev/null 2>&1; then
  echo
  echo "  Node.js is not installed yet. Install it from nodejs.org (or: brew install node), then try again."
  echo
  read -n 1 -s -r -p "  Press any key to close."
  exit 1
fi
if ! command -v mpv >/dev/null 2>&1 && [ ! -x /Applications/mpv.app/Contents/MacOS/mpv ]; then
  echo
  echo "  Note: mpv is not installed, so films won't play and the music engine is off."
  echo "  To add it: brew install mpv   (then start Player again)"
  echo
fi
node server.js --open
echo
echo "  Player has stopped."
read -n 1 -s -r -p "  Press any key to close."
