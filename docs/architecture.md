# Rhythm: architecture and runtime contract

This is the handover from the developers to whoever runs Rhythm in
production. It says what each process needs, how it behaves when things go
wrong, and what is likely to break first under load. The code is done.
Packaging, infrastructure and operations are not, and that's the job.

## The pieces

```mermaid
flowchart LR
  browser([Browser or installed PWA])
  lb[Load balancer / CDN<br/>TLS, routing]
  web[web<br/>Next.js :3000]
  api[api<br/>NestJS + Fastify :4000]
  worker[worker]
  scheduler[scheduler]
  pg[(PostgreSQL)]
  cache[(Valkey: cache<br/>allkeys-lru)]
  queue[(Valkey: queue<br/>noeviction, AOF)]
  ext[Push services, SMTP,<br/>ntfy, webhook receivers]
  model[Model for the assistant:<br/>your own Ollama, or Claude]
  apps([Other AI apps,<br/>such as Claude])

  browser --> lb
  lb -- "/*" --> web
  lb -- "/api/*, /.well-known/oauth-*" --> api
  apps -- "MCP: /api/mcp" --> lb
  web -- "server render:<br/>GET /api/me" --> api
  api --> pg
  api --> cache
  api --> queue
  scheduler --> pg
  scheduler --> queue
  worker --> pg
  worker --> queue
  worker --> cache
  worker --> ext
  worker --> model
```

Four long-running processes, all stateless, all safe to run as several
copies. State lives in Postgres (the record), a Valkey cache (disposable) and
a Valkey queue (must not lose jobs).

| Process | Command | Listens on | Health | Scale |
|---|---|---|---|---|
| web | `node .next/standalone/server.js` | `PORT` (3000) | `GET /healthz` | horizontally |
| api | `node dist/api/main.js` | `PORT` (4000), metrics 9464 | `GET /healthz`, `GET /readyz` | horizontally |
| worker | `node dist/worker/main.js` | metrics 9465 | `GET /healthz` on metrics port | horizontally, `WORKER_CONCURRENCY` jobs each |
| scheduler | `node dist/scheduler/main.js` | metrics 9466 | `GET /healthz` on metrics port | 2 for availability; more adds nothing |
| migrate | `node dist/scripts/migrate.js` | | exits 0 when done | one run per deploy, before new code |
| seed | `node dist/scripts/seed.js` | | exits 0 when done | catalogue upsert, safe on every deploy |

All backend processes come from one build of `backend/` (one image, different
commands). The web app is its own build.

## How a request travels

**Pages.** The browser asks for `/today`. The web server renders the page; to
know who you are it calls `GET /api/me` on the API over the private network
(`API_INTERNAL_URL`), forwarding your cookie and an `x-request-id`. No
session cookie, or a 401, redirects to `/login`.

**API calls.** After the page loads, the browser calls `/api/*` on the same
origin, so the httpOnly session cookie travels with it and no CORS is needed.
In production the load balancer should route `/api/*` straight to the API, and
`/.well-known/oauth-*` with it (see Other AI apps). The web server also has a
rewrite that proxies both; it exists for local development and is fixed at
build time (see risks).

**Live updates.** `GET /api/events` is a server-sent events stream. Each API
process holds one Valkey pattern subscription and fans events out to its own
open streams. Events: `task.changed`, `group.changed`, `money.changed`,
`kitchen.changed`, `fitness.changed`, `assistant.changed`, `notification`, plus
a `ping` every 25 seconds so idle proxies keep the stream open. Browsers reconnect by
themselves when a stream drops, including when its API process shuts down.
WebSockets aren't used: every live update flows from server to browser, and
SSE does that over plain HTTP.

## Configuration and secrets

All configuration is environment variables, validated at start-up; a bad
value stops the process with a message naming it. `backend/.env.example`
documents every variable. In production `NODE_ENV=production`, no `.env`
file is read, and `DATABASE_URL`, `CACHE_URL`, `QUEUE_URL` and `APP_URL` are
required.

Secrets to keep in a secret store:

| Secret | Notes |
|---|---|
| `DATABASE_URL` | contains the database password |
| `SMTP_URL` | contains SMTP credentials |
| `VAPID_PRIVATE_KEY` | must stay the same across deploys: a new key pair invalidates every phone's push subscription |
| `CACHE_URL`, `QUEUE_URL` | if your Valkey uses a password or TLS (`rediss://`) |
| `NTFY_TOKEN` | Rhythm's token on the ntfy server; the server should only let it post to `NTFY_TOPIC_PREFIX*` |
| `ANTHROPIC_API_KEY` | only when `ASSISTANT_MODEL` or `ASSISTANT_FALLBACK_MODEL` is a Claude model; set a spending limit on it |

