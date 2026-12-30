-- Other AI apps, such as Claude, that work with Rhythm over MCP. An app signs
-- in with OAuth: the person allows it once, and can end it in Settings.

create table connected_apps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  -- What the app calls itself, and the address it went back to after "Allow".
  -- An app can pick any name, so the address is always shown next to it.
  name text not null,
  host text not null,
  client_id text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index connected_apps_user_idx on connected_apps (user_id, created_at);

-- What an app signs in with: a code for a minute, an access token for an hour,
-- a refresh token for 90 days. Only their SHA-256 is kept.
create table app_tokens (
  hash text primary key,
  app_id uuid not null references connected_apps (id) on delete cascade,
  kind text not null check (kind in ('code', 'access', 'refresh')),
  -- Codes only: what has to match when the code is exchanged.
  redirect_uri text,
  code_challenge text,
  expires_at timestamptz not null,
  -- A code works once, and a refresh token is replaced every time it's used.
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index app_tokens_app_idx on app_tokens (app_id);
create index app_tokens_expires_idx on app_tokens (expires_at);
