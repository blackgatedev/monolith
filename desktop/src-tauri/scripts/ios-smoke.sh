#!/usr/bin/env bash
# Starts a Monolith.app that was built for the iOS simulator with `--features qa`, walks it through
# first run with scripts/ios-smoke.js, and saves a picture of the phone at every step, plus logs.
# Nothing here asserts on pixels: the images are for a person to look at.
#
#   bash ios-smoke.sh <path/to/Monolith.app> <out-dir> [simulator name, e.g. "iPhone 17 Pro"]
#
# Build the app first (on a Mac with Xcode):
#   cd desktop && npm run tauri -- ios build --debug --target aarch64-sim --features qa
# The simulator device starts from an empty profile, and nothing outside it is touched.
#
# The QA script writes "STEP <name>" markers to the trace log; this script takes a picture at each.
set -u

APP="${1:?path to Monolith.app (simulator build)}"
OUT="${2:?output directory}"
WANT="${3:-}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist")"
LOG="$OUT/trace.log"
FAILED=0
problem() { echo "$1" | tee -a "$OUT/problems.txt"; FAILED=1; }

# The newest iOS runtime on this Mac, and on it a plain current iPhone unless one was asked for.
PICK="$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
want = sys.argv[1]
best = None
for runtime, devs in json.load(sys.stdin)["devices"].items():
    m = re.search(r"iOS-(\d+)-(\d+)", runtime)
    if not m:
        continue
    version = (int(m.group(1)), int(m.group(2)))
    for dev in devs:
        name = dev["name"]
        if want:
            if name != want:
                continue
            score = 9
        elif not name.startswith("iPhone"):
            continue
        else:
            score = 3 if re.fullmatch(r"iPhone \d+ Pro", name) else 2 if re.fullmatch(r"iPhone \d+", name) else 1
        key = (version, score, name)
        if best is None or key > best[0]:
            best = (key, dev["udid"], name, runtime.split(".")[-1])
print("|".join(best[1:]) if best else "")
' "$WANT")"
if [ -z "$PICK" ]; then
  xcrun simctl list devices available | head -80
  echo "no iOS simulator to run on${WANT:+ (asked for \"$WANT\")}" >&2
  exit 2
fi
UDID="${PICK%%|*}"
REST="${PICK#*|}"
DEVICE="${REST%%|*}"
RUNTIME="${REST#*|}"
echo "simulator: $DEVICE ($RUNTIME) $UDID"

{
  sw_vers
  uname -m
  xcodebuild -version
  echo "--- simulator: $DEVICE ($RUNTIME) $UDID"
  echo "--- Info.plist"
  /usr/libexec/PlistBuddy -c Print "$APP/Info.plist"
  echo "--- app bundle"
  du -sh "$APP"
  ls -la "$APP" | head -40
  echo "--- codesign"
  codesign -dv --verbose=2 "$APP" 2>&1 || true
  codesign -d --entitlements - "$APP" 2>&1 | head -30 || true
} > "$OUT/system.txt" 2>&1

# The software keyboard, as on a real phone (a simulator pretends to have a hardware one by default).
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false 2>/dev/null || true

xcrun simctl boot "$UDID" 2>&1 | grep -v 'current state: Booted' || true
xcrun simctl bootstatus "$UDID" -b > "$OUT/boot.txt" 2>&1 || problem "the simulator did not finish booting"
# The status bar of a screenshot, not of a CI machine at 3 am.
xcrun simctl status_bar "$UDID" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100 2>/dev/null || true
xcrun simctl ui "$UDID" appearance dark 2>/dev/null || true

xcrun simctl uninstall "$UDID" "$ID" 2>/dev/null || true
if ! xcrun simctl install "$UDID" "$APP" > "$OUT/install.txt" 2>&1; then
  cat "$OUT/install.txt"
  problem "the app could not be installed in the simulator"
  exit 1
fi

shot() {
  xcrun simctl io "$UDID" screenshot --type=png "$OUT/$1.png" >/dev/null 2>>"$OUT/screenshot.err" || echo "no screenshot for $1" | tee -a "$OUT/problems.txt"
}