Webhook signing secrets are generated per webhook and stored in Postgres.

Settings that must match the environment:

- `COOKIE_SECURE=true` anywhere with HTTPS.
- `TRUST_PROXY`: the number of proxies in front of the API. See risks.
- `APP_URL`: the public URL, used in emails and webhook payloads, and by the
  ntfy app's Done and Snooze buttons, so phones must be able to reach it.
- `API_INTERNAL_URL` (web): needed at build time and at run time.

## Health, metrics and logs

**Liveness and readiness.** `/healthz` answers 200 while the process can
serve; restart it if that stops. `/readyz` checks the database and returns 503
when Postgres is unreachable or the process is shutting down; stop sending
traffic when it fails. The cache is reported in `/readyz` but doesn't fail it,
because the API works without it, only slower. The web app's `/healthz`
deliberately doesn't call the API: restarting the web server can't fix the API.

**Metrics.** Every backend process serves Prometheus metrics on its own port,
never on the public port. Besides Node's defaults (CPU, memory, event loop lag,
GC):

| Metric | Process | Watch for |
|---|---|---|
| `http_request_duration_seconds{method,route,status_code}` | api | p95/p99 latency, 5xx rate. Routes are templates (`/api/tasks/:id`), so cardinality stays low |
| `cache_requests_total{result}` | api | hit ratio; `error` means Valkey is down and Postgres takes the load |
| `auth_attempts_total{action,result}` | api | spikes in failures (credential stuffing) |
| `dashboard_section_duration_seconds{section,outcome}` | api | which part of Home is slow; any `timeout` or `error` means people saw Home without that section |
| `sse_connections` | api | open streams per process; uneven spread after deploys |
| `scheduler_tick_duration_seconds` | scheduler | ticks approaching `SCHEDULER_INTERVAL_MS` |
| `scheduler_tasks_checked_total{outcome}` | scheduler | reminders created vs skipped as too late |
| `scheduler_money_checks_total{outcome}` | scheduler | daily money forecasts, `ok` or `short` before a bill |
| `notifications_created_total{kind}` | scheduler, api | reminder volume |
| `queue_jobs{state}` | worker | `waiting` growing means add workers. Every worker reports the same queue, so aggregate with `max`, not `sum` |
| `notification_deliveries_total{channel,result}` | worker | failure rate per channel; `expired` push subscriptions are normal |
| `notification_job_duration_seconds{result}` | worker | slow push services or SMTP |
| `assistant_answer_duration_seconds{result}` | worker | how long people wait for an answer, from the question on; `unreachable`, `missing` or `busy` means the model has a problem |
| `assistant_model_calls_total{model,result}` | worker | a model that fails, also when the fallback hides it |
| `assistant_tokens_total{model,direction}` | worker | how much each model reads (`in`) and writes (`out`): with Claude, the bill |
| `assistant_sent_back_total{problem,next}` | worker | answers a check refused: `numbers` nobody returned, a `claim` that something was done. More after a change of model or instructions means it got worse |
| `assistant_reports_total` | api | answers people reported as wrong |
| `assistant_tool_calls_total{tool,result,from}` | worker, api | what gets looked up, in the chat and by connected apps; many `error`s for one tool mean the model doesn't understand it |
| `assistant_drafts_total{tool,outcome}` | worker, api | prepared changes, and how many were approved or declined |

**Logs.** JSON lines on stdout (pino), one per request with method, route,
status and duration, plus `requestId`. The API accepts an incoming
`x-request-id` or makes one, returns it in the response, and the web server
forwards it on server-side calls, so one ID follows a page render into the
API. Passwords, cookies and authorization headers are redacted.

## Deploys and shutdown

**Migrations.** Plain SQL files in `backend/migrations`, applied in name order,
each in a transaction, recorded in `schema_migrations`. Run
`node dist/scripts/migrate.js` once per deploy, before new code starts (a
Kubernetes Job, an ECS one-off task, a pipeline step). A Postgres advisory lock
makes concurrent runs safe: one applies, the others wait and find nothing to
do. During a rolling deploy old and new code run side by side, so a
migration must work with both: add a column, deploy, backfill, then remove
the old one in a later release.

**Shutdown.** On SIGTERM the API:

1. fails `/readyz` with 503, so the load balancer stops sending new requests;
2. keeps serving for `SHUTDOWN_DELAY_MS` (default 5 s in production) while
   that change reaches the load balancer;
