#!/bin/bash
# Builds native/spaces.node (and native/spaces-debug.node for the experiment in test/).
# Needs Xcode's command line tools. Safe to rerun. The module uses only Node-API, whose
# binary interface is the same in Node and in every Electron version, so it is built
# against Node's headers and needs no rebuild when Electron is updated.
set -euo pipefail
cd "$(dirname "$0")"
INC="$(node -p "require('path').resolve(path.dirname(process.execPath), '..', 'include', 'node')")"
[ -f "$INC/node_api.h" ] || { echo "node_api.h not found in $INC" >&2; exit 1; }
FLAGS=(-std=c++17 -fobjc-arc -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 -bundle -undefined dynamic_lookup -DNODE_GYP_MODULE_NAME=spaces -I"$INC" -framework AppKit -O2)
clang++ "${FLAGS[@]}" spaces.mm -o spaces.node
clang++ "${FLAGS[@]}" -DSPACES_DEBUG spaces.mm -o spaces-debug.node
echo "built native/spaces.node"
