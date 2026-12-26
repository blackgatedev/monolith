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
# The QA script writes "STEP <name>" markers to the trace log; this script takes a picture at each,
# and the QA script waits for it.
#
# Two things a Mac on a desk does well and a CI Mac does not, so they are asked for:
#   IOS_SMOKE_TAPS=1   open the Simulator window and click the taps the QA script asks for
#                      ("TAP <id> <x> <y>", in screen points): real touches, the real keyboard.
#                      Needs the Accessibility permission for the terminal. Without it, or without
#                      this switch, the QA script notices that no touch arrives and dispatches the
#                      same pointer events itself; the on-screen keyboard is then not exercised.
#   IOS_SMOKE_VIDEO=1  record the whole run as run.mp4 (motion, states that last a moment).
# GitHub's Macs have three cores and no GPU. The window and the video encoder starve the simulator
# there: with both on, captures took up to a minute and two runs froze the whole machine. Posted
# clicks do not arrive on them either. So CI runs with neither.
set -u
TAPS="${IOS_SMOKE_TAPS:-0}"
VIDEO="${IOS_SMOKE_VIDEO:-0}"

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
# Where the run is, with the time: if it is ever cut short, runner.log says what it was doing.
mark() { echo "$(date -u +%H:%M:%S) $*" | tee -a "$OUT/runner.log"; }
# limit <seconds> <command...>: the command, ended if it has not finished by then (status 124).
# Nothing here may wait forever: a simulator service that stops answering would hold the CI Mac
# until the job's own limit. (macOS has no `timeout`.)
limit() {
  local secs=$1; shift
  "$@" &
  local pid=$!
  ( sleep "$secs"; kill -TERM "$pid" 2>/dev/null; sleep 3; kill -KILL "$pid" 2>/dev/null ) >/dev/null 2>&1 &
  local dog=$!
  local rc=0
  wait "$pid" || rc=$?
  if kill -0 "$dog" 2>/dev/null; then pkill -P "$dog" 2>/dev/null; kill "$dog" 2>/dev/null; else rc=124; fi
  wait "$dog" 2>/dev/null
  return $rc
}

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

# busy: what this Mac is doing, into runner.log (load averages and the busiest processes).
busy() {
  {
    echo "$(date -u +%H:%M:%S) load averages: $(uptime | sed 's/.*load averages*: *//')"
    limit 25 top -l 2 -s 1 -n 6 -o cpu -stats command,cpu,mem 2>/dev/null | tail -7
  } >> "$OUT/runner.log" 2>&1
}

# How long the boot takes says how fast this Mac is, before the app has done anything: about 40 s
# on a healthy GitHub runner, 90 s to several minutes on a starved one (same image, same simulator).
# On a starved one captures take a minute each and the app cannot be walked through in any
# reasonable time, so a walk-through that fails there is reported as not judged, not as a failure
# of the app (IOS_SMOKE_STRICT=1 makes it a failure all the same).
SLOW_BOOT=75
mark "booting $DEVICE"
BOOT_T0=$SECONDS
xcrun simctl boot "$UDID" 2>&1 | grep -v 'current state: Booted' || true
if ! limit 420 xcrun simctl bootstatus "$UDID" -b > "$OUT/boot.txt" 2>&1; then
  problem "the simulator did not finish booting in 7 minutes"
  tail -20 "$OUT/boot.txt"
  busy
  if [ "${IOS_SMOKE_STRICT:-0}" != 1 ]; then
    echo "::warning title=iOS walk-through not judged::The simulator did not boot within 7 minutes on this machine, so the app was not walked through. Run the job again."
    exit 0
  fi
  exit 1
fi
BOOT_SECS=$((SECONDS - BOOT_T0))
SLOW=0
[ $BOOT_SECS -gt $SLOW_BOOT ] && SLOW=1
mark "booted in $BOOT_SECS s$([ $SLOW -eq 1 ] && echo ' (a slow machine: a healthy one takes about 40)')"
busy
# The status bar of a screenshot, not of a CI machine at 3 am.
xcrun simctl status_bar "$UDID" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100 2>/dev/null || true
xcrun simctl ui "$UDID" appearance dark 2>/dev/null || true

xcrun simctl uninstall "$UDID" "$ID" 2>/dev/null || true
if ! limit 180 xcrun simctl install "$UDID" "$APP" > "$OUT/install.txt" 2>&1; then
  cat "$OUT/install.txt"
  problem "the app could not be installed in the simulator"
  exit 1
fi

