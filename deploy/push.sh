#!/usr/bin/env bash
# Copies the app from this computer to the server, installs packages, and restarts it.
# Usage: deploy/push.sh            (uses bingo-goals.com)
#        BINGO_HOST=ubuntu@1.2.3.4 deploy/push.sh
set -euo pipefail
HOST=${BINGO_HOST:-ubuntu@bingo-goals.com}
KEY=${BINGO_KEY:-$HOME/.ssh/bingo-lightsail}
cd "$(dirname "$0")/.."
npm test >/dev/null || { echo "Tests failed; not deploying." >&2; exit 1; }
tar czf - --exclude=./node_modules --exclude=./.git --exclude='*.db' --exclude='*.db-*' --exclude=./.env --exclude=./photos . |
  ssh -i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$HOST" '
    set -e
    sudo mkdir -p /opt/bingo
    sudo tar xzf - -C /opt/bingo --no-same-owner
    sudo chown -R bingo: /opt/bingo
    cd /opt/bingo && sudo -u bingo -H npm ci --omit=dev --no-audit --no-fund --loglevel=error
    sudo systemctl restart bingo
    sleep 1 && systemctl is-active bingo'
echo "Deployed."
