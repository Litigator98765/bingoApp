#!/usr/bin/env bash
# Prints a password-reset link for someone's account. Text or message it to them;
# they open it, choose a new password, and are signed in.
# Usage: deploy/reset-link.sh someone@example.com [hours valid, default 24]
set -euo pipefail
[ $# -ge 1 ] || { echo "Usage: $0 someone@example.com [hours]" >&2; exit 2; }
HOST=${BINGO_HOST:-ubuntu@bingo-goals.com}
KEY=${BINGO_KEY:-$HOME/.ssh/bingo-lightsail}
ARGS=$(printf '%q ' "$@")
ssh -i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$HOST" \
  "cd /opt/bingo && sudo -u bingo env DB_PATH=/var/lib/bingo/bingo.db APP_URL=https://bingo-goals.com node scripts/reset-link.js $ARGS"
