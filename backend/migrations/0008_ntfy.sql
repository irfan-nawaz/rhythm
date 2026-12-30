-- ntfy (https://ntfy.sh): reminders in the ntfy app. The ntfy server runs on
-- its own, shared with other apps or ntfy.sh itself; Rhythm only publishes to
-- it (NTFY_URL, see src/ntfy.ts).

-- The private topic of each person who turned ntfy on. Its random name is all
-- that keeps it private, like a secret calendar link: only its owner sees it,
-- and they can swap it for a new one.
alter table users add column ntfy_topic text;
create unique index users_ntfy_topic_key on users (ntfy_topic);

-- The Done and Snooze buttons in the ntfy app call
-- /api/reminder-actions/<token>/done without a session. The token is random,
-- stored only as its SHA-256, and works for that one reminder for a day.
-- Adding a column without a default is instant on a big table; the index is
-- partial, but building it still reads the table once while writes wait.
alter table notifications add column action_token text;
create unique index notifications_action_token_key on notifications (action_token) where action_token is not null;
