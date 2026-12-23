-- Finding out why Ask Rhythm gave a wrong or a slow answer.

-- One row for every time the model was asked, in order: what it took, what it
-- wrote, which tools it used and why a check refused it. Goes with its chat.
create table assistant_calls (
  id bigint generated always as identity primary key,
  message_id uuid not null references assistant_messages (id) on delete cascade,
  -- 'coordinator', or the specialist that asked.
  helper text not null,
  model text not null,
  tokens_in int,
  tokens_out int,
  ms int not null,
  said text not null,
  tools jsonb not null default '[]',
  problem text,
  created_at timestamptz not null default now()
);
create index assistant_calls_message_idx on assistant_calls (message_id, id);

-- Which version of the instructions and tools an answer was made with, and
-- whether the second model gave it because the first one was down.
alter table assistant_messages
  add column instructions text,
  add column fallback boolean not null default false;

-- Answers somebody reported as wrong, for whoever runs this server. The person
-- chose to share these. A copy, because a new chat deletes the old one: the
-- report would be gone before anybody read it. Kept for 90 days.
create table assistant_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  -- The answer it's about. No reference: that row may be gone.
  message_id uuid not null unique,
  comment text,
  question text not null,
  answer text not null,
  -- The chat before it, the model, the cards and every call.
  details jsonb not null,
  created_at timestamptz not null default now()
);
create index assistant_reports_created_idx on assistant_reports (created_at);
create index assistant_reports_user_idx on assistant_reports (user_id);

-- The help pages are searched in memory now: there are only some 25, and that
-- way they always match the version that runs. No release ever read this table.
drop table help_pages;
