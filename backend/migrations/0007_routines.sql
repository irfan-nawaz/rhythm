-- Fitness: one workout in progress at a time, and routines ("Push day") to
-- start from.

-- Every tap on "Start workout" used to create a workout, so going back and
-- tapping again left empty ones "in progress". Tidy what's there: extra open
-- workouts with sets are finished at their last set, extra empty ones go.
-- Each person keeps their most recent open workout.
with extra as (
  select id from (
    select id, row_number() over (partition by user_id order by started_at desc) as n
    from workouts where ended_at is null
  ) ranked
  where n > 1
)
update workouts w
set ended_at = (select max(s.created_at) from workout_sets s where s.workout_id = w.id)
where w.id in (select id from extra)
  and exists (select 1 from workout_sets s where s.workout_id = w.id);

delete from workouts w
where w.ended_at is null
  and not exists (select 1 from workout_sets s where s.workout_id = w.id)
  and w.id not in (select distinct on (user_id) id from workouts where ended_at is null order by user_id, started_at desc);

-- From now on the database keeps it to one: two "Start" taps that race each
-- other end up with the same workout (see POST /api/workouts).
create unique index workouts_one_open_idx on workouts (user_id) where ended_at is null;

-- A routine is a named list of exercises with target sets and reps.
create table routines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  name text not null check (length(name) between 1 and 60),
  emoji text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index routines_user_name_key on routines (user_id, lower(name));

create table routine_exercises (
  routine_id uuid not null references routines (id) on delete cascade,
  position smallint not null,
  exercise_id uuid not null references exercises (id) on delete restrict,
  sets smallint not null default 3 check (sets between 1 and 20),
  -- No target reps for timed exercises (a plank, a run).
  reps smallint check (reps between 1 and 100),
  primary key (routine_id, position)
);

-- A workout remembers the routine it came from, and its own plan: the
-- exercises and targets it started with, plus any added on the way. Copying
-- the plan means editing a routine later doesn't rewrite past workouts.
alter table workouts
  add column routine_id uuid references routines (id) on delete set null,
  add column plan jsonb not null default '[]';
create index workouts_routine_idx on workouts (routine_id, started_at desc) where routine_id is not null;
