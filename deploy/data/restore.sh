#!/usr/bin/env bash
# Brings Rhythm's database back from the backup in R2.
#
# Practise first, every month. This makes a copy next to the real database,
# shows what is in it, and throws it away:
#
#   pct push 130 data/restore.sh /root/restore.sh && pct exec 130 -- bash /root/restore.sh practise
#
# For real, to a moment before the damage, in your own time zone:
#
#   pct exec 130 -- bash /root/restore.sh real "2026-12-24 09:15"
#
# For real, up to the last change that reached R2, when the machine is lost:
#
#   pct exec 130 -- bash /root/restore.sh real latest
set -euo pipefail

PG=${PG:-18}
mode=${1:-} moment=${2:-}
real=/var/lib/postgresql/$PG/main
copy=/var/lib/postgresql/$PG/practice
bin=/usr/lib/postgresql/$PG/bin

say() { printf '\n== %s\n' "$*"; }
as_pg() { runuser -u postgres -- "$@"; }
restore() { # folder, then more options
  local folder=$1
  shift
  local target=()
  [ -z "$moment" ] || [ "$moment" = latest ] || target=(--type=time "--target=$(date -d "$moment" '+%Y-%m-%d %H:%M:%S%:z')" --target-action=promote)
  as_pg pgbackrest --stanza=rhythm "--pg1-path=$folder" "${target[@]}" "$@" restore
}
summary() { # port
  as_pg psql -p "$1" -d rhythm -qAt -F '  ' -c "
    select 'people', count(*)::text from users union all
    select 'tasks', count(*)::text from tasks union all
    select 'ticked off', count(*)::text from task_completions union all
    select 'newest tick', coalesce(max(completed_at)::text, 'none') from task_completions"
}

case $mode in
  practise)
    started=$(date +%s)
    say "Fetching a copy${moment:+ as it was at $moment}"
    rm -rf "$copy"
    install -d -o postgres -g postgres -m 700 "$copy"
    restore "$copy" --archive-mode=off
    # It borrows the real one's settings, but listens only inside this container.
    as_pg "$bin/pg_ctl" -s -w -t 600 -D "$copy" -l /tmp/practice.log start -o "\
      -c config_file=/etc/postgresql/$PG/main/postgresql.conf -c data_directory=$copy \
      -c hba_file=/etc/postgresql/$PG/main/pg_hba.conf -c external_pid_file=/tmp/practice.pid \
      -c port=5433 -c listen_addresses= -c archive_mode=off"
    until [ "$(as_pg psql -p 5433 -qAtc 'select pg_is_in_recovery()')" = f ]; do sleep 1; done
    say "In the copy"
    summary 5433
    say "In the real database, now"
    summary 5432
    as_pg "$bin/pg_ctl" -s -D "$copy" -m fast stop
    rm -rf "$copy"
    say "The copy worked and is gone again. It took $(($(date +%s) - started)) seconds."
    ;;
  real)
    [ -n "$moment" ] || { echo "Say which moment to go back to, for example \"2026-12-24 09:15\", or latest"; exit 1; }
    if [ "$moment" = latest ]; then
      echo "This replaces the real database with the newest state in the backup."
    else
      echo "This replaces the real database with the one from $moment."
      echo "Everything that happened after that is lost."
    fi
    read -rp "Type restore to go on: " answer
    [ "$answer" = restore ] || { echo "Nothing changed."; exit 1; }
    systemctl stop "postgresql@$PG-main"
    restore "$real" --delta
    systemctl start "postgresql@$PG-main"
    until [ "$(as_pg psql -qAtc 'select pg_is_in_recovery()' 2>/dev/null)" = f ]; do sleep 1; done
    say "The database is back"
    summary 5432
    if systemctl cat rhythm-backup.service >/dev/null 2>&1; then
      say "Making a new backup of it"
      systemctl start rhythm-backup.service
    else
      say "Now run setup.sh once more, for the passwords, and then backup.sh, to go on backing up"
    fi
    ;;
  *)
    sed -n '2,15p' "$0" | cut -c3-
    exit 1
    ;;
esac
