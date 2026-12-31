#!/usr/bin/env bash
# Gives a person a login that can look at Rhythm's database and can't change it.
# On the Proxmox host, from the deploy folder:
#
#   pct push 130 data/reader.sh /root/reader.sh
#   pct exec 130 -- bash /root/reader.sh ravi            a login for 90 days, or a new password for it
#   pct exec 130 -- bash /root/reader.sh ravi --remove   takes it away
#
# Run it again after an update of Rhythm: a new table stays closed until then.
set -euo pipefail

DAYS=90
# What readers may see. Everything else stays closed, new tables too, until somebody
# adds them here. Money, weight and what people ask the assistant are left out on
# purpose: nobody needs those to find a bug.
OPEN="users groups members invites sessions tasks task_completions notifications push_subscriptions
  webhooks foods food_entries recipes recipe_ingredients meal_plan pantry_staples grocery_checks
  grocery_extras exercises workouts workout_sets routines routine_exercises schema_migrations"
# Columns that work like a key stay closed in those tables too: every name with one of
# these words in it, and two more. "item_key" and "occurrence_key" only sound like one.
KEYS='password|secret|token|hash|key|auth|endpoint|challenge|p256dh|topic'
CLOSED="sessions.id webhooks.url"
HARMLESS="item_key occurrence_key"

name=${1:-}
[[ $name =~ ^[a-z][a-z0-9]*$ && $# -le 2 && ${2:---remove} = --remove ]] || { sed -n '2,9p' "$0" | cut -c3-; exit 1; }
psql() { runuser -u postgres -- psql -qAtX -v ON_ERROR_STOP=1 -d rhythm "$@"; }
is() { [ "$(psql -c "select 1 where $1")" = 1 ]; }

reader="exists (select from pg_auth_members where roleid = to_regrole('rhythm_reader') and member = to_regrole('$name'))"
if is "to_regrole('$name') is not null" && ! is "$reader"; then
  echo "\"$name\" already exists in Postgres, and not as a reader. Choose another name."; exit 1
fi

if [ $# = 2 ]; then
  is "$reader" || { echo "There is no reader called $name."; exit 1; }
  psql -c "alter role $name nologin" -c "select pg_terminate_backend(pid) from pg_stat_activity where usename = '$name'" \
    -c "drop role $name" >/dev/null
  echo "$name can't get into the database any more."
  exit 0
fi

# What the group "rhythm_reader" may do. Each run starts from nothing, so a table or a
# column that leaves the lists above is closed again.
psql -v open="$OPEN" -v keys="$KEYS" -v closed="$CLOSED" -v harmless="$HARMLESS" <<'SQL'
begin;
select 'create role rhythm_reader nologin' where to_regrole('rhythm_reader') is null \gexec
-- Everybody may make temporary tables and large objects unless told otherwise.
revoke temporary on database rhythm from public;
revoke execute on function lo_creat(integer), lo_create(oid), lo_from_bytea(oid, bytea) from public;
revoke all on all tables in schema public from rhythm_reader;
select format('revoke all (%s) on %I from rhythm_reader', string_agg(quote_ident(attname), ', '), relname)
  from pg_attribute join pg_class on pg_class.oid = attrelid
  where relnamespace = 'public'::regnamespace and relkind = 'r' and attnum > 0 and not attisdropped
  group by relname \gexec
create temp table seen on commit drop as
  select relname, attname, attnum,
         relname || '.' || attname = any (string_to_array(:'closed', ' '))
           or (attname ~ :'keys' and attname <> all (string_to_array(:'harmless', ' '))) as locked
  from pg_attribute join pg_class on pg_class.oid = attrelid
  where relnamespace = 'public'::regnamespace and relkind = 'r' and attnum > 0 and not attisdropped
    and relname = any (regexp_split_to_array(trim(:'open'), '\s+'));
select format('grant select (%s) on %I to rhythm_reader', string_agg(quote_ident(attname), ', ' order by attnum), relname)
  from seen where not locked group by relname \gexec
grant usage on schema public to rhythm_reader;
\echo Open, without the columns in brackets:
select '  ' || relname || coalesce(' (' || string_agg(attname, ', ' order by attnum) filter (where locked) || ')', '')
  from seen group by relname order by relname;
\echo Closed:
select '  ' || string_agg(relname, ', ' order by relname) from pg_class
  where relnamespace = 'public'::regnamespace and relkind = 'r' and relname not in (select relname from seen);
commit;
SQL

# From your own network only, which arrives here with the Proxmox host's address, and
# only encrypted.
hba=$(psql -c 'show hba_file')
grep -q '+rhythm_reader' "$hba" ||
  printf '\n# People who may look at the data, over Tailscale (reader.sh).\nhostssl rhythm +rhythm_reader 10.10.30.1/32 scram-sha-256\n' >>"$hba"
psql -c 'select pg_reload_conf()' >/dev/null

password=$(openssl rand -hex 16)
until=$(date -d "+$DAYS days" +%F)
is "$reader" || psql -c "create role $name login in role rhythm_reader"
# The password goes in on stdin, so it never shows up in the list of running programs.
psql >/dev/null <<SQL
alter role $name password '$password' valid until '$until' connection limit 3;
alter role $name set default_transaction_read_only = on;
alter role $name set statement_timeout = '30s';
alter role $name set idle_in_transaction_session_timeout = '60s';
SQL

cat <<END

$name can look at the data until $until, with Tailscale on:

  Host      10.10.30.30
  Port      5432
  Database  rhythm
  User      $name
  Password  $password
  SSL       require
END
