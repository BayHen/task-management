#!/usr/bin/env bash
set -euo pipefail
test "${1:-}" = --authorize-remote-change || { echo 'Explicit remote preparation authorization required' >&2; exit 2; }
test "$(uname -m)" = x86_64
command -v python3 openssl flock curl >/dev/null
docker compose version
before=$(docker inspect --format '{{.Id}} {{.State.Running}} {{.State.StartedAt}} {{json .NetworkSettings.Ports}}' nro-web nro-server teamobi-nro-ddns-1 teamobi-nro-db-1)
[[ "$before" != *' false '* ]]
curl --fail --silent --output /dev/null --max-time 10 http://127.0.0.1:8080/
timeout 5 bash -c '</dev/tcp/127.0.0.1/14445'
# Refuse port conflicts; preserve every existing service.
if ss -H -lnt | awk '{print $4}' | grep -Eq ':(80|443|18081|18082)$'; then
  echo 'TaskFlow target port already occupied; inspect before preparation' >&2
  exit 1
fi
umask 077
for directory in /opt/taskflow /opt/taskflow/gateway /opt/taskflow/stg /opt/taskflow/prod /opt/taskflow/stg/releases /opt/taskflow/prod/releases /opt/taskflow/backups /opt/taskflow/backups/stg /opt/taskflow/backups/prod; do
  test ! -L "$directory" || exit 1
  install -d -m 700 "$directory"
done
after=$(docker inspect --format '{{.Id}} {{.State.Running}} {{.State.StartedAt}} {{json .NetworkSettings.Ports}}' nro-web nro-server teamobi-nro-ddns-1 teamobi-nro-db-1)
test "$before" = "$after"
echo 'TaskFlow directories prepared. Install private environment files and backup keys separately.'
