-- Weight: what someone weighed on a day, and the goal they're working towards.
-- Private to the person, like their workouts.

-- One value a day: weighing twice replaces the first. The primary key is also
-- the index every read uses.
create table weights (
  user_id uuid not null references users (id) on delete cascade,
  day date not null,
  kg numeric(5, 2) not null check (kg between 20 and 400),
  recorded_at timestamptz not null default now(),
  primary key (user_id, day)
);

create table weight_goals (
  user_id uuid primary key references users (id) on delete cascade,
  target_kg numeric(5, 2) not null check (target_kg between 20 and 400),
  -- Null: no date in mind.
  target_day date,
  -- Where they were when they set it. Progress is measured from here.
  start_kg numeric(5, 2) not null check (start_kg between 20 and 400),
  start_day date not null
);

-- Only used to keep a goal from going below a healthy weight.
alter table users add column height_cm smallint check (height_cm between 100 and 250);

-- Logging your weight can tick off a "Weigh in" task. NOT VALID: checked for
-- new and changed rows only, so the deploy doesn't scan the table under a lock.
-- Every existing row passed the narrower check.
alter table tasks drop constraint tasks_auto_complete_check;
alter table tasks add constraint tasks_auto_complete_check
  check (auto_complete in ('breakfast', 'lunch', 'dinner', 'snack', 'workout', 'weight')) not valid;