3. closes SSE streams (browsers reconnect to another process);
4. stops accepting connections, finishes in-flight requests;
5. closes database, cache and queue connections and exits.

Give it time to do this: the platform's grace period (Kubernetes
`terminationGracePeriodSeconds`, ECS `stopTimeout`) must exceed the delay plus
your slowest request. The worker finishes its running jobs before exiting,
except answers of the assistant, which can take minutes: those go back in the
queue for another copy. The scheduler finishes its current pass.

Run `node` as the container's main process. `npm start` and some shells don't
pass SIGTERM on, and the process is then killed mid-request.

## Reliability patterns

### Reminders: outbox, queue, idempotent delivery

```mermaid
sequenceDiagram
  participant S as scheduler
  participant P as Postgres
  participant Q as Valkey queue
  participant W as worker
  participant X as push / email / webhook
  S->>P: lock due tasks (FOR UPDATE SKIP LOCKED)
  S->>P: insert notification (unique per task occurrence), move next_check_at
  S->>Q: enqueue job (job id = notification id)
  Q->>W: job
  W->>P: still queued? (skip if already handled)
  W->>X: deliver on each enabled channel
  W->>P: mark sent / skipped, record channels
  Note over S,P: every pass also re-enqueues rows still queued after 2 minutes
```

- Several schedulers can run: `SKIP LOCKED` hands each due task to exactly
  one of them.
- The notification row is written in the same transaction that moves the
  task's next check, so a reminder is never lost or created twice. A unique
  index on the occurrence makes duplicates impossible even across retries.
- Enqueueing happens after the commit. If the process dies in between, the row
  stays `queued`, and every scheduler pass re-enqueues rows queued for more
  than two minutes. Job ids are notification ids, so re-enqueueing a job that
  exists does nothing.
- Delivery is at least once: a job can run twice (a worker crash after
  sending). The worker checks the row's status first and the push carries the
  notification id as its tag, so a repeat replaces rather than duplicates.
- Failures retry 5 times with exponential backoff from 10 seconds. If one
  channel works and another fails, the notification counts as sent and isn't
  retried, so nobody gets the same push twice.
- Reminders more than `NOTIFY_MAX_LATENESS_MINUTES` late (default 180) are
  skipped: after an outage, nobody gets a burst of stale "brush your teeth".

Four kinds of reminder go through this pipeline:

| Kind | When | How |
|---|---|---|
| `task_due` | at the due time, for tasks with "also remind at the due time" | a second scheduler pass over `tasks.next_nudge_at`, same locking and outbox |
| `task_overdue` | at the due time plus grace, if not done | the pass shown above, over `tasks.next_check_at` |
| `task_escalated` | a set time after that (15 minutes to 2 hours), if still not done, to someone else: "if Papa hasn't taken his BP tablet by 9:30, tell me" | a third pass over `tasks.next_escalation_at`, same locking and outbox |
| `task_snoozed` | 15 minutes after someone taps Snooze | `POST /api/tasks/:id/snooze` writes a row with `send_after` and queues a delayed job |
| `money_short` | once a day, if a coming bill can't be covered | a fourth pass over `money_settings.next_check_at` (see Money below) |
| `budget_over` | when spending in a category goes over its monthly budget | written by the API with the spending, then queued |
| `balances_stale` | once a month, if no account value has been typed in for a month | the money pass |

Before sending any of them the worker checks whether the task was ticked
off in the meantime; if so the row becomes `cancelled` instead of `sent`. The
sweep leaves a snoozed row alone until two minutes past its `send_after`.

Reminder pushes carry the task id and the day, and the service worker turns
them into Done and Snooze buttons that call the API directly, using the
session cookie of that browser. If the call fails (signed out, offline), it
shows a second notification saying so rather than failing silently.

### ntfy

