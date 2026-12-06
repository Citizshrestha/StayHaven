#!/usr/bin/env bash
# Runs before MongoDB's own entrypoint. Creates the replica set's internal key
# file once, in the persistent config volume, readable only by the mongodb
# user. A single-node replica set is what makes multi-document transactions
# (wallet payments, check-in, refunds) available.
set -euo pipefail
KEYFILE="${MONGO_KEYFILE:-/data/configdb/replica.key}"
if [ ! -s "$KEYFILE" ]; then
  head -c 756 /dev/urandom | base64 | tr -d '\n' > "$KEYFILE"
fi
chown mongodb:mongodb "$KEYFILE" 2>/dev/null || chown 999:999 "$KEYFILE"
chmod 400 "$KEYFILE"
exec docker-entrypoint.sh "$@"
