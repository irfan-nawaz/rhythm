-- Money: where it sits (accounts and their values over time), what was spent
-- and received (entries), budgets, money coming in on a schedule (income),
-- what it's being saved for (goals) and each person's own settings and
-- targets. All of it is private to one person. Bills are tasks with an
-- amount, so they already have dates, reminders, carry-over and sharing.

alter table tasks
  add column amount numeric(14, 2) check (amount > 0),
  add column money_category text;

create table money_settings (
  user_id uuid primary key references users (id) on delete cascade,
  currency char(3) not null default 'INR',
  -- Warn when spendable money would drop below this, not only below zero.
  cushion numeric(14, 2) not null default 0 check (cushion >= 0),
  emergency_months smallint not null default 6 check (emergency_months between 0 and 36),
  -- The person's own target mix, in percent. All null means no target.
  target_cash smallint check (target_cash between 0 and 100),
  target_debt smallint check (target_debt between 0 and 100),
  target_equity smallint check (target_equity between 0 and 100),
  target_gold smallint check (target_gold between 0 and 100),
  target_other smallint check (target_other between 0 and 100),
  -- Paying a bill on Today records the expense against this account.
  main_account_id uuid,
  -- The daily forecast check (scheduler), 08:00 in the person's time zone.
  next_check_at timestamptz,
  created_at timestamptz not null default now()
);
create index money_settings_next_check_idx on money_settings (next_check_at) where next_check_at is not null;

create table money_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  name text not null check (length(name) between 1 and 60),
  kind text not null check (kind in ('bank', 'cash', 'deposit', 'stocks', 'funds', 'retirement', 'gold', 'property', 'other')),
  asset_class text not null check (asset_class in ('cash', 'debt', 'equity', 'gold', 'other')),
  -- Bills and everyday spending come out of these.
  spendable boolean not null default false,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create index money_accounts_user_idx on money_accounts (user_id);

alter table money_settings
  add constraint money_settings_main_account_fk foreign key (main_account_id) references money_accounts (id) on delete set null;

-- What an account was worth on a day, as the person typed it. The latest
-- row is its value; the history draws the net worth trend.
create table money_balances (
  account_id uuid not null references money_accounts (id) on delete cascade,
  recorded_on date not null,
  balance numeric(14, 2) not null,
  recorded_at timestamptz not null default now(),
  primary key (account_id, recorded_on)
);

create table money_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  kind text not null check (kind in ('expense', 'income')),
  amount numeric(14, 2) not null check (amount > 0),
  category text not null,
  note text check (length(note) <= 200),
  spent_on date not null,
  account_id uuid references money_accounts (id) on delete set null,
  -- Set when ticking off a bill recorded it; unticking the bill removes it.
  task_id uuid references tasks (id) on delete set null,
  occurrence_date date,
  created_at timestamptz not null default now()
);
create index money_entries_user_date_idx on money_entries (user_id, spent_on desc);
create unique index money_entries_bill_idx on money_entries (task_id, occurrence_date) where task_id is not null;

create table money_budgets (
  user_id uuid not null references users (id) on delete cascade,
  category text not null,
  monthly_limit numeric(14, 2) not null check (monthly_limit > 0),
  primary key (user_id, category)
);

-- Money coming in on a schedule (a salary on the 1st), for the forecast.
create table money_income (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  name text not null check (length(name) between 1 and 60),
  amount numeric(14, 2) not null check (amount > 0),
  schedule_type text not null check (schedule_type in ('weekly', 'every_n_days', 'monthly', 'yearly', 'once')),
  days_of_week smallint[],
  day_of_month smallint check (day_of_month between 1 and 31),
  month_of_year smallint check (month_of_year between 1 and 12),
  interval_days smallint check (interval_days between 1 and 365),
  start_date date,
  account_id uuid references money_accounts (id) on delete set null,
  created_at timestamptz not null default now()
);
create index money_income_user_idx on money_income (user_id);

create table money_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  name text not null check (length(name) between 1 and 60),
  emoji text,
  target_amount numeric(14, 2) not null check (target_amount > 0),
  target_date date,
  -- Progress is this account's value when set, otherwise saved_amount.
  account_id uuid references money_accounts (id) on delete set null,
  saved_amount numeric(14, 2) not null default 0 check (saved_amount >= 0),
  created_at timestamptz not null default now()
);
create index money_goals_user_idx on money_goals (user_id);

-- Some money warnings aren't about a task (over budget, balances out of
-- date). The existing dedupe index treats a null task_id as distinct, so
-- these get their own: one per person, kind and key.
create unique index notifications_dedupe_no_task on notifications (user_id, kind, occurrence_key) where task_id is null;