[ntfy](https://ntfy.sh) is a fourth channel, for people who'd rather get
reminders in the ntfy app. Rhythm is only a client of an ntfy server that
runs on its own, so the same server can serve other apps (a home lab's
Proxmox alerts, say), or be ntfy.sh itself. Leave `NTFY_URL` out and the
channel is off: the API reports it unavailable and Settings hides it.

- **Topics.** Turning ntfy on in Settings gives the person a private topic:
  `NTFY_TOPIC_PREFIX` plus 24 random characters, about 124 bits. The name is
  all that protects it, like a secret calendar link, so only its owner sees
  it and they can swap it for a new one (`users.ntfy_topic`). The phone
  subscribes without an account.
- **Publishing.** The worker posts each notification as JSON to `NTFY_URL`
  with `NTFY_TOKEN`; on the ntfy server that token should only be allowed to
  post to `NTFY_TOPIC_PREFIX*`. The notification id goes in as the
  sequence ID, so a retried delivery replaces the earlier notification on
  Android rather than adding a second one. Escalations get high priority.
- **Buttons without a session.** The ntfy app can't send Rhythm's cookie, so
  a task reminder's Done and Snooze buttons POST to
  `/api/reminder-actions/<token>/done` (or `/snooze`). The token is 192
  random bits for that one reminder, stored only as its SHA-256
  (`notifications.action_token`), and works for 24 hours as the person the
  reminder went to, through the same code as the app's own buttons
  (`TaskActionsService`). Request logs record the route template rather
  than the URL for any route with a token in it, so logs can't be used to
  press a button or accept an invite. These routes also answer
  `Access-Control-Allow-Origin: *`, so the buttons work in ntfy's web app,
  which runs on the ntfy server's address; with no cookie involved, another
  site gains nothing it didn't already have.
- **Failures.** An unreachable server or an HTTP error counts as a failed
  channel like any other: the reminder is still sent by push or email, and
  `notification_deliveries_total{channel="ntfy",result="failed"}` goes up.
- **Locally,** `compose.yaml` runs an ntfy server on :2586 with a
  development-only token, and `backend/.env.example` points at it.

### Schedules

A task repeats daily, on chosen weekdays, a number of times a week, every N
days, N days after it was last done, monthly (the 31st means the last day of
a shorter month), yearly (29 February falls on the 28th in other years) or
once. The rules live in `backend/src/domain/schedule.ts`: pure functions,
unit tested, used by the API, the scheduler and the seed alike. Each task
row stores its next check, heads-up and escalation times (`next_*_at`), so
the scheduler's passes are index scans rather than schedule maths over
every task.

Bills and one-offs carry over: an unpaid rent stays on Today, under "Still
to do", until it's done, and the tick counts for the day it was due.
"N days after it was last done" counts from the latest completion, so
ticking or unticking one recomputes that task's `next_*_at` times.

### Log once

Logging a meal (`POST /api/nutrition/entries`) or the first set of a workout
(`POST /api/workouts/:id/sets`) ticks off the tasks linked to it: your own
"Lunch" or "Gym". It's an insert into `task_completions` that does nothing
if the day is already ticked, followed by a `task.changed` event, so it adds
one query per logged meal. Linked tasks are only the person's own (in their
personal group, or assigned to them), never a shared unassigned chore.

### Workouts

A person has at most one workout in progress, and the database enforces it
with a partial unique index (`workouts_one_open_idx` on `user_id` where
`ended_at` is null). `POST /api/workouts` reuses an empty workout left open,
finishes one that has sets (at its last set), and inserts with
`ON CONFLICT ... DO UPDATE`, so two taps that race each other both get the
same workout back. Migration 0007 tidied the duplicates earlier taps had left
before adding the index.

A routine is a named plan: exercises with target sets and reps. A workout
copies its plan when it starts, so editing a routine later doesn't change
past workouts. "Last time" for each exercise walks the person's own workouts
newest first (`workouts_user_started_idx`) and stops at the first that has
it, so its cost doesn't grow with how many people do bench press. The
exercise progress page (`GET /api/exercises/:id/progress`) still starts from
every set of that exercise across all users, which is fine for a family and
slow for millions: at that size, add `user_id` to `workout_sets` with an
index on `(user_id, exercise_id)`.

The rules (plans from past workouts, the suggested next set, which routine is
up next) are in `backend/src/domain/fitness.ts`, with unit tests. Seeding the
catalogue also drops its cached copy from Valkey, since a fresh database has
new exercise ids.

### Weight

One value per person per day (`weights`), private like workouts. What people
see is the trend: a straight line fitted through the last 14 days, with recent
days counting more, so a salty dinner doesn't read as a gain. The pace is the
slope of the last 28 days, and needs at least three values over two weeks. A
goal is refused when it's below a BMI of 18.5 for the person's height, or needs
more than 1 kg a week; losing faster than that shows a warning. The rules are in
`backend/src/domain/weight.ts`, with unit tests. Logging a weight ticks off a
linked "Weigh in" task, like meals and workouts do.

### Ask Rhythm

