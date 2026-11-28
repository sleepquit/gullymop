#!/bin/sh
# Backs up a gullymop data directory into a dated .tar.gz and keeps the
# newest KEEP archives. Safe while the server runs: every file is written to
# a temporary name and renamed into place, so a copy never sees half a file.
#
#   deploy/backup.sh /var/lib/gullymop /var/backups/gullymop [KEEP]
#
# Cron (daily at 04:17):
#   17 4 * * * /opt/gullymop/deploy/backup.sh /var/lib/gullymop /var/backups/gullymop 14
set -eu
DATA=${1:?usage: backup.sh DATA_DIR BACKUP_DIR [KEEP]}
DEST=${2:?usage: backup.sh DATA_DIR BACKUP_DIR [KEEP]}
KEEP=${3:-14}
mkdir -p "$DEST"
STAMP=$(date -u +%Y%m%d-%H%M%S)
OUT="$DEST/gullymop-$STAMP.tar.gz"
# Skip temporary files of writes in progress.
tar -czf "$OUT.part" -C "$DATA" --exclude='*.tmp' --exclude='*.tmp-*' .
mv "$OUT.part" "$OUT"
chmod 600 "$OUT"
# Keep the newest $KEEP archives.
ls -1t "$DEST"/gullymop-*.tar.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do rm -f "$old"; done
echo "$OUT"
