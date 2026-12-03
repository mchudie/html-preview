#!/usr/bin/env bash
set -euo pipefail

mode="${1:-test}"
case "$mode" in
  test|test-packaged) ;;
  *) echo "Expected test or test-packaged" >&2; exit 1 ;;
esac

# A window manager and session bus provide real desktop focus/capture behavior
# for Electron's native child views; Xvfb alone only provides a display server.
exec xvfb-run -a -s '-screen 0 1920x1080x24' dbus-run-session -- bash -c '
  set -euo pipefail
  mkdir -p artifacts/reports
  openbox >"artifacts/reports/${1}-openbox.log" 2>&1 &
  wm_pid=$!
  trap "kill $wm_pid 2>/dev/null || true" EXIT
  node scripts/ci.mjs "$1"
' -- "$mode"
