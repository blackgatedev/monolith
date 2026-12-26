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
# On your own Mac, set SMOKE_LOCAL=1: only Monolith's window is photographed (not the whole screen), and the
# probes that move the pointer and announce a screen lock to every running app are left out. The app then
# also starts without taking focus and keeps rendering while your own windows cover it (qa.rs). Utilities
# that quit an app when its last window closes end the run at the "close to the menu bar" step: exclude
# Monolith in them first.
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
  echo "--- reduce motion (CI images often turn it on; the intro then plays its calm version)"
  defaults read com.apple.universalaccess reduceMotion 2>&1 | head -2
  defaults read com.apple.Accessibility ReduceMotionEnabled 2>&1 | head -2
} > "$OUT/system.txt" 2>&1

# On CI only (never change someone's own accessibility settings): ask for full motion so the intro's
# WebGL scene is exercised. Ignored where macOS protects the setting.
if [ "${CI:-}" = "true" ]; then
  defaults write com.apple.universalaccess reduceMotion -bool false 2>/dev/null || true
  defaults write com.apple.Accessibility ReduceMotionEnabled -int 0 2>/dev/null || true
fi

# A clean profile every run, away from any real one.
export MONOLITH_TRACE="$LOG"
export RUST_LOG="monolith_lib=debug,warn"
export MONOLITH_QA_SCRIPT="$HERE/mac-smoke.js"
[ -z "${SMOKE_LOCAL:-}" ] || export MONOLITH_QA_QUIET=1
# "Save as" dialogs are skipped in QA builds: exports land here.
export MONOLITH_QA_SAVE_DIR="$OUT/exports"
mkdir -p "$MONOLITH_QA_SAVE_DIR"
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
  [ -n "${SMOKE_LOCAL:-}" ] || screencapture -x "$OUT/$name.png" 2>>"$OUT/screencapture.err" || echo "screencapture failed for $name" | tee -a "$OUT/problems.txt"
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

# While the cards are up: things only another process can show.
#  1. Screen lock / unlock reach the app at once even when it is not the active app (any process may
#     post these two distributed notifications).
#  2. A card that is not the key window still sees the pointer (its close button appears on hover),
#     and clicking that button does not make Monolith the active app.
# Posting pointer events needs the Accessibility permission, which CI images grant to osascript; where
# it is missing, part 2 is reported as skipped instead of failed.
probe_cards() {
  local P="$OUT/probe.txt"
  : > "$P"
  osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1
  sleep 1.2
  for name in com.apple.screenIsLocked com.apple.screenIsUnlocked; do
    osascript -l JavaScript -e "ObjC.import('Foundation'); \$.NSDistributedNotificationCenter.defaultCenter.postNotificationNameObjectUserInfoDeliverImmediately('$name', \$(), \$(), true);" >/dev/null 2>>"$P"
    sleep 0.8
  done
  for ev in lock unlock; do
    if grep -q "power event: $ev" "$LOG"; then echo "power event $ev: delivered while Finder was the active app" >> "$P"
    else echo "power event $ev was not delivered while another app was active" | tee -a "$P" "$OUT/problems.txt"; FAILED=1; fi
  done

  local card
  card="$(windows | python3 -c 'import json,sys
try:
    ws=[w for w in json.load(sys.stdin) if w["layer"]>0 and 300<=w["bounds"]["Width"]<=420 and w["bounds"]["Height"]>40]
    ws.sort(key=lambda w:w["bounds"]["Y"])
    b=ws[0]["bounds"]; print(int(b["X"]),int(b["Y"]),int(b["Width"]),int(b["Height"]))
except Exception:
    print("")' 2>/dev/null)"
  if [ -z "$card" ]; then echo "no card window found for the pointer probe" | tee -a "$P" "$OUT/problems.txt"; FAILED=1; return; fi
  set -- $card
  local cx=$(( $1 + $3 / 2 )) cy=$(( $2 + $4 / 2 )) bx=$(( $1 + $3 - 21 )) by=$(( $2 + 19 ))
  echo "card at $1,$2 size $3x$4; hovering $cx,$cy then clicking its close button at $bx,$by" >> "$P"
  osascript -l JavaScript -e "
    ObjC.import('CoreGraphics');
    const post = (type, x, y) => { const e = \$.CGEventCreateMouseEvent(\$(), type, {x: x, y: y}, 0); \$.CGEventPost(0, e); delay(0.25); };
    post(5, $cx - 40, $cy); post(5, $cx, $cy); post(5, $bx, $by); delay(0.5);
    post(1, $bx, $by); post(2, $bx, $by);
  " >/dev/null 2>>"$P"
  sleep 1.5
  local front
  front="$(osascript -l JavaScript -e "ObjC.import('AppKit'); \$.NSWorkspace.sharedWorkspace.frontmostApplication.localizedName.js" 2>>"$P")"
  echo "frontmost app after the click: ${front:-unknown}" >> "$P"
  if ! grep -q 'card saw the pointer' "$LOG"; then
    echo "skipped: no pointer event reached a card (event posting is probably not permitted on this machine)" >> "$P"
  else
    grep -q 'close button opacity=1' "$LOG" || { echo "hover did not reveal the card's close button" | tee -a "$P" "$OUT/problems.txt"; FAILED=1; }
    grep -q 'card click on close' "$LOG" || echo "note: the click on the close button was not seen by the card" >> "$P"
    if [ -n "$front" ] && [ "$front" != "Finder" ]; then echo "clicking a card made '$front' the active app (expected Finder to stay active)" | tee -a "$P" "$OUT/problems.txt"; FAILED=1; fi
  fi
  osascript -e "tell application id \"$ID\" to activate" >/dev/null 2>&1
  cat "$P"
}

