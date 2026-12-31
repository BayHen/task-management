#!/usr/bin/env bash
set -euo pipefail
test "${1:-}" = --authorize-remote-change || { echo 'Explicit remote preparation authorization required' >&2; exit 2; }
test "$(uname -m)" = x86_64
command -v python3 openssl flock curl >/dev/null
docker compose version
containers=$(docker ps --all --format '{{.Names}}')
# A dedicated TaskFlow host has no NRO at all; a partial set still fails the inspection.
nro_snapshot() {
  grep -Eqx 'nro-web|nro-server|teamobi-nro-ddns-1|teamobi-nro-db-1' <<<"$containers" || return 0
  docker inspect --format '{{.Id}} {{.State.Running}} {{.State.StartedAt}} {{json .NetworkSettings.Ports}}' nro-web nro-server teamobi-nro-ddns-1 teamobi-nro-db-1
}
before=$(nro_snapshot)
if [[ -n "$before" ]]; then
  [[ "$before" != *' false '* ]]
  curl --fail --silent --output /dev/null --max-time 10 http://127.0.0.1:8080/
  timeout 5 bash -c '</dev/tcp/127.0.0.1/14445'
fi
# Refuse port conflicts; preserve every existing service.
if ss -H -lnt | awk '{print $4}' | grep -Eq ':(80|443|18081)$'; then
  echo 'TaskFlow target port already occupied; inspect before preparation' >&2
  exit 1
fi
umask 077
for directory in /opt/taskflow /opt/taskflow/gateway /opt/taskflow/stg /opt/taskflow/stg/releases /opt/taskflow/backups /opt/taskflow/backups/stg; do
  test ! -L "$directory" || exit 1
  install -d -m 700 "$directory"
done
after=$(nro_snapshot)
test "$before" = "$after"
echo 'TaskFlow directories prepared. Install private environment files and backup keys separately.'
