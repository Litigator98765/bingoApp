#!/usr/bin/env bash
# Look at the live database. Read-only: nothing you type here can change data.
#   deploy/db.sh                         interactive SQLite prompt (type .tables, .quit)
#   deploy/db.sh "SELECT * FROM groups"  run one query and print a table
set -euo pipefail
HOST=${BINGO_HOST:-ubuntu@bingo-goals.com}
KEY=${BINGO_KEY:-$HOME/.ssh/bingo-lightsail}
SQLITE="sudo -u bingo sqlite3 -readonly -box /var/lib/bingo/bingo.db"
if [ $# -eq 0 ]; then
  ssh -t -i "$KEY" -o StrictHostKeyChecking=accept-new "$HOST" "$SQLITE"
else
  ssh -i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$HOST" "$SQLITE $(printf '%q' "$*")"
fi
