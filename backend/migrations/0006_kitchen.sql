-- Kitchen: recipes, a weekly meal plan and the grocery list worked out from
-- it. All of it belongs to a group (Personal or a family group like Home),
-- so the family plans together and whoever is at the shop can tick things
-- off.

create table recipes (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references groups (id) on delete cascade,
  title text not null check (length(title) between 1 and 80),
  emoji text,
  servings smallint not null default 2 check (servings between 1 and 50),
  prep_minutes smallint check (prep_minutes between 0 and 1440),
  steps text check (length(steps) <= 4000),
  -- Per serving and optional; with them, a planned meal logs in one tap.
  kcal real check (kcal >= 0),
  protein_g real check (protein_g >= 0),
  carbs_g real check (carbs_g >= 0),
  fat_g real check (fat_g >= 0),
  created_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index recipes_group_idx on recipes (group_id);

create table recipe_ingredients (
  recipe_id uuid not null references recipes (id) on delete cascade,
  position smallint not null,
  name text not null check (length(name) between 1 and 80),
  -- No quantity means "to taste": it goes on the list without an amount.
  quantity numeric(10, 2) check (quantity > 0),
  unit text check (unit in ('g', 'kg', 'ml', 'l', 'pcs', 'tsp', 'tbsp', 'cup', 'bunch', 'pack')),
  primary key (recipe_id, position)
);

-- What the group eats when: a recipe for a number of people, or just a
-- note ("Eating out", "Leftovers"). A meal can have several.
create table meal_plan (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references groups (id) on delete cascade,
  day date not null,
  meal text not null check (meal in ('breakfast', 'lunch', 'dinner', 'snack')),
  recipe_id uuid references recipes (id) on delete cascade,
  servings smallint not null default 2 check (servings between 1 and 50),
  note text check (length(note) <= 80),
  created_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (recipe_id is not null or note is not null)
);
create index meal_plan_group_day_idx on meal_plan (group_id, day);
-- A recipe's next planned day, and deleting a recipe (which removes its
-- planned meals) without scanning the whole plan.
create index meal_plan_recipe_day_idx on meal_plan (recipe_id, day) where recipe_id is not null;

-- The grocery list itself isn't stored: it's added up from the plan each
-- time, so it follows every change to the plan. What's stored is what
-- people did with each item that week: bought it, already have it, or (for
-- a staple that's usually at home) need it after all.
--
-- `covered` is how much the list asked for when it was ticked, e.g.
-- {"g": 500, "pcs": 3}. If the plan later needs more, the item comes back
-- with just the difference.
create table grocery_checks (
  group_id uuid not null references groups (id) on delete cascade,
  week_start date not null,
  item_key text not null,
  status text not null check (status in ('bought', 'have', 'need')),
  covered jsonb not null default '{}',
  checked_by uuid references users (id) on delete set null,
  checked_at timestamptz not null default now(),
  primary key (group_id, week_start, item_key)
);

-- Salt, oil, turmeric: always in the kitchen, so they stay off the list
-- unless someone says they're running low.
create table pantry_staples (
  group_id uuid not null references groups (id) on delete cascade,
  item_key text not null,
  name text not null,
  created_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (group_id, item_key)
);

-- Things to buy that aren't in a recipe: dish soap, bananas.
create table grocery_extras (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references groups (id) on delete cascade,
  week_start date not null,
  name text not null check (length(name) between 1 and 80),
  note text check (length(note) <= 80),
  aisle text not null default 'other',
  bought boolean not null default false,
  created_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index grocery_extras_group_week_idx on grocery_extras (group_id, week_start);

-- A planned meal logged to the food log is measured in servings, not grams.
alter table food_entries
  add column recipe_id uuid references recipes (id) on delete set null,
  add column meal_plan_id uuid references meal_plan (id) on delete set null,
  add column servings real check (servings > 0),
  alter column quantity_g drop not null;
-- NOT VALID: checked for new rows only, so adding it doesn't scan and lock
-- the whole table at deploy time. Every existing row has grams anyway.
alter table food_entries
  add constraint food_entries_amount check (quantity_g is not null or servings is not null) not valid;
create index food_entries_meal_plan_idx on food_entries (meal_plan_id) where meal_plan_id is not null;
create index food_entries_recipe_idx on food_entries (recipe_id) where recipe_id is not null;