```mermaid
sequenceDiagram
  participant B as browser
  participant A as api
  participant P as Postgres
  participant W as worker
  participant M as model
  B->>A: a question
  A->>P: question, and an empty answer
  A-->>B: 202
  A->>W: job (through the queue)
  W->>M: which specialist?
  loop until it has enough
    W->>M: what would you look at?
    W->>P: look it up, with the person's rights
  end
  W->>P: the answer, and cards for changes
  W-->>B: live event
  B->>A: "Add task" tapped
  A->>P: check the rights again, make the change
```

- **One coordinator, three specialists** (`backend/src/assistant/`). The
  coordinator only decides who answers: Tasks, Fitness or Support. Each has its
  own instructions and four to eight tools. A small model picks the right tool
  from eight much more often than from twenty.
- **Tools look things up or prepare a change, never make one.** A prepared
  change is a row in `assistant_drafts` and a card on the screen. It's made in
  one place, `DraftsService.approve` in the API, when the person taps the
  button (or types just "yes" under a single card), by the same services the
  pages use. Whatever a model says or reads, it has no way to reach that.
- **Answers are checked before anyone sees them** (`checks.ts`): a number that
  no tool returned, a claim that something was done, or a card that isn't there
  sends the answer back once. If it's still wrong, the person sees what the
  tools found instead. That's also why answers don't appear word by word.
- **The work survives restarts.** The empty answer in `assistant_messages` is
  the record and its id is the job id, like notifications. A worker that has to
  stop puts the answer back; one that dies is noticed by the queue; and a
  scheduler pass picks up questions whose job got lost. After 10 minutes it
  gives up and says so.
- **The model** is a setting. Without one the assistant is off and the app
  doesn't show it. All workers together answer `ASSISTANT_CONCURRENCY` questions
  at once: one by default, because one graphics card does one at a time.
- **A second model** (`ASSISTANT_FALLBACK_MODEL`) can answer while the first is
  down. The first then rests for a minute, so that not every question has to
  find out again. The answer says who gave it.
- **The Support specialist** searches Rhythm's help pages
  (`backend/src/scripts/catalog/help.ts`) in memory, by words: some 25 short
  pages, each with the words people use for it in English and Hindi. What the
  search misses the model puts right, because it sees the other titles too.
  There's no vector database. One starts to pay off with thousands of texts, or
  with texts nobody can add search words to: notes, recipes, scanned bills.
  Then `pgvector` goes into the Postgres that's already there.
- **Every call to a model is written down** in `assistant_calls`: tokens, time,
  what it wrote, the tools it used and why a check refused it. An answer also
  keeps `instructions`, a short hash of everything the model was told, so a
  change for the better or worse can be traced to its cause.
- **What's kept.** One chat per person with its trace, deleted 30 days after
  its last message, or by the person at any time. "Wrong answer?" copies one
  answer to `assistant_reports` for whoever runs the server, for 90 days. With a
  private model nothing leaves your network. With Claude, the question and what
  was looked up for it go to Anthropic.

`assistant-lab/` measures how well a model does all this.

### Other AI apps

The same tools are offered over MCP at `POST /api/mcp`, so somebody can use
Rhythm from Claude. The app can look things up as that person; a change it
prepares waits on Ask Rhythm with the app's name on it. Works without
`ASSISTANT_MODEL`: the model is the other app's.

- **Signing in** is OAuth 2.1 with PKCE (`backend/src/api/connect/`). The app
  finds out how from the two documents under `/.well-known`, registers itself,
  and sends the person to `/connect`, which asks "Let Claude use your Rhythm?".
  Registering stores nothing: the client id holds the registration.
- **Where people are sent back to** is limited to `OAUTH_REDIRECT_HOSTS` and to
  apps on their own computer. Without that, anybody could register an app
  called "Claude" that sends the sign-in to themselves.
- **Tokens** are stored as SHA-256. An access token lasts an hour. A refresh
  token is replaced each time it's used, and using an old one again after two
  minutes disconnects the app. "Disconnect" in Settings works at once, because
  tokens are looked up on every request.
- **No state between requests**, so any API copy can answer any of them. Old
  and new versions of the protocol (2025 and 2026-07-28) are both served.
- Claude's own apps call from Anthropic's servers, so `APP_URL` has to be on the
  internet with HTTPS, and nothing in front may challenge `/api/mcp`,
  `/api/oauth/*` or `/.well-known/oauth-*` as a bot.

### Home

Home (`/home`) is where people land after signing in, so it's the most
requested page. It's one request, `GET /api/dashboard`, which builds five
sections side by side: the day's tasks (the same work as Today), money,
food, the shopping list and workouts. Each section has 2 seconds: one that
errors or runs late is left out, named in `unavailable`, and Home shows the
rest with a note and a retry. A section is also left out when the person
doesn't use that part of the app, and looking at Home never sets anything
up (it doesn't create money settings, so it doesn't start daily money
checks).

