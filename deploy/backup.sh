#!/usr/bin/env bash
# Nightly SQLite backup to S3. Installed on the server as /usr/local/bin/bingo-backup;
# cron: 15 3 * * * root PATH=/snap/bin:/usr/bin:/bin /usr/local/bin/bingo-backup
set -euo pipefail
set -a; source /etc/bingo.env; set +a
STAMP=$(date -u +%Y-%m-%d)
TMP=$(mktemp -d)
sqlite3 "$DB_PATH" ".backup '$TMP/bingo-$STAMP.db'"
gzip "$TMP/bingo-$STAMP.db"
aws s3 cp "$TMP/bingo-$STAMP.db.gz" "$BACKUP_BUCKET/bingo-$STAMP.db.gz" --only-show-errors
rm -rf "$TMP"
# Goal photos never change once added, so copy just the ones from the last 2 days
# (cp needs only s3:PutObject, which is all the backup user may do).
PHOTOS_DIR=${PHOTOS_DIR:-$(dirname "$DB_PATH")/photos}
if [ -d "$PHOTOS_DIR" ]; then
  find "$PHOTOS_DIR" -name '*.jpg' -mtime -2 -print0 |
    xargs -0 -r -I{} aws s3 cp {} "$BACKUP_BUCKET/photos/" --only-show-errors
fi
