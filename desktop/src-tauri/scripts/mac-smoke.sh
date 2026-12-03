#!/usr/bin/env bash
# Launches a Monolith.app built with `--features qa` on a Mac (the CI runner), walks it through first
# run with scripts/mac-smoke.js, and saves screenshots plus logs. Nothing here asserts on pixels: the
# images are for a person to compare with the Windows app.
#
#   bash mac-smoke.sh <path/to/Monolith.app> <out-dir>
#
# The run starts from an EMPTY profile, so the app must be built with a QA identifier:
#   npx tauri build --debug --bundles app --features qa --config '{"identifier":"app.monolith.qa"}'
# The script refuses the production identifier, so it can never touch a real Monolith profile.
#
# The QA script writes "STEP <name>" markers to the trace log; this script takes a picture at each.
set -u

APP="${1:?path to Monolith.app}"
OUT="${2:?output directory}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
EXE="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist")"
ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist")"
if [ -z "$ID" ] || [ "$ID" = "app.monolith.desktop" ]; then
  echo "refusing to run: '$ID' is the production identifier and this script wipes the app's profile" >&2
  exit 2
fi
BIN="$APP/Contents/MacOS/$EXE"
LOG="$OUT/trace.log"
FAILED=0

{
  sw_vers
  uname -m
  system_profiler SPDisplaysDataType 2>/dev/null | grep -E 'Resolution|Chipset|Display Type' || true
  echo "--- Info.plist"
  /usr/libexec/PlistBuddy -c Print "$APP/Contents/Info.plist"
  echo "--- codesign"
  codesign -dv --verbose=2 "$APP" 2>&1 || true
  # What this macOS exposes about Focus (mac.rs reads these; a runner has no Focus on, so this only
  # shows which of them exist on this version).
  echo "--- focus probes"
  defaults read com.apple.controlcenter 2>&1 | grep -i focus || echo "(no Focus keys in com.apple.controlcenter)"
  defaults -currentHost read com.apple.controlcenter 2>&1 | grep -i focus || echo "(no Focus keys in the per-host com.apple.controlcenter)"
  ls -la "$HOME/Library/DoNotDisturb/DB" 2>&1 | head -8
} > "$OUT/system.txt" 2>&1

# A clean profile every run, away from any real one.
export MONOLITH_TRACE="$LOG"
export RUST_LOG="monolith_lib=debug,warn"
export MONOLITH_QA_SCRIPT="$HERE/mac-smoke.js"
rm -rf "$HOME/Library/Application Support/$ID" "$HOME/Library/WebKit/$ID" "$HOME/Library/Caches/$ID"
rm -f /tmp/monolith-smoke.pdf

windows() {
  osascript -l JavaScript -e '
    ObjC.import("CoreGraphics");
    const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
    const mine = all.filter((w) => /^monolith$/i.test(w.kCGWindowOwnerName || ""));
    JSON.stringify(mine.map((w) => ({ id: w.kCGWindowNumber, name: w.kCGWindowName || "", layer: w.kCGWindowLayer, alpha: w.kCGWindowAlpha, bounds: w.kCGWindowBounds })));
  ' 2>/dev/null
}

# shot <name>: the whole screen, plus the largest Monolith window on its own.
shot() {
  local name="$1"
  screencapture -x "$OUT/$name.png" 2>>"$OUT/screencapture.err" || echo "screencapture failed for $name" | tee -a "$OUT/problems.txt"
  local list id
  list="$(windows)"
  echo "$name $list" >> "$OUT/windows.txt"
  id="$(printf '%s' "$list" | python3 -c 'import json,sys
try:
    ws=[w for w in json.load(sys.stdin) if w["layer"]==0]
    ws.sort(key=lambda w:-(w["bounds"]["Width"]*w["bounds"]["Height"]))
    print(ws[0]["id"] if ws else "")
except Exception:
    print("")' 2>/dev/null)"
  if [ -n "$id" ]; then
    screencapture -x -l "$id" "$OUT/$name.window.png" 2>>"$OUT/screencapture.err" || true
  fi
}

"$BIN" > "$OUT/stdout.log" 2>&1 &
PID=$!
echo "launched $BIN (pid $PID)"

sleep 4
shot 00-early

# Follow the QA script: one picture per "STEP <name>" line, until "STEP done" (or 6 minutes).
SEEN=0
N=0
END=$((SECONDS + 360))
DONE=0
while [ $SECONDS -lt $END ] && [ $DONE -eq 0 ]; do
  if ! kill -0 "$PID" 2>/dev/null; then echo "the app exited before the script finished" | tee -a "$OUT/problems.txt"; FAILED=1; break; fi
  TOTAL=$(grep -c 'STEP ' "$LOG" 2>/dev/null || true)
  TOTAL=${TOTAL:-0}
  while [ "$SEEN" -lt "$TOTAL" ]; do
    SEEN=$((SEEN + 1))
    STEP="$(grep 'STEP ' "$LOG" | sed -n "${SEEN}p" | sed -E 's/.*STEP ([a-z0-9-]+).*/\1/')"
    if [ "$STEP" = "done" ]; then DONE=1; break; fi
    N=$((N + 1))
    sleep 0.5
    shot "$(printf '%02d' "$N")-$STEP"
  done
  sleep 0.3
done
if [ $DONE -eq 0 ] && [ $FAILED -eq 0 ]; then echo "the QA script did not reach its last step" | tee -a "$OUT/problems.txt"; FAILED=1; fi
grep -q 'SMOKE-FAIL' "$LOG" 2>/dev/null && { echo "the QA script reported failures (see SMOKE-FAIL lines)" | tee -a "$OUT/problems.txt"; FAILED=1; }

{
  echo "--- process"
  ps -o pid,rss,%cpu,etime,command -p "$PID" 2>&1 || true
  echo "--- windows"
  windows
} > "$OUT/final.txt" 2>&1

# Quit the way a user would (Cmd+Q goes through the app's own flush), then make sure it is gone.
osascript -e "tell application id \"$ID\" to quit" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do kill -0 "$PID" 2>/dev/null || break; sleep 1; done
if kill -0 "$PID" 2>/dev/null; then echo "still running 12 s after Cmd+Q: killed" >> "$OUT/final.txt"; kill "$PID" 2>/dev/null || true; fi

[ -f /tmp/monolith-smoke.pdf ] && cp /tmp/monolith-smoke.pdf "$OUT/export.pdf"
# The Rust observer must have decoded the gateway's hello frame that the QA script provoked.
if grep -q 'platform macos' "$LOG" 2>/dev/null && ! grep -q 'discord: gateway op 10' "$LOG" 2>/dev/null; then
  echo "the gateway hello frame never reached the Rust observer" | tee -a "$OUT/problems.txt"; FAILED=1
fi
grep -q 'power event' "$LOG" 2>/dev/null && echo "(power events were seen)" >> "$OUT/final.txt"

echo "--- smoke lines"
grep -E '\[smoke' "$LOG" 2>/dev/null | tail -150 || true
echo "--- warnings and errors"
grep -E ' (WARN|ERROR) ' "$LOG" 2>/dev/null | tail -60 || true
[ -f "$OUT/problems.txt" ] && { echo "--- problems"; cat "$OUT/problems.txt"; }
ls -la "$OUT"
exit $FAILED