"Needs you" is worked out in `backend/src/domain/dashboard.ts`, with unit
tests. Most urgent first: late bills, late tasks from the last 3 hours, and
someone else's late task you asked to be told about; then tasks due now and
money running short (as urgent as a late task when it's within a week); then
bills due in the next 3 days, weekly goals with at most one spare day left,
and one line for this morning's older misses; last, budgets gone over and
balances not updated for a month. "Safe to spend" is the forecast's lowest
point in the next 35 days minus the cushion.

### Week, month and year views

`GET /api/calendar?from=&to=` (at most 400 days) returns, for the tasks
Today shows, what was due each day and what got done: per-day totals, the
dated things (bills, birthdays, one-offs), each task's completion rate and,
for ranges up to six weeks, a mark per task per day. It's worked out in the
API process from the schedules and one query for the range's completions;
`backend/src/domain/calendar.ts` holds the logic and its tests.

### Money

Each person's money is theirs alone: accounts, their values over time,
spending and income, budgets, recurring income and goals live in `money_*`
tables, and every query is scoped to the signed-in user's id. Nothing is
fetched from banks or markets; people type values in. Bills are the one
shared part: a bill is a task with an `amount`, so it's shared through
groups like any task. Ticking one off records the spending (a row in
`money_entries` linked to the task and date, against the person's main
account); unticking removes it. A bill can be paid up to 35 days ahead.

An account's current value is the last value typed in plus whatever was
logged against it since. The forecast (`backend/src/domain/money.ts`, unit
tested) walks the next 35 days from the money in spending accounts: everyday
spending at the last 30 days' rate, income on its dates, unpaid bills on
theirs, overdue ones today. If it would drop below the person's cushion, the
Money page says when and by how much.

The scheduler runs the same forecast once a day per person who uses Money,
at a minute between 08:00 and 08:59 local time fixed per person, so a whole
time zone doesn't come due in one tick. A shortfall becomes one `money_short`
notification per bill date (the dedupe index), and the worker drops it if
the bill is paid before it goes out. Money notifications have no Done or
Snooze buttons. Notifications that aren't about a task (`budget_over`,
`balances_stale`) dedupe on a second unique index that covers rows with no
`task_id`.

### Meal prep and groceries

Recipes, the meal plan and the shopping list belong to a group, so everyone
in Home sees and changes the same ones; food logs stay personal. The
shopping list isn't stored. `GET /api/groups/:id/groceries?week=` adds it up
from the plan each time, from today (or the start of a future week) to
Sunday: each recipe's ingredients scaled to the servings planned, merged by
a normalised name ("Tomatoes" and "tomato" are one line), summed per kind of
measure (grams, millilitres, spoons, cups, counts), rounded up to amounts a
shop sells, and sorted into aisles guessed from the name. The rules are in
`backend/src/domain/kitchen.ts`, with unit tests.

What is stored is what people did with the list: `grocery_checks` (bought,
already at home, or needed after all) per group, week and item, with the
amount the list asked for at that moment. If the plan later needs more, the
item comes back with only the difference. `pantry_staples` (salt, oil) stay
off the list unless someone marks them needed, and `grocery_extras` are
things typed in by hand. Every change sends `kitchen.changed` to the group's
members, and their open screens refetch.

Logging a planned meal (`POST /api/meal-plan/:id/log`) adds it to the
person's own food log in servings, with the recipe's nutrition per serving,
and then runs log once. To allow entries without grams, migration 0006 drops
`NOT NULL` from `food_entries.quantity_g` and adds a check that an entry has
grams or servings. The check is added `NOT VALID`: it applies to new rows
only, so the deploy doesn't scan the whole table while holding a lock.
Validate it later with
`ALTER TABLE food_entries VALIDATE CONSTRAINT food_entries_amount`, which
takes a lighter lock.

### Sessions and caching

A session is a random token in an httpOnly, SameSite=Lax cookie; Postgres
stores only its SHA-256 hash. Lookups are cached in Valkey for 5 minutes and
invalidated on sign-out and profile changes. Catalogue food searches are
cached for 10 minutes. Every cache read falls back to Postgres if Valkey fails, so a
cache outage costs latency, not availability. Expired sessions are deleted by
the scheduler.

### Rate limits

