#!/usr/bin/env bash
# Backs Postgres up to Cloudflare R2, outside your house: every change within a
# minute, a small backup every night and a full one every Sunday, for four weeks.
# You can go back to any minute in between. Everything is encrypted before it
# leaves this container.
# Run it on the Proxmox host, from the deploy folder, after data/setup.sh:
#
#   pct push 130 data/backup.sh /root/backup.sh && pct exec 130 -- bash /root/backup.sh
#
# It asks for the R2 bucket and its key the first time. Safe to run again.
#
# On a new machine, when the bucket already holds your backup, add "existing". It
# then asks for the passphrase too, and stops so that you can bring the data back:
#
#   pct exec 130 -- bash /root/backup.sh existing
set -euo pipefail

PG=${PG:-18}
mode=${1:-}
CONFIG=/etc/pgbackrest/pgbackrest.conf
PASSPHRASE=/root/backup-passphrase.txt

say() { printf '\n== %s\n' "$*"; }
psql() { runuser -u postgres -- psql -qAtX -v ON_ERROR_STOP=1 "$@"; }
backrest() { runuser -u postgres -- pgbackrest --stanza=rhythm "$@"; }

if [ ! -f "$CONFIG" ]; then
  say "Where the backups go"
  read -rp "R2 account ID (it is in the bucket's S3 API address): " account
  read -rp "Bucket [rhythm-backups]: " bucket
  read -rp "Access key ID: " key
  read -rsp "Secret access key: " secret
  echo
  if [ "$mode" = existing ]; then
    read -rsp "Passphrase of the backup: " passphrase
    echo
    (umask 077; printf '%s\n' "$passphrase" >"$PASSPHRASE")
  fi
  [ -f "$PASSPHRASE" ] || (umask 077; openssl rand -base64 36 >"$PASSPHRASE")
  install -d -m 750 -o root -g postgres /etc/pgbackrest
  (umask 077; cat >"$CONFIG" <<EOF
[global]
repo1-type=s3
repo1-s3-endpoint=${R2_ENDPOINT:-$account.r2.cloudflarestorage.com}
repo1-s3-bucket=${bucket:-rhythm-backups}
repo1-s3-region=auto
repo1-s3-uri-style=path
repo1-s3-key=$key
repo1-s3-key-secret=$secret
repo1-path=/postgres
repo1-bundle=y
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=$(cat "$PASSPHRASE")
repo1-retention-full=4
compress-type=zst
start-fast=y
log-level-console=warn

[rhythm]
pg1-path=/var/lib/postgresql/$PG/main
EOF
  )
  chown root:postgres "$CONFIG" && chmod 640 "$CONFIG"
fi

say "Reaching R2"
if [ "$mode" = existing ]; then
  if backrest --output=json info | grep -q '"code":0'; then
    backrest info
    echo
    echo "This is your backup. To bring the data back:  bash /root/restore.sh real latest"
    exit 0
  fi
  rm -f "$CONFIG" "$PASSPHRASE"
  echo "There is no backup that these values open. Check them and run this again."
  exit 1
fi
if ! backrest stanza-create; then
  rm -f "$CONFIG"
  echo "That didn't work. Check the four values and run this again; it will ask for them again."
  exit 1
fi

say "Postgres sends every change to the backup"
cat >"/etc/postgresql/$PG/main/conf.d/backup.conf" <<'EOF'
archive_mode = on
archive_command = 'pgbackrest --stanza=rhythm archive-push %p'
# Send at least once a minute, so a crash loses at most a minute.
archive_timeout = 60s
EOF
systemctl restart "postgresql@$PG-main"
backrest check && echo "R2 answers, and a change arrived there."

say "A backup every night at 01:30, a full one on Sundays"
cat >/etc/systemd/system/rhythm-backup.service <<'EOF'
[Unit]
Description=Back Rhythm's database up to R2

[Service]
Type=oneshot
User=postgres
ExecStart=/bin/sh -c 'type=diff; [ "$(date +%%u)" = 7 ] && type=full; exec pgbackrest --stanza=rhythm --type=$type backup'
EOF
cat >/etc/systemd/system/rhythm-backup.timer <<'EOF'
[Unit]
Description=Back Rhythm's database up every night

[Timer]
OnCalendar=*-*-* 01:30
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now rhythm-backup.timer >/dev/null 2>&1

say "The first backup"
systemctl start rhythm-backup.service
backrest info

say "Done. Keep this passphrase in your password manager."
echo "Without it nobody can read the backups, and that includes you:"
cat "$PASSPHRASE"
