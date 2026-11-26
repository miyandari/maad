#!/usr/bin/env bash
# /opt/mad/update.sh  -- run as root:  sudo /opt/mad/update.sh
# First put the new version of the code in /opt/mad/app (extract the archive over it; keep .env and prisma/migrations).
set -euo pipefail
cd /opt/mad/app
/opt/mad/backup.sh                       # database backup before any migration
sudo -u mad npm ci
sudo -u mad npx prisma generate
sudo -u mad npm run build
sudo -u mad npx prisma migrate deploy    # applies the new migrations, never resets anything
systemctl restart mad
sleep 3
systemctl is-active mad