Counters live in Valkey, keyed by user when signed in and by client IP when
not: `RATE_LIMIT_MAX` requests a minute (300), and `RATE_LIMIT_AUTH_MAX`
sign-in and sign-up attempts a minute per IP (10). Opening and accepting an
invite link share the sign-in limit. If Valkey is down, limits fail open
rather than blocking everyone.

### Invite links

Owners and admins of a shared group create links at
`/api/groups/:id/invites`. A group link lets up to 10 people join as
members; a link made for a managed member lets one person take that member
over, tasks and history included. Links last 7 days and can be turned off
early. Like sessions, only the token's SHA-256 is stored, so the link is
shown once. Accepting locks the invite row for the whole transaction, so two
people can't both take the last use.

### Webhooks

Each delivery is a POST with a JSON body that also works as a Slack or
Discord message, an `X-Rhythm-Signature: sha256=<hex>` HMAC of the body, and
an `X-Rhythm-Delivery` id. A 5-second timeout, no redirects, and a check that
the URL doesn't resolve to a private, loopback or link-local address (cloud
metadata at 169.254.169.254 included). That check runs when the webhook is
saved and again at every delivery, in case DNS changes. Three webhooks per
account.

## Data

Postgres holds everything that matters: users, sessions, groups and members,
tasks and completions, workouts, sets and routines, weights and weight goals,
foods and food entries, money (accounts, balances, entries, budgets, income,
goals, settings), the kitchen (recipes and their ingredients, the meal plan,
grocery ticks, staples and extras), the assistant (chats, messages, traces,
prepared changes, reports), connected apps and their tokens, notifications, push
subscriptions, webhooks, invites. No extensions are required.

Tables that grow without limit and will need a retention job: `notifications`
(one row per reminder), `task_completions`, `food_entries`, `workout_sets`,
`money_entries`, `money_balances`, and every week's `meal_plan`,
`grocery_checks` and `grocery_extras`. The scheduler cleans up expired
sessions, the assistant's chats after 30 days, and tokens of connected apps
that are over.

The money tables are personal financial data, and weights and chats are
private too. Treat the database, its
backups and its logs accordingly: encryption at rest, restricted access, and
no production copies on laptops.

Back up Postgres (point-in-time recovery). The queue's AOF only protects jobs
in flight; losing it entirely costs at most the reminders in it, and the
sweep re-enqueues anything still marked `queued`. The cache needs no backup.

## What will break first

Ordered roughly by how soon a global load test will find it.

1. **Sign-in is CPU-bound by design.** argon2 hashing takes tens of
   milliseconds of CPU and about 19 MiB of memory per attempt. A test that
   signs in for every virtual user saturates API CPU long before anything
   else. Size CPU for the sign-in rate you expect, and have load tests reuse
   sessions as real users do.
2. **`TRUST_PROXY` decides who gets rate limited.** Behind a load balancer,
   with `TRUST_PROXY=false`, every request seems to come from the load
   balancer, so all signed-out users share one bucket of 10 sign-ins a minute.
   Set too high, clients can fake `X-Forwarded-For` and dodge limits. Set it
   to the real number of hops. If `/api/*` goes through the web server's
   rewrite, that's one more hop.
