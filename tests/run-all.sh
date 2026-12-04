#!/bin/bash
# Loopcatcher — full test suite.
#   ./run-all.sh            audio tests + stress test + all browser suites (~12 min)
#   ./run-all.sh --youtube  also runs a live YouTube check (needs internet)
# Uses a separate, temporary Chrome profile; your own Chrome is never touched.
set -u
cd "$(dirname "$0")"
TESTS="$(pwd)"
EXT="$(cd "../sampler chrome extension" && pwd)"
WORK="$TESTS/work"
mkdir -p "$WORK/e2e/site"
if [ ! -f "$WORK/e2e/site/track2.wav" ]; then
  echo "Generating test songs…"
  node mksite.mjs "$WORK/e2e/site" || exit 1
fi
python3 -I -m http.server 8765 --bind 127.0.0.1 --directory "$WORK/e2e/site" >/dev/null 2>&1 &
SERVER=$!
# stop the test server and delete the throwaway Chrome profiles when done (exported files are kept)
trap 'kill $SERVER 2>/dev/null; rm -rf "$WORK"/e2e/profile* "$WORK"/e2e/ext-*' EXIT
sleep 1

FAILED=()
run() {
  local name="$1"; shift
  echo; echo "=== $name ==="
  if "$@"; then echo "--- $name: OK"; else echo "--- $name: FAILED"; FAILED+=("$name"); fi
}
if [ "${1:-}" = "--youtube" ]; then
  run "Live YouTube check" node e2e-yt.mjs "$WORK" "$EXT"
fi
run "Audio analysis" node dsptest.mjs "$EXT"
run "Time-stretch + pitch engines" node warptest.mjs "$EXT"
run "FLAC / ZIP / markers / groove / best loop / chain" node phasec.mjs "$EXT"
run "Loop-length stress test" node stress.mjs "$WORK" "$EXT"
run "Accuracy benchmark (30 songs)" node bench.mjs "$EXT"
run "Browser: main suite" node e2e.mjs "$WORK" "$EXT"
run "Files from main suite" python3 -I checkfiles.py "$WORK/e2e/out"
run "Browser: extra suite" node e2e-extra.mjs "$WORK" "$EXT"
run "Files from extra suite" python3 -I checkfiles.py "$WORK/e2e/out-extra"
run "Browser: FX tail suite" node e2e-fx.mjs "$WORK" "$EXT"
run "Files from FX suite" python3 -I checkfiles.py "$WORK/e2e/out-fx"
run "Browser: site access, embeds, tab audio, pads, kit, exports, keyboard" node e2e-cd.mjs "$WORK" "$EXT"
run "Browser: updating an unpacked copy (1.0 → current, orphaned page scripts)" node e2e-update.mjs "$WORK" "$EXT"
run "Browser: playback (one Stop, one window plays at a time, move to a full tab)" node e2e-playback.mjs "$WORK" "$EXT"

echo
if [ ${#FAILED[@]} -eq 0 ]; then echo "ALL SUITES PASSED"; exit 0; fi
echo "FAILED: ${FAILED[*]}"; exit 1
