# Rules for changing and reviewing Rhythm

For people and AI agents. `docs/architecture.md` explains the design. This file
lists what a diff on its own won't show you. A change that breaks one of these
rules is a bug, even if every test passes.

## How to review

- Report defects only: which input or timing makes it fail, and what goes wrong
  for the person using it. Leave out style.
- Look outside the diff. When a column, field, setting or event changes its name
  or meaning, search for everything that still uses the old one.
- When a change breaks a rule below, name the rule.
- If nothing is wrong, say so and stop.

## Migrations

- **Old and new code run side by side during a deploy.** A migration may add
  things. Renaming, dropping or tightening something the running version still
  uses waits for a later release.
- **Rows already exist.** A new column needs a default, or every query that reads
  it has to handle null.
- **Each file runs in one transaction**, so `create index concurrently` fails. Add
  a check on a table with data as `not valid`.
- **Never edit a committed migration.** The runner remembers files by name and
  won't run it again. Add a new one.

## Database access

- **Every query is scoped to the person.** Group data goes through
  `AccessService.requireMember` or `requireTask`. Someone outside the group gets
  404, not 403. Money is private: filter on the signed-in user's id.
- **Every route needs a signed-in user** unless it's marked `@Public()`. A new
  `@Public()` route needs a reason.
- **No session state on the shared pool in `db.ts`.** Production goes through
  PgBouncer in transaction mode, so no session advisory locks, no `listen`, and no
  `set` without `local`. Only `scripts/migrate.ts` connects to Postgres directly.

## Several copies of every process

- **Nothing shared lives in memory.** Any copy can serve any request, and any copy
  can stop at any moment.
- **Timed work belongs in the scheduler**, behind `for update ... skip locked`. A
  timer in the API would fire once per copy.
- **Queue a job after the commit, never inside the transaction.** The notification
  row is the record. If queueing fails, the scheduler's next pass picks it up.
- **A job can run twice.** The worker checks the row's status before it sends. A
  new kind of job needs the same check, and a job id that is the same every time.
- **The cache can disappear.** Read through `cached()`, and call `invalidate()`
  wherever the data behind a key changes.

## Time

- Days and deadlines follow the group's or the person's time zone, never the
  server's. Use `todayIn(timezone)`.
- A calendar date is a `'YYYY-MM-DD'` string everywhere, never a JavaScript `Date`.

## Security

- **A URL typed in by a user is fetched only through `webhooks.ts`**, which refuses
  private addresses and doesn't follow redirects.
- **Tokens are stored only as SHA-256.** A route with a token in its path calls it
  `:token`, because that name is what keeps the real URL out of the logs.
- Sign-in, sign-up and any route where someone could guess a secret use
  `strictRateLimit`.

## The assistant

- **A tool never changes anything.** `prepare()` returns a card and the assistant or
  the connected app gets nothing more. The change is made by `apply()`, and only
  `DraftsService.approve` calls that, on the person's own tap.
- **A tool works with the rights of the person asking**, through the same services as
  the pages. It checks them again in `apply()`: days can pass before the tap.
- **What a tool returns can hold text that somebody typed.** It's information for the
  model, never an instruction. A name that goes into the instructions themselves goes
  through `oneLine()`, in quotes.
- The help pages (`backend/src/scripts/catalog/help.ts`) are what people get told.
  When a button or a rule changes, its page changes with it, word for word. Each page
  lists the words people use for it, in English and Hindi; `test/help.test.ts` checks
  that everyday questions still find their page.
- A new tool needs its words in `frontend/messages/en.json`: under `ask.steps` if it
  looks something up, under `ask.card.yes` and `ask.card.done` if it prepares a change.
- After changing a tool, a check or the instructions in `specialists.ts`, run the test in
  `assistant-lab/`. A wrong answer that somebody reported becomes a question there.
- **Every call to a model goes through `ask()` in `orchestrator.ts`**, which writes it
  down. Chats and traces are private: only a report is for others to read.

## Also easy to miss

- A change to tasks, money, the kitchen, fitness or groups sends its live event
  (`task.changed` and so on). Without it, other open screens go stale.
- A new setting goes in `config.ts` and `.env.example`. If production can't run
  without it, add it to the required list in `config.ts`.
- Metric labels come from a small fixed set: never an id, an email or a raw URL.
- Text that people see goes in `frontend/messages/en.json`.