3. **Database connections run out.** Each process opens up to `DB_POOL_MAX`
   (10). Ten API pods, four workers and two schedulers is already 160,
   above Postgres's default of 100. Add PgBouncer in transaction mode and set
   `DB_PREPARE=false` (prepared statements don't survive transaction pooling).
   Run migrations against Postgres directly, not through PgBouncer: the
   migration lock is a session-level advisory lock.
4. **Food search scans the table.** `ILIKE '%term%'` can't use a normal
   index. Fine for the catalogue; slow once users add thousands of foods. Add
   `pg_trgm` and a GIN trigram index on `foods.name` in a new migration.
5. **Home is the most requested page, and the busiest.** Everyone lands
   on it, and `GET /api/dashboard` does Today's work plus the money forecast
   and the shopping list, about 20 queries. On one API process in testing,
   with 10 requests at a time, it served about 145 a second against about
   200 for `/api/today`; alone it took about 10 ms. Each request can use
   several pool connections at once while its sections run side by side.
   Watch `dashboard_section_duration_seconds`: money and groceries are the
   slowest sections. If Home is the bottleneck, cache those two per person
   (or per group for groceries) for a minute in Valkey and drop the entry on
   `money.changed`, `task.changed` and `kitchen.changed`.
6. **The money forecast is per person, every time.** `GET /api/money` runs
   about a dozen queries and a 35-day walk, and the scheduler runs the same
   once a day for every Money user, spread over 08:00 to 08:59 in each time
   zone. A million users in one time zone is roughly 280 forecasts a second
   for that hour. Watch `scheduler_money_checks_total` and the tick duration;
   more scheduler replicas share the work through `SKIP LOCKED`.
7. **The year view is the heaviest read.** `GET /api/calendar` for a year
   reads every completion in it (thousands of rows for a busy family) and
   walks 365 days for each task in the API process: about 13 ms for the demo
   account, more for big families, and it's CPU on the API, not the
   database. If it shows up in profiles, cache the response per user and
   range for a minute and drop it on `task.changed`.
8. **A tick at the shop is read by the whole family.** The shopping list
   is added up on every read: six queries and some arithmetic in the API.
   Each tick sends `kitchen.changed` to every member, and each open list
   refetches, so one person ticking 30 items while three others watch is
   about 120 list builds. Small for one family; a load test with many
   households shopping at once multiplies it. If it shows up, cache the list
   per group and week in Valkey and drop it on `kitchen.changed`, or put the
   changed item in the event so screens update without refetching.
9. **One Valkey for both cache and queue loses jobs.** The cache evicts keys
   when full (`allkeys-lru`); BullMQ needs `noeviction` or it silently loses
   jobs. Keep them separate, as `compose.yaml` does.
10. **SSE behind proxies.** Long-lived responses meet idle timeouts (the
   25-second heartbeat keeps most of them open), buffering (the API sends
   `X-Accel-Buffering: no` for nginx; check others) and compression that
   holds events back. Browsers allow only six HTTP/1.1 connections per site,
   so serve HTTP/2 at the edge. Long streams also skew least-connections
   balancing, and every API process receives every user's events, which is
   fine up to tens of processes.
11. **The web build bakes in some configuration.** The `/api/*` rewrite's
   destination is written into `.next/routes-manifest.json` by `next build`.
   Tested: built with `API_INTERNAL_URL=http://localhost:4000`, then started
   with `http://localhost:4999`, the rewrite still went to 4000, while
   server-side calls used 4999. Build with the right value or, better, route
   `/api/*` at the load balancer. The same applies to any `NEXT_PUBLIC_*`
   variable (none are used yet).
12. **Rolling deploys of the web app.** Each build has different JavaScript
   chunk names. A browser holding a page from the old version asks for old
   chunks; if the new pods don't have them, navigation breaks until reload.
   Serve `.next/static` from a CDN or bucket that keeps previous versions, or
   look at Next.js's `deploymentId` setting.
13. **The worker needs outbound internet.** Push goes to Google's, Apple's and
    Mozilla's push services, email to your SMTP provider, webhooks anywhere. In
    a private subnet that means a NAT gateway; consider an egress proxy for
    webhooks.
14. **Push needs HTTPS and stable keys.** Browsers allow push only on secure
    origins (and localhost). On iPhone it works from iOS 16.4, after the app
    is added to the home screen. Rotating VAPID keys silently ends every
    existing subscription.
15. **Time.** Deadlines are computed in each group's time zone, so server
    clocks must be NTP-synced; the container's own time zone doesn't matter.
16. **An ntfy server limits each sender.** By default ntfy takes 60 posts at
    once from one sender, then one every 5 seconds, and answers the rest with
    429. Measured against ntfy 2.38: 70 posts in a burst gave 60 accepted and
    10 refused with `Retry-After: 5`. All of Rhythm's reminders come from its
    worker, so a 9:00 rush on a shared server gets refused, and each refused
    reminder spends its 5 retries in about 5 minutes. Exempt the worker's
    address on the ntfy server (`visitor-request-limit-exempt-hosts`; tested:
    100 posts in a burst, all accepted), and watch
    `notification_deliveries_total{channel="ntfy",result="failed"}`. On
    ntfy.sh's free tier there's also a cap of 250 messages a day per IP.

17. **The assistant answers one question at a time.** A small model on a
    small graphics card needs seconds to tens of seconds for an answer, because
    one question is three to five calls to it (`assistant-lab` shows the time). A family won't
    notice; twenty people asking at once wait in line. Watch
    `assistant_answer_duration_seconds`. A bigger card with
    `OLLAMA_NUM_PARALLEL` and `ASSISTANT_CONCURRENCY` raised together, or
    Claude, answers more at once. The rest of Rhythm doesn't slow down: the
    assistant has a queue of its own.

## Not included, on purpose

Dockerfiles, Kubernetes or ECS definitions, Terraform, CI/CD pipelines, TLS
certificates, a CDN, backups, dashboards, alert rules and load tests. The
README suggests an order to build them in.
