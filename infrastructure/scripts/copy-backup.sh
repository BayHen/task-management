#!/usr/bin/env bash
set -euo pipefail
# Run on the authorized off-host backup destination. Never pass a key in arguments.
test "$#" -eq 3 || { echo 'Usage: copy-backup.sh stg|prod SSH_HOST PRIVATE_DESTINATION' >&2; exit 2; }
case "$1" in stg|prod) ;; *) exit 2 ;; esac
[[ "$2" =~ ^[a-zA-Z0-9_.@-]+$ ]] || exit 2
umask 077
mkdir -p -- "$3"
scp -p -o BatchMode=yes -o StrictHostKeyChecking=yes "$2:/opt/taskflow/backups/$1/*.enc*" "$3/"
# Keep the encryption key in a separate private, offline location.
