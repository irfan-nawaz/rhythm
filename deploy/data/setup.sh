#!/usr/bin/env bash
# Sets up the data container: Postgres for Rhythm's records, a Valkey (the open
# source Redis) for its cache, and a second one for its queue.
# Run it on the Proxmox host, from the deploy folder:
#
#   pct push 130 data/setup.sh /root/setup.sh && pct exec 130 -- bash /root/setup.sh
#
# Safe to run again: it keeps the data and the passwords.
set -euo pipefail

PG=${PG:-18}                       # Postgres version
ADDRESS=10.10.30.30                # this container
CLIENTS=10.10.20.0/24              # only the cluster may connect
ADDRESSES=/root/rhythm-data.env    # what Rhythm needs to connect, passwords included

say() { printf '\n== %s\n' "$*"; }
psql() { runuser -u postgres -- psql -qAtX -v ON_ERROR_STOP=1 "$@"; }

say "Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates openssl postgresql-common valkey-server unattended-upgrades >/dev/null
if ! apt-cache show "postgresql-$PG" >/dev/null 2>&1; then
  # Debian ships an older Postgres. This adds the Postgres project's own packages.
  /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y >/dev/null
fi
apt-get install -y -qq "postgresql-$PG" pgbackrest >/dev/null

if [ ! -f "$ADDRESSES" ]; then
  say "First run: making passwords"
  db=$(openssl rand -hex 24) cache=$(openssl rand -hex 24) queue=$(openssl rand -hex 24)
  (umask 077; cat >"$ADDRESSES" <<EOF
DATABASE_URL=postgres://rhythm:$db@$ADDRESS:5432/rhythm
CACHE_URL=redis://:$cache@$ADDRESS:6379
QUEUE_URL=redis://:$queue@$ADDRESS:6380
EOF
  )
fi
password() { sed -nE "s#^$1=[a-z]+://[a-z]*:([^@]+)@.*#\1#p" "$ADDRESSES"; }

say "Postgres $PG"
conf=/etc/postgresql/$PG/main
cat >"$conf/conf.d/rhythm.conf" <<EOF
listen_addresses = '*'
max_connections = 100
# Sized for a 2 GB container that also runs the two Valkeys.
shared_buffers = 384MB
effective_cache_size = 1GB
maintenance_work_mem = 128MB
work_mem = 8MB
random_page_cost = 1.1
# Queries slower than half a second go to the log.
log_min_duration_statement = 500
EOF
grep -qF "$CLIENTS" "$conf/pg_hba.conf" ||
  printf '\n# Rhythm, from the cluster only.\nhost rhythm rhythm %s scram-sha-256\n' "$CLIENTS" >>"$conf/pg_hba.conf"
systemctl restart "postgresql@$PG-main"
[ -n "$(psql -c "select 1 from pg_roles where rolname = 'rhythm'")" ] || psql -c "create role rhythm login"
psql -c "alter role rhythm password '$(password DATABASE_URL)'"
[ -n "$(psql -c "select 1 from pg_database where datname = 'rhythm'")" ] || psql -c "create database rhythm owner rhythm"

say "Valkey: cache and queue"
systemctl disable --now valkey-server >/dev/null 2>&1 || true # the package's own instance
valkey() { # name port password, then its own settings on stdin
  install -d -o valkey -g valkey -m 750 "/var/lib/valkey/$1"
  { cat <<EOF
bind 0.0.0.0
port $2
requirepass $3
dir /var/lib/valkey/$1
logfile ""
EOF
    cat; } >"/etc/valkey/valkey-$1.conf"
  chown valkey:valkey "/etc/valkey/valkey-$1.conf"
  chmod 640 "/etc/valkey/valkey-$1.conf"
  systemctl enable "valkey-server@$1" >/dev/null 2>&1
  systemctl restart "valkey-server@$1"
}
# The cache may forget: at 128 MB it drops what was used longest ago.
valkey cache 6379 "$(password CACHE_URL)" <<'EOF'
maxmemory 128mb
maxmemory-policy allkeys-lru
save ""
appendonly no
EOF
# The queue may not: a lost job is a reminder that never arrives.
valkey queue 6380 "$(password QUEUE_URL)" <<'EOF'
maxmemory-policy noeviction
appendonly yes
appendfsync everysec
save ""
EOF

say "Checking"
psql -d rhythm -c "select 'postgres  ' || current_setting('server_version')"
for name in CACHE_URL QUEUE_URL; do
  port=$(sed -nE "s#^$name=.*:([0-9]+)\$#\1#p" "$ADDRESSES")
  printf '%-10s%s\n' "${name%_URL}" "$(REDISCLI_AUTH=$(password $name) valkey-cli -p "$port" ping)"
done
say "Done. Rhythm connects with these (they are in $ADDRESSES):"
cat "$ADDRESSES"
