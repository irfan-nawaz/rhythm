-- Ask Rhythm: an assistant that looks things up and prepares changes. Nothing
-- it prepares happens until the person approves it.

-- One conversation per person: a new one takes the place of the last.
create table assistant_chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users (id) on delete cascade,
  created_at timestamptz not null default now(),
  -- The scheduler deletes a chat 30 days after its last message.
  updated_at timestamptz not null default now()
);
create index assistant_chats_updated_idx on assistant_chats (updated_at);

-- A question and its answer are two rows. The answer starts as 'queued' and is
-- the record of the work: a worker fills it in, and the job in the queue only
-- points at it.
create table assistant_messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references assistant_chats (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  -- Both rows are written at the same moment, so time alone wouldn't order them.
  position bigint generated always as identity,
  role text not null check (role in ('person', 'assistant')),
  text text not null default '',
  status text not null default 'done' check (status in ('queued', 'working', 'done', 'failed', 'stopped')),
  -- Which specialists answered, and what they looked at: shown under the answer.
  specialists text[] not null default '{}',
  steps jsonb not null default '[]',
  model text,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index assistant_messages_chat_idx on assistant_messages (chat_id, position);
-- One answer at a time for each person: a double tap can't start two.
create unique index assistant_messages_one_open_idx on assistant_messages (user_id) where status in ('queued', 'working');
-- The scheduler's sweep for answers whose job got lost reads only this.
create index assistant_messages_open_idx on assistant_messages (created_at) where status in ('queued', 'working');

-- Questions per person per day, for the daily limit. Apart from the messages,
-- so that deleting a chat doesn't start the count again.
create table assistant_usage (
  user_id uuid not null references users (id) on delete cascade,
  day date not null,
  questions int not null,
  primary key (user_id, day)
);

-- Changes that wait for a yes. payload is what would be done, card is what the
-- person reads before deciding.
create table assistant_drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  -- The answer it belongs to. Null when another AI app prepared it (app).
  message_id uuid references assistant_messages (id) on delete cascade,
  app text,
  tool text not null,
  payload jsonb not null,
  card jsonb not null,
  -- What it's about. A newer draft about the same thing takes the place of an
  -- older one that's still waiting.
  about text not null,
  status text not null default 'waiting' check (status in ('waiting', 'applying', 'approved', 'declined', 'replaced', 'failed')),
  error text,
  href text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index assistant_drafts_message_idx on assistant_drafts (message_id) where message_id is not null;
create index assistant_drafts_waiting_idx on assistant_drafts (user_id, created_at desc) where status = 'waiting';

-- Rhythm's help, one short page per question, for the Support specialist.
-- Loaded by the seed script; the search column keeps itself up to date.
create table help_pages (
  slug text primary key,
  title text not null,
  body text not null,
  search tsvector generated always as (setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', body), 'B')) stored
);
create index help_pages_search_idx on help_pages using gin (search);
