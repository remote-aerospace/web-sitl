#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Remote Aero AB
# Build ArduPlane SITL for the browser (ArduPilot's wasm board) into
# public/ardupilot/. Fetches ArduPilot at ARDUPILOT_REF and the Emscripten
# SDK into .cache/ (unless emcc is already on PATH), applies
# ardupilot/*.patch and runs waf. Reruns reuse .cache and rebuild
# incrementally.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CACHE=${WEB_SITL_CACHE:-$ROOT/.cache}
# ArduPilot master with the wasm board (ArduPilot PR #34206); no release has
# it yet.
ARDUPILOT_REF=${ARDUPILOT_REF:-7250f9d47a89c7859b63f09d18a1c401a9358657}
EMSCRIPTEN_VERSION=${EMSCRIPTEN_VERSION:-6.0.8}
AP=$CACHE/ardupilot

mkdir -p "$CACHE"

echo "== ArduPilot $ARDUPILOT_REF"
if [ ! -d "$AP/.git" ]; then
    git init -q "$AP"
    git -C "$AP" remote add origin https://github.com/ArduPilot/ardupilot.git
fi
# A commit, branch or tag. A commit already checked out isn't fetched again.
TARGET=HEAD
if [ "$(git -C "$AP" rev-parse -q --verify HEAD || true)" != "$ARDUPILOT_REF" ]; then
    git -C "$AP" fetch -q --depth 1 origin "$ARDUPILOT_REF"
    TARGET=FETCH_HEAD
fi
# Back to the pristine tree (keeping build/ for incremental builds), then
# patch. waf checks out the submodules it needs.
git -C "$AP" checkout -q --force --detach "$TARGET"
AP_COMMIT=$(git -C "$AP" rev-parse HEAD)
echo "   at $AP_COMMIT"
git -C "$AP" clean -fdq -e build
for patch in "$ROOT"/ardupilot/*.patch; do
    git -C "$AP" apply "$patch"
done

if ! command -v emcc >/dev/null; then
    echo "== Emscripten $EMSCRIPTEN_VERSION"
    if [ ! -d "$CACHE/emsdk/.git" ]; then
        git clone -q https://github.com/emscripten-core/emsdk.git "$CACHE/emsdk"
    fi
    "$CACHE/emsdk/emsdk" install "$EMSCRIPTEN_VERSION" >/dev/null
    "$CACHE/emsdk/emsdk" activate "$EMSCRIPTEN_VERSION" >/dev/null
    # shellcheck disable=SC1091
    source "$CACHE/emsdk/emsdk_env.sh" >/dev/null 2>&1
fi
emcc --version | head -1

# waf's code generators (MAVLink headers, parameters) and the parameter
# metadata generator need these.
if [ ! -x "$CACHE/venv/bin/python" ]; then
    python3 -m venv "$CACHE/venv"
fi
"$CACHE/venv/bin/python" -m pip install -q empy==3.3.4 pexpect future lxml
export PATH="$CACHE/venv/bin:$PATH"

echo "== waf"
cd "$AP"
# On a fresh checkout ./waf only fetches this submodule and exits.
git submodule update -q --init modules/waf
./waf configure --board wasm >/dev/null
./waf plane

OUT=$ROOT/public/ardupilot
rm -rf "$OUT"
mkdir -p "$OUT/patches"
cp build/wasm/bin/arduplane.js build/wasm/bin/arduplane.wasm "$OUT/"

echo "== licence and source"
# arduplane.js/.wasm are GPL v3 or later: ship the licence and where to get
# their exact source (ArduPilot at ARDUPILOT_REF plus these patches) with
# them, so every copy of the built site carries both.
cp "$AP/COPYING.txt" "$OUT/COPYING.txt"
cp "$ROOT"/ardupilot/*.patch "$OUT/patches/"
cat >"$OUT/SOURCE.txt" <<EOF
arduplane.js and arduplane.wasm are ArduPilot's ArduPlane SITL, built for
the browser with ArduPilot's wasm board. ArduPilot is free software under
the GNU General Public License version 3 or later: see COPYING.txt here.

Their source is ArduPilot at commit
  $AP_COMMIT
  https://github.com/ArduPilot/ardupilot/tree/$AP_COMMIT
with the patches in patches/ here applied, built by
scripts/build-ardupilot.sh in web-sitl with Emscripten $EMSCRIPTEN_VERSION:
  https://github.com/remote-aerospace/web-sitl
EOF

echo "== Lua examples"
# ArduPilot's example scripts, for the script editor's Examples menu, with
# an index of their names. GPL like the rest of public/ardupilot/.
mkdir -p "$OUT/scripts"
cp "$AP"/libraries/AP_Scripting/examples/*.lua "$OUT/scripts/"
(cd "$OUT/scripts" && ls -1 ./*.lua | sed 's|^\./||' | python3 -c \
    'import json, sys; print(json.dumps([l.strip() for l in sys.stdin if l.strip()]))') \
    >"$OUT/scripts/index.json"

echo "== parameter metadata"
# The parameter editor's names, descriptions, units, ranges and values, as
# ArduPilot's own docs and ground stations get them (apm.pdef.json).
PDEF=$(mktemp -d)
(cd "$PDEF" && "$CACHE/venv/bin/python" "$AP/Tools/autotest/param_metadata/param_parse.py" \
    --vehicle ArduPlane --format json)
cp "$PDEF/apm.pdef.json" "$ROOT/public/ardupilot/"
rm -rf "$PDEF"
python3 "$ROOT/scripts/gen_mavlink.py" "$AP/modules/mavlink/message_definitions/v1.0"
ls -la "$ROOT/public/ardupilot"