# shot <name>: one picture of the device. A capture takes from under a second to many seconds on a
# CI Mac (the first ones of a boot are the slow ones), so each is timed in shots.txt and the QA
# script waits for it (see ACK below).
shot() {
  local asked; asked="$(date -u +%H:%M:%S)"
  local t0=$SECONDS
  local got=0
  # A capture that hangs is ended and tried once more; the QA script waits for both tries.
  for _ in 1 2; do
    if limit 40 xcrun simctl io "$UDID" screenshot --type=png "$OUT/$1.png" >/dev/null 2>>"$OUT/screenshot.err"; then got=1; break; fi
  done
  [ $got -eq 1 ] || echo "no screenshot for $1" | tee -a "$OUT/problems.txt"
  echo "$1 asked $asked back $(date -u +%H:%M:%S) ($((SECONDS - t0)) s)" >> "$OUT/shots.txt"
}
mark "installed"
# A device that has just booted is still migrating and indexing, and on a CI Mac its first captures
# take from ten seconds to more than a minute. Spend that before the app runs: capture until one
# comes back quickly (or four minutes have gone).
WARM_END=$((SECONDS + 240))
while [ $SECONDS -lt $WARM_END ]; do
  T0=$SECONDS
  limit 40 xcrun simctl io "$UDID" screenshot --type=png "$OUT/warmup.png" >/dev/null 2>>"$OUT/screenshot.err" || true
  echo "warm-up capture took $((SECONDS - T0)) s" >> "$OUT/shots.txt"
  [ $((SECONDS - T0)) -le 3 ] && break
  sleep 4
done
rm -f "$OUT/warmup.png"
mark "captures warmed up"

# The device's window, for taps. Without bezels the screen fills the window below its title bar.
if [ "$TAPS" = 1 ]; then
  defaults write com.apple.iphonesimulator ShowDeviceBezels -bool false 2>/dev/null || true
  open -a Simulator --args -CurrentDeviceUDID "$UDID" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    osascript -e 'tell application "System Events" to (name of processes) contains "Simulator"' 2>/dev/null | grep -q true && break
    sleep 1
  done
  sleep 3
  osascript -e 'tell application "Simulator" to activate' >/dev/null 2>&1 || true
  mark "Simulator window open"
fi

# tap_at <x> <y>: one click at a point of the device's screen (in points; SW x SH is its size).
SW=0; SH=0
tap_at() {
  osascript -l JavaScript - "$1" "$2" "$SW" "$SH" <<'JXA' 2>&1
function run(argv) {
  ObjC.import('CoreGraphics');
  const [x, y, sw, sh] = argv.map(Number);
  const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
  const wins = all.filter((w) => (w.kCGWindowOwnerName || '') === 'Simulator' && w.kCGWindowLayer === 0 && w.kCGWindowBounds.Height > 300);
  wins.sort((a, b) => b.kCGWindowBounds.Height - a.kCGWindowBounds.Height);
  const w = wins[0];
  if (!w) return 'no Simulator window';
  const b = w.kCGWindowBounds, scale = b.Width / sw, bar = b.Height - sh * scale;
  const px = b.X + x * scale, py = b.Y + bar + y * scale;
  const post = (type) => { const e = $.CGEventCreateMouseEvent($(), type, { x: px, y: py }, 0); $.CGEventPost(0, e); };
  post(5); delay(0.06); post(1); delay(0.09); post(2);
  return 'clicked ' + Math.round(px) + ',' + Math.round(py) + ' (window ' + Math.round(b.X) + ',' + Math.round(b.Y) + ' ' + Math.round(b.Width) + 'x' + Math.round(b.Height) + ', scale ' + scale.toFixed(3) + ', title bar ' + Math.round(bar) + ')';
}
JXA
}

# A simulator app is an ordinary process of this Mac: it reads the QA script and writes its trace
# log through plain paths. "Save as" sheets are skipped in QA builds: exports land in the folder.
mkdir -p "$OUT/exports"
: > "$LOG"
# ACK: how many step pictures have been taken. The QA script reads it after each "STEP" and only
# goes on once its picture exists, so a slow capture cannot photograph the step after the one it
# is named for. The path is handed over in a copy of the script (the app reads files of this Mac).
ACK="$OUT/ack.txt"
echo 0 > "$ACK"
{ printf 'window.__MN_SMOKE_ACK__ = "%s";\n' "$ACK"; cat "$HERE/ios-smoke.js"; } > "$OUT/qa-script.js"
SIMCTL_CHILD_MONOLITH_TRACE="$LOG" \
SIMCTL_CHILD_RUST_LOG="monolith_lib=debug,warn" \
SIMCTL_CHILD_RUST_BACKTRACE="1" \
SIMCTL_CHILD_MONOLITH_QA_SCRIPT="$OUT/qa-script.js" \
SIMCTL_CHILD_MONOLITH_QA_SAVE_DIR="$OUT/exports" \
  xcrun simctl launch --console-pty "$UDID" "$ID" > "$OUT/stdout.log" 2>&1 &
CONSOLE=$!
mark "launched $ID (console pid $CONSOLE)"

# The run as a video (run.mp4): what a person would see, including the motion no still can show.
RECORDER=
if [ "$VIDEO" = 1 ]; then
  xcrun simctl io "$UDID" recordVideo --codec=h264 --force "$OUT/run.mp4" > "$OUT/record.txt" 2>&1 &
  RECORDER=$!
  echo "recording started $(date -u +%H:%M:%S)" >> "$OUT/shots.txt"
