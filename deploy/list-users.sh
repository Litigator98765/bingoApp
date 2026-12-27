#!/usr/bin/env bash
# Lists everyone on the live site: name, email (blank for family cards), who runs family cards,
# number of groups, goals completed, and when they joined.
# Usage: deploy/list-users.sh
set -euo pipefail
HOST=${BINGO_HOST:-ubuntu@bingo-goals.com}
KEY=${BINGO_KEY:-$HOME/.ssh/bingo-lightsail}
ssh -i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$HOST" \
  "sudo -u bingo sqlite3 -readonly -box /var/lib/bingo/bingo.db \"
    SELECT u.id AS id,
           u.display_name AS name,
           COALESCE(u.email, '') AS email,
           CASE WHEN u.managed_by IS NULL THEN '' ELSE 'family card of ' || p.display_name END AS note,
           (SELECT COUNT(*) FROM group_members m WHERE m.user_id = u.id) AS groups,
           (SELECT COUNT(*) FROM squares s WHERE s.user_id = u.id AND s.progress >= s.target AND s.text <> '') AS done,
           substr(u.created_at, 1, 10) AS joined
    FROM users u LEFT JOIN users p ON p.id = u.managed_by
    ORDER BY u.id;\""
