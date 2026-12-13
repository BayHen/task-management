#!/bin/sh
set -eu
engine=$(find /app/node_modules -type f -name schema-engine-debian-openssl-3.0.x)
test -n "$engine" && test -f "$engine"
exec /cpu/qemu-x86_64-static -cpu qemu64 "$engine" "$@"
