#!/usr/bin/env bash
# /opt/mad/backup.sh  -- nightly backup of the database and the uploads; keep 14 days locally.
# Run as root from cron:  30 2 * * * /opt/mad/backup.sh >> /var/log/mad-backup.log 2>&1
# IMPORTANT: also copy /var/backups/mad to ANOTHER machine (see the REMOTE line) - a backup on the same server is not enough.
set -euo pipefail
DIR=/var/backups/mad
STAMP=$(date +%Y%m%d-%H%M)
mkdir -p "$DIR"
sudo -u postgres pg_dump -Fc mad > "$DIR/db-$STAMP.dump"
tar -czf "$DIR/uploads-$STAMP.tar.gz" -C /opt/mad uploads 2>/dev/null || true
find "$DIR" -type f -mtime +14 -delete
# REMOTE=user@other-server:/backups/mad/   # uncomment and set up an SSH key first
# [ -n "${REMOTE:-}" ] && rsync -a "$DIR/" "$REMOTE"
echo "$(date -Is) backup ok: $STAMP"
