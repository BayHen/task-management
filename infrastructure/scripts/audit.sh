#!/usr/bin/env bash
set -euo pipefail
# Read-only inventory. Never dump container environments, mounts' contents or SSH credentials.
uname -sm
cat /etc/os-release
nproc
free -m
df -h / /opt
swapon --show
docker version --format '{{.Server.Version}}'
docker compose version
docker compose ls --format json
docker ps --format '{{.Names}} {{.Image}} {{.Status}} {{.Ports}}'
docker network ls
docker volume ls
for name in nro-web nro-server teamobi-nro-ddns-1 teamobi-nro-db-1; do
  docker inspect --format '{{.Name}} {{.Id}} {{.State.Status}} restarting={{.State.Restarting}} restarts={{.RestartCount}} started={{.State.StartedAt}} {{with index .State "Health"}}{{.Status}}{{else}}no-healthcheck{{end}} {{json .NetworkSettings.Ports}} {{range .Mounts}}{{.Type}}:{{.Source}}:{{.Destination}} {{end}}' "$name"
done
docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}'
ss -lntup
ufw status verbose
nft list ruleset
iptables -S
iptables -S DOCKER-USER || true
sshd -T | awk '/^(permitrootlogin|passwordauthentication|pubkeyauthentication) /'
grep -H . /sys/devices/system/cpu/vulnerabilities/*
curl --fail --silent --output /dev/null --max-time 10 http://127.0.0.1:8080/
timeout 5 bash -c '</dev/tcp/127.0.0.1/14445'