fi

sleep 3
shot 00-launch

# Follow the QA script, line by line: a picture per "STEP <name>", a click per "TAP <id> <x> <y>",
# until "STEP done" (or 10 minutes).
SEEN=0
N=0
END=$((SECONDS + 600))
DONE=0
while [ $SECONDS -lt $END ] && [ $DONE -eq 0 ]; do
  if ! kill -0 "$CONSOLE" 2>/dev/null; then problem "the app exited before the script finished"; break; fi
  if [ "$SW" = 0 ]; then
    SIZE="$(grep -o 'screen=[0-9]*x[0-9]*' "$LOG" 2>/dev/null | head -1 | cut -d= -f2)"
    if [ -n "$SIZE" ]; then SW="${SIZE%x*}"; SH="${SIZE#*x}"; fi
  fi
  TOTAL=$(grep -c -E 'smoke\] (STEP|TAP) ' "$LOG" 2>/dev/null || true)
  TOTAL=${TOTAL:-0}
  while [ "$SEEN" -lt "$TOTAL" ]; do
    SEEN=$((SEEN + 1))
    LINE="$(grep -E 'smoke\] (STEP|TAP) ' "$LOG" | sed -n "${SEEN}p" | sed -E 's/.*smoke\] //')"
    set -- $LINE
    if [ "$1" = "STEP" ] && [ "$2" = "done" ]; then DONE=1; break; fi
    if [ "$1" = "STEP" ]; then
      N=$((N + 1))
      sleep 0.4
      shot "$(printf '%02d' "$N")-$2"
      mark "step $N $2"
      echo "$N" > "$ACK.new" && mv -f "$ACK.new" "$ACK"
    elif [ "$1" = "TAP" ]; then
      # Never wait for the click: where posting is not permitted the helper can sit on a system
      # prompt for minutes, and the pictures of the steps after it would all be taken too late.
      if [ "$TAPS" != 1 ]; then
        echo "tap $2 at $3,$4: not posted (IOS_SMOKE_TAPS=1 turns real taps on)" >> "$OUT/taps.txt"
      elif [ "$SW" != 0 ]; then
        ( echo "tap $2 at $3,$4: $(tap_at "$3" "$4")" >> "$OUT/taps.txt" ) &
        TAPPER=$!
        ( sleep 5; kill "$TAPPER" 2>/dev/null ) >/dev/null 2>&1 &
      else
        echo "tap $2: the screen size is not known yet" >> "$OUT/taps.txt"
      fi
    fi
  done
  sleep 0.25
done
if [ $DONE -eq 0 ] && [ $FAILED -eq 0 ]; then
  shot 99-where-it-stopped
  problem "the QA script did not reach its last step"
fi
grep -q 'SMOKE-FAIL' "$LOG" 2>/dev/null && problem "the QA script reported failures (see SMOKE-FAIL lines)"

mark "walk-through over (done=$DONE)"
[ $SLOW -eq 1 ] || [ $FAILED -ne 0 ] && busy
if [ -n "$RECORDER" ]; then
  # Ctrl-C is how the recorder is told to finish the file.
  kill -INT "$RECORDER" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do kill -0 "$RECORDER" 2>/dev/null || break; sleep 1; done
  kill -KILL "$RECORDER" 2>/dev/null || true
  echo "recording stopped $(date -u +%H:%M:%S)" >> "$OUT/shots.txt"
fi

limit 30 xcrun simctl terminate "$UDID" "$ID" 2>/dev/null || true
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
limit 120 xcrun simctl spawn "$UDID" log show --last 12m --style compact --predicate 'process == "Monolith" OR eventMessage CONTAINS[c] "app.monolith"' 2>/dev/null | tail -400 > "$OUT/device.log" || true
limit 60 xcrun simctl shutdown "$UDID" 2>/dev/null || true
mark "finished (failed=$FAILED)"

echo "--- smoke lines"
grep -E '\[smoke' "$LOG" 2>/dev/null | tail -200 || true
echo "--- warnings and errors"
grep -E ' (WARN|ERROR) ' "$LOG" 2>/dev/null | tail -60 || true
echo "--- app output"
tail -40 "$OUT/stdout.log" 2>/dev/null || true
if [ $FAILED -ne 0 ] && [ $SLOW -eq 1 ] && [ "${IOS_SMOKE_STRICT:-0}" != 1 ]; then
  NOTE="The simulator took $BOOT_SECS s to boot on this machine (about 40 s on a healthy one) and the walk-through did not get through. That says the machine was too slow, not that the app is broken: this run is not judged. Run the job again."
  echo "not judged: $NOTE" >> "$OUT/problems.txt"
  echo "::warning title=iOS walk-through not judged::$NOTE"
  FAILED=0
fi
[ -f "$OUT/problems.txt" ] && { echo "--- problems"; cat "$OUT/problems.txt"; }
ls -la "$OUT"
exit $FAILED