# A simulator app is an ordinary process of this Mac: it reads the QA script and writes its trace
# log through plain paths. "Save as" sheets are skipped in QA builds: exports land in the folder.
mkdir -p "$OUT/exports"
: > "$LOG"
SIMCTL_CHILD_MONOLITH_TRACE="$LOG" \
SIMCTL_CHILD_RUST_LOG="monolith_lib=debug,warn" \
SIMCTL_CHILD_RUST_BACKTRACE="1" \
SIMCTL_CHILD_MONOLITH_QA_SCRIPT="$HERE/ios-smoke.js" \
SIMCTL_CHILD_MONOLITH_QA_SAVE_DIR="$OUT/exports" \
  xcrun simctl launch --console-pty "$UDID" "$ID" > "$OUT/stdout.log" 2>&1 &
CONSOLE=$!
echo "launched $ID (console pid $CONSOLE)"

sleep 3
shot 00-launch

# Follow the QA script: one picture per "STEP <name>" line, until "STEP done" (or 7 minutes).
SEEN=0
N=0
END=$((SECONDS + 420))
DONE=0
while [ $SECONDS -lt $END ] && [ $DONE -eq 0 ]; do
  if ! kill -0 "$CONSOLE" 2>/dev/null; then problem "the app exited before the script finished"; break; fi
  TOTAL=$(grep -c 'STEP ' "$LOG" 2>/dev/null || true)
  TOTAL=${TOTAL:-0}
  while [ "$SEEN" -lt "$TOTAL" ]; do
    SEEN=$((SEEN + 1))
    STEP="$(grep 'STEP ' "$LOG" | sed -n "${SEEN}p" | sed -E 's/.*STEP ([a-z0-9-]+).*/\1/')"
    if [ "$STEP" = "done" ]; then DONE=1; break; fi
    N=$((N + 1))
    sleep 0.4
    shot "$(printf '%02d' "$N")-$STEP"
  done
  sleep 0.3
done
if [ $DONE -eq 0 ] && [ $FAILED -eq 0 ]; then
  shot 99-where-it-stopped
  problem "the QA script did not reach its last step"
fi
grep -q 'SMOKE-FAIL' "$LOG" 2>/dev/null && problem "the QA script reported failures (see SMOKE-FAIL lines)"

xcrun simctl terminate "$UDID" "$ID" 2>/dev/null || true
sleep 1
kill "$CONSOLE" 2>/dev/null || true

{
  echo "--- data container"
  C="$(xcrun simctl get_app_container "$UDID" "$ID" data 2>/dev/null)"
  echo "$C"
  [ -n "$C" ] && (cd "$C" && find . -maxdepth 4 -not -path './Library/Caches/*' | head -120)
  echo "--- exports"
  ls -la "$OUT/exports"
  echo "--- crash reports"
  ls -la "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -i monolith || echo "(none)"
} > "$OUT/final.txt" 2>&1
for f in "$HOME/Library/Logs/DiagnosticReports"/*[Mm]onolith*; do
  [ -f "$f" ] && cp "$f" "$OUT/" && problem "the app crashed: $(basename "$f")"
done
# What the system logged about the app (launch refusals, sandbox denials, crashes).
xcrun simctl spawn "$UDID" log show --last 12m --style compact --predicate 'process == "Monolith" OR eventMessage CONTAINS[c] "app.monolith"' 2>/dev/null | tail -400 > "$OUT/device.log" || true
xcrun simctl shutdown "$UDID" 2>/dev/null || true

echo "--- smoke lines"
grep -E '\[smoke' "$LOG" 2>/dev/null | tail -200 || true
echo "--- warnings and errors"
grep -E ' (WARN|ERROR) ' "$LOG" 2>/dev/null | tail -60 || true
echo "--- app output"
tail -40 "$OUT/stdout.log" 2>/dev/null || true
[ -f "$OUT/problems.txt" ] && { echo "--- problems"; cat "$OUT/problems.txt"; }
ls -la "$OUT"
exit $FAILED