"$BIN" > "$OUT/stdout.log" 2>&1 &
PID=$!
echo "launched $BIN (pid $PID)"

sleep 4
shot 00-early

# Follow the QA script: one picture per "STEP <name>" line, until "STEP done" (or 9 minutes).
SEEN=0
N=0
END=$((SECONDS + 540))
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
    if [ "$STEP" = "notify" ] && [ -z "${SMOKE_LOCAL:-}" ]; then probe_cards; shot "$(printf '%02d' "$N")-notify-after-probe"; fi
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

# Ask the app to quit (an Apple event, like Quit in the Dock menu), then make sure it is gone.
osascript -e "tell application id \"$ID\" to quit" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do kill -0 "$PID" 2>/dev/null || break; sleep 1; done
if kill -0 "$PID" 2>/dev/null; then echo "still running 12 s after being asked to quit: killed" >> "$OUT/final.txt"; kill "$PID" 2>/dev/null || true; fi

[ -f /tmp/monolith-smoke.pdf ] && cp /tmp/monolith-smoke.pdf "$OUT/window.pdf"
# The three exports made through the page menu.
ls -la "$MONOLITH_QA_SAVE_DIR" 2>&1 | tee "$OUT/exports.txt"
for ext in pdf docx md; do
  if ! ls "$MONOLITH_QA_SAVE_DIR"/*."$ext" >/dev/null 2>&1; then echo "no .$ext export was written" | tee -a "$OUT/problems.txt"; FAILED=1; fi
done
# The same page exported again after the window came back from the menu bar must be the same document.
FIRST="$(ls "$MONOLITH_QA_SAVE_DIR"/*.pdf 2>/dev/null | grep -v ' 2\.pdf$' | head -1)"
SECOND="$(ls "$MONOLITH_QA_SAVE_DIR"/*' 2.pdf' 2>/dev/null | head -1)"
if [ -n "$FIRST" ] && [ -n "$SECOND" ]; then
  A=$(wc -c < "$FIRST" | tr -d ' '); B=$(wc -c < "$SECOND" | tr -d ' ')
  echo "PDF export: $A bytes, after reopening: $B bytes" | tee -a "$OUT/exports.txt"
  if [ "$B" -lt $((A / 2)) ]; then echo "the PDF exported after reopening the window is much smaller ($B vs $A bytes)" | tee -a "$OUT/problems.txt"; FAILED=1; fi
else
  echo "the second PDF export (after reopening) is missing" | tee -a "$OUT/problems.txt"; FAILED=1
fi
# Extra card windows must have closed after their idle minute.
grep -q 'notify window [1-3] closed (idle)' "$LOG" 2>/dev/null || { echo "idle notification windows were never closed" | tee -a "$OUT/problems.txt"; FAILED=1; }
grep -q 'power event' "$LOG" 2>/dev/null && echo "(power events were seen)" >> "$OUT/final.txt"

echo "--- smoke lines"
grep -E '\[smoke' "$LOG" 2>/dev/null | tail -150 || true
echo "--- warnings and errors"
grep -E ' (WARN|ERROR) ' "$LOG" 2>/dev/null | tail -60 || true
[ -f "$OUT/problems.txt" ] && { echo "--- problems"; cat "$OUT/problems.txt"; }
ls -la "$OUT"
exit $FAILED
