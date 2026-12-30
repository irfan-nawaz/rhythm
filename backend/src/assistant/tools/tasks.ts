import { z } from 'zod';
import { addDays, carriesOver, hasDeadlineOn, isAvailableOn, scheduledBetween, todayIn, type Schedule } from '../../domain/schedule.js';
import { DateTime } from 'luxon';
import { normalizeTask, taskChanges, taskFields, type TaskChanges, type TaskFields } from '../../domain/tasks.js';
import { clip, dayWord, mentionsTime, moneyText, plain, readDay, readTime, readWeekday, scheduleWords, shortDate } from '../words.js';
import { findGroup, findMembers, loadPeople, whoIs, type Member } from './people.js';
import { change, lookUp, ToolError, type Card, type Tool, type ToolContext } from './tool.js';

// What the Tasks specialist can look up and prepare: the day, the tasks and
// their history, and adding, changing, ticking off and deleting a task.

/** Enough to answer with, without filling a small model's memory. */
const MAX_LISTED = 25;
const MAX_NOTES = 120;

interface Known extends Schedule {
  id: string;
  groupId: string;
  title: string;
  emoji: string | null;
  notes: string | null;
  notify: boolean;
  active: boolean;
  amount: number | null;
  createdAt: Date;
  groupName: string;
  groupKind: 'personal' | 'shared';
  timezone: string;
  assigneeName: string | null;
  assigneeIsMe: boolean;
  escalateName: string | null;
  currency: string;
  /** What to call it: its title, plus whose it is when there are two with the same title. */
  label: string;
}

const currencyOf = ({ db, user }: ToolContext) => db`coalesce((select currency from money_settings where user_id = ${user.id}), 'INR')`;

async function loadTasks(ctx: ToolContext): Promise<Known[]> {
  const { db, user } = ctx;
  const rows = await db<Known[]>`
    select t.id, t.group_id, t.title, t.emoji, t.notes, t.schedule_type, t.days_of_week, t.due_time, t.times_per_week,
           t.grace_minutes, t.start_date, t.interval_days, t.day_of_month, t.month_of_year, t.notify, t.active, t.amount, t.created_at,
           g.name as group_name, g.kind as group_kind, g.timezone,
           m.name as assignee_name, coalesce(m.user_id = ${user.id}, false) as assignee_is_me, e.name as escalate_name,
           ${currencyOf(ctx)} as currency
    from tasks t
    join groups g on g.id = t.group_id
    join members me on me.group_id = t.group_id and me.user_id = ${user.id}
    left join members m on m.id = t.assignee_member_id
    left join members e on e.id = t.escalate_member_id
    order by t.active desc, (g.kind = 'personal') desc, g.name, t.due_time, t.title`;
  const titles = new Map<string, number>();
  for (const t of rows) titles.set(plain(t.title), (titles.get(plain(t.title)) ?? 0) + 1);
  return rows.map((t) => ({ ...t, label: titles.get(plain(t.title))! > 1 ? `${t.title} (${whose(t)})` : t.title }));
}

const whose = (t: Pick<Known, 'assigneeName' | 'assigneeIsMe' | 'groupKind' | 'groupName'>) =>
  t.assigneeName && !t.assigneeIsMe ? t.assigneeName : t.groupKind === 'shared' && !t.assigneeIsMe ? t.groupName : 'yours';

/** One task in a line: "BP tablet: every day by 09:00, Papa, in Home". */
function line(t: Known, today: string): string {
  return [
    `${t.label}: ${scheduleWords(t, today)}`,
    t.assigneeName && !t.assigneeIsMe ? t.assigneeName : null,
    t.groupKind === 'shared' ? `in ${t.groupName}` : null,
    t.amount ? `a bill of ${moneyText(t.amount, t.currency)}` : null,
    t.escalateName ? `tells ${t.escalateName} if it's late` : null,
    !t.active ? 'paused' : !t.notify ? 'no reminder' : null,
    t.notes ? `note: ${clip(t.notes.replace(/\s+/g, ' '), MAX_NOTES)}` : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/** The task they mean, by its title. When it isn't clear, the message says what there is to choose from. */
async function findTask(ctx: ToolContext, name: string): Promise<Known> {
  const tasks = await loadTasks(ctx);
  const wanted = plain(name);
  if (!wanted) throw new ToolError('Say which task.');
  const words = wanted.split(' ');
  // "Kiddo brush teeth" is Kiddo's; "brush teeth" without a name is their own.
  const named = (t: Known) => t.assigneeName !== null && words.includes(plain(t.assigneeName));
  const own = (t: Known) => t.assigneeIsMe || (t.groupKind === 'personal' && !t.assigneeName);
  const attempts: ((t: Known) => boolean)[] = [
    (t) => plain(t.label) === wanted,
    (t) => plain(t.title) === wanted,
    (t) => plain(t.title).includes(wanted) || wanted.includes(plain(t.title)),
    (t) => words.filter((w) => w.length > 2).some((w) => plain(t.label).split(' ').some((part) => part === w || part === `${w}s` || `${part}s` === w)),
  ];
  for (const matches of attempts) {
    const found = tasks.filter(matches);
    const active = found.filter((t) => t.active);
    if (active.length === 1) return active[0]!;
    for (const prefer of [named, own]) if (active.filter(prefer).length === 1) return active.find(prefer)!;
    if (active.length === 0 && found.length === 1) return found[0]!;
    if (found.length > 1) {
      throw new ToolError(`"${name}" could be ${found.slice(0, 6).map((t) => `"${t.label}"`).join(' or ')}. Use one of these names, or ask which one they mean.`);
    }
  }
  const some = tasks.filter((t) => t.active).slice(0, 15).map((t) => t.label);
  throw new ToolError(`There is no task called "${name}". ${some.length > 0 ? `Their tasks: ${some.join(', ')}.` : 'They have no tasks yet.'}`);
}

const list = (rows: string[], more: string) =>
  rows.length > MAX_LISTED ? [...rows.slice(0, MAX_LISTED), `and ${rows.length - MAX_LISTED} more${more}`].join('\n') : rows.join('\n');

// ------------------------------------------------------------------ looking up

const lookAtDay = lookUp({
  name: 'look_at_day',
  specialist: 'tasks',
  title: 'Look at a day',
  description: "What's on someone's list on a day: what's done, late and still to do, and the weekly goals. Use it for questions about today, tomorrow or another day.",
  input: z.object({ day: z.string().describe('today, tomorrow, yesterday, friday or 2026-12-31. Leave out for today').optional() }),
  async run(ctx, { day }) {
    const date = day ? readDay(day, ctx.today) : ctx.today;
    if (!date) throw new ToolError(`"${day}" isn't a day. Give a date like ${ctx.today}, or a word like today or friday.`);
    const { items, weekly } = await ctx.tasks.today(ctx.user, date);
    const at = (iso: string) => DateTime.fromISO(iso, { zone: ctx.user.timezone }).toFormat('HH:mm');
    const [{ currency }] = await ctx.db<{ currency: string }[]>`select ${currencyOf(ctx)} as currency`;
    const past = date < ctx.today;
    const future = date > ctx.today;
    const row = (i: (typeof items)[number]) =>
      [
        i.title,
        i.dueDate === date ? `by ${i.dueTime}` : `${i.dueDate < ctx.today ? 'was ' : ''}due ${dayWord(i.dueDate, ctx.today)}`,
        i.assigneeName ? `for ${i.assigneeName}` : null,
        i.amount ? `a bill of ${moneyText(i.amount, currency)}` : null,
      ]
        .filter(Boolean)
        .join(', ');
    const done = items.filter((i) => i.status === 'done');
    const late = items.filter((i) => i.status === 'overdue');
    const open = items.filter((i) => i.status === 'pending' || i.status === 'due');
    const [name, near] = [shortDate(date, ctx.today), dayWord(date, ctx.today)];
    const parts = [`${name}${near === name ? '' : ` (${near})`}: ${items.length} tasks${future ? '' : `, ${done.length} done, ${late.length} ${past ? 'not done' : 'late'}${past ? '' : `, ${open.length} still to do`}`}.`];
    if (late.length > 0) parts.push(`${future ? "Still there if they aren't done before" : past ? 'Not done' : 'Late'}:\n${list(late.map((i) => `- ${row(i)}`), '')}`);
    if (open.length > 0) parts.push(`${future ? 'On the list' : 'Still to do'}:\n${list(open.map((i) => `- ${row(i)}`), '')}`);
    if (done.length > 0) parts.push(`Done:\n${list(done.map((i) => `- ${i.title}${i.assigneeName ? ` for ${i.assigneeName}` : ''}${i.completedAt ? `, at ${at(new Date(i.completedAt).toISOString())}` : ''}`), '')}`);
    if (weekly.length > 0) parts.push(`This week's goals:\n${weekly.map((w) => `- ${w.title}: ${w.countThisWeek} of ${w.target} done`).join('\n')}`);
    return parts.join('\n');
  },
});

const findTasks = lookUp({
  name: 'find_tasks',
  specialist: 'tasks',
  title: 'Find tasks',
  description: 'Finds tasks by words or by person, with how they repeat and who does them. Without words it lists all of them.',
  input: z.object({
    words: z.string().describe('A word from the title, like tablet').optional(),
    person: z.string().describe('Only tasks of this person').optional(),
  }),
  async run(ctx, { words, person }) {
    const all = await loadTasks(ctx);
    let found = all;
    if (person) {
      const { members } = await loadPeople(ctx);
      const who = findMembers(members, person);
      if (who.length === 0) throw new ToolError(whoIs(person, members));
      const names = new Set(who.map((m) => m.name));
      found = found.filter((t) => (who[0]!.isYou ? t.assigneeIsMe || (t.groupKind === 'personal' && !t.assigneeName) : t.assigneeName !== null && names.has(t.assigneeName)));
    }
    if (words) {
      const wanted = plain(words).split(' ').filter((w) => w.length > 1);
      found = found.filter((t) => wanted.some((w) => plain(`${t.label} ${t.groupName} ${t.assigneeName ?? ''} ${t.notes ?? ''}`).includes(w)));
    }
    if (found.length === 0) {
      const others = all.filter((t) => t.active).slice(0, 15).map((t) => t.label);
      return `No task matches. ${others.length > 0 ? `Their tasks: ${others.join(', ')}.` : 'They have no tasks yet.'}`;
    }
    return `${found.length} ${found.length === 1 ? 'task' : 'tasks'}:\n${list(found.map((t) => `- ${line(t, ctx.today)}`), '. Search for a word to narrow it down.')}`;
  },
});

const taskHistory = lookUp({
  name: 'task_history',
  specialist: 'tasks',
  title: "Look at a task's history",
  description: 'How often a task got done lately, which days were missed, and when it was last done.',
  input: z.object({
    task: z.string().describe('Its title'),
    days: z.number().int().min(1).max(365).describe('How many days back. 30 unless they said otherwise').optional(),
  }),
  async run(ctx, { task, days = 30 }) {
    const t = await findTask(ctx, task);
    const today = todayIn(t.timezone);
    const from = addDays(today, -(days - 1));
    const rows = await ctx.db<{ day: string; name: string | null }[]>`
      select c.occurrence_date as day, m.name from task_completions c left join members m on m.id = c.member_id
      where c.task_id = ${t.id} order by c.occurrence_date desc limit 400`;
    const done = new Set(rows.map((r) => r.day));
    const last = rows[0];
    const lastText = last ? `Last done ${dayWord(last.day, today)}${last.name ? ` by ${last.name}` : ''}.` : 'Never done yet.';
    const head = `${t.label}: ${scheduleWords(t, today)}. ${lastText}`;
    const createdOn = DateTime.fromJSDate(t.createdAt, { zone: t.timezone }).toISODate()!;
    const start = createdOn > from ? createdOn : from;
    if (t.scheduleType === 'weekly_quota' || t.scheduleType === 'after_done') {
      const recent = rows.filter((r) => r.day >= from);
      return `${head} Done ${recent.length} ${recent.length === 1 ? 'time' : 'times'} in the last ${days} days${recent.length > 0 ? `: ${recent.slice(0, 12).map((r) => shortDate(r.day, today)).join(', ')}` : ''}.`;
    }
    // Today doesn't count as missed: it isn't over yet.
    const due = scheduledBetween(t, start, today).filter((d) => d < today || done.has(d));
    const missed = due.filter((d) => !done.has(d));
    let streak = 0;
    for (const d of [...due].reverse()) {
      if (!done.has(d)) break;
      streak += 1;
    }
    return [
      head,
      `In the last ${days} days it was due ${due.length} ${due.length === 1 ? 'time' : 'times'}: ${due.length - missed.length} done, ${missed.length} missed.`,
      missed.length > 0 ? `Missed: ${missed.slice(-12).map((d) => shortDate(d, today)).join(', ')}${missed.length > 12 ? ' and earlier days' : ''}.` : null,
      streak > 1 ? `Done ${streak} times in a row now.` : null,
    ]
      .filter(Boolean)
      .join('\n');
  },
});

// ------------------------------------------------------------------ preparing changes

const REPEATS = ['once', 'daily', 'weekly', 'times_a_week', 'monthly', 'yearly', 'every_n_days', 'after_done'] as const;

const scheduleInput = {
  repeat: z.enum(REPEATS).describe('How it repeats. weekly means on certain weekdays; times_a_week means any days; after_done counts from the last time').optional(),
  time: z.string().describe("When it should be done by, like 21:30. Leave out if they didn't say").optional(),
  day: z.string().describe('once, monthly and yearly: the day, like tomorrow, friday, 5th or 2026-12-31').optional(),
  weekdays: z.array(z.string()).describe('weekly: the days, like mon, wed').optional(),
  number: z.number().int().min(1).max(365).describe('times_a_week: how many times. every_n_days and after_done: how many days').optional(),
};
type ScheduleInput = { repeat?: (typeof REPEATS)[number]; time?: string; day?: string; weekdays?: string[]; number?: number };

/**
 * The schedule they asked for, or the question that's left. Nothing is
 * guessed: a reminder at the wrong time is worse than one more question.
 */
function readSchedule(ctx: ToolContext, input: ScheduleInput, bill: boolean): { fields: Partial<TaskFields> } | { question: string } {
  const repeat = input.repeat ?? (input.weekdays?.length ? 'weekly' : 'once');
  const saidNoTime = ctx.said !== undefined && !mentionsTime(ctx.said);
  const dueTime = input.time && !saidNoTime ? readTime(input.time) : null;
  if (input.time && !saidNoTime && !dueTime) throw new ToolError(`"${input.time}" isn't a time. Use 24 hours, like 21:30.`);
  const day = input.day ? readDay(input.day, ctx.today) : null;
  const fields: Partial<TaskFields> = { dueTime: dueTime ?? '09:00' };

  switch (repeat) {
    case 'once': {
      if (!input.day && !dueTime) return { question: 'When should it be done? A day and a time are enough.' };
      if (input.day && !day) throw new ToolError(`"${input.day}" isn't a day. Give a date like ${ctx.today}, or a word like tomorrow or friday.`);
      // "At 6 pm" without a day: today, or tomorrow once that has passed.
      const clock = DateTime.now().setZone(ctx.user.timezone).toFormat('HH:mm');
      fields.startDate = day ?? (dueTime! > clock ? ctx.today : addDays(ctx.today, 1));
      if (fields.startDate < ctx.today) throw new ToolError(`${shortDate(fields.startDate, ctx.today)} has passed. Ask which day they mean.`);
      fields.scheduleType = 'once';
      break;
    }
    case 'daily':
      fields.scheduleType = 'daily';
      break;
    case 'weekly': {
      const named = [...(input.weekdays ?? []), ...(input.weekdays?.length ? [] : [input.day ?? ''])];
      const days = named.flatMap((name) => (/weekday/i.test(name) ? [1, 2, 3, 4, 5] : /weekend/i.test(name) ? [6, 7] : [readWeekday(name)])).filter((d): d is number => d !== null);
      if (days.length === 0) return { question: 'On which days of the week?' };
      Object.assign(fields, { scheduleType: 'weekly', daysOfWeek: days });
      break;
    }
    case 'times_a_week':
      if (!input.number) return { question: 'How many times a week?' };
      if (input.number > 7) throw new ToolError('At most 7 times a week. For more, make it daily.');
      // Checked on Sunday evening, as in the app; there's no time to ask for.
      return { fields: { scheduleType: 'weekly_quota', timesPerWeek: input.number, daysOfWeek: [7], dueTime: dueTime ?? '20:00' } };
    case 'monthly': {
      const ofMonth = /last/i.test(input.day ?? '') ? 31 : day ? Number(day.slice(8)) : null;
      if (!ofMonth) return { question: 'On which day of the month?' };
      Object.assign(fields, { scheduleType: 'monthly', dayOfMonth: ofMonth });
      break;
    }
    case 'yearly':
      if (!day) return { question: 'On which date?' };
      Object.assign(fields, { scheduleType: 'yearly', monthOfYear: Number(day.slice(5, 7)), dayOfMonth: Number(day.slice(8)) });
      break;
    case 'every_n_days':
    case 'after_done':
      if (!input.number) return { question: 'How many days apart?' };
      if (repeat === 'every_n_days' && input.number === 1) fields.scheduleType = 'daily';
      else Object.assign(fields, { scheduleType: repeat, intervalDays: input.number, startDate: day ?? ctx.today });
      break;
  }
  if (!dueTime && !bill) return { question: 'What time should it be done by?' };
  return { fields };
}

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Whose task it is, for a card: "Papa, in Home", "Anyone in Home" or "You". */
function whoText(member: Member | null, group: { name: string; kind: string }): string {
  if (group.kind === 'personal') return 'You';
  if (!member) return `Anyone in ${group.name}`;
  return `${member.isYou ? 'You' : member.name}, in ${group.name}`;
}

const newTask = change<z.ZodObject, { groupId: string; fields: TaskFields }>({
  name: 'new_task',
  specialist: 'tasks',
  title: 'Prepare a new task',
  description: 'Prepares a new task, chore, reminder or bill. Pass on only what they said; anything missing is asked for.',
  input: z.object({
    title: z.string().min(1).max(100).describe('What to do, short, like Water the plants'),
    ...scheduleInput,
    person: z.string().describe("Who does it, if it isn't themself").optional(),
    group: z.string().describe('The family group, if they named one').optional(),
    tell: z.string().describe("Who to tell when it isn't done, if they asked for that").optional(),
    amount: z.number().positive().max(10_000_000).describe('Only for a bill: how much').optional(),
    emoji: z.string().max(8).describe('One emoji that fits').optional(),
  }),
  async prepare(ctx, raw) {
    const input = raw as { title: string; person?: string; group?: string; tell?: string; amount?: number; emoji?: string } & ScheduleInput;
    const { groups, members } = await loadPeople(ctx);

    // Who: a name decides the group too, unless they named one.
    let group = input.group ? findGroup(groups, input.group) : null;
    let member: Member | null = null;
    if (input.person) {
      const found = findMembers(members, input.person);
      if (found.length === 0) return { question: whoIs(input.person, members) };
      member = found.find((m) => m.groupId === group?.id) ?? (found[0]!.isYou && !group ? null : (found.find((m) => m.groupKind === 'shared') ?? found[0]!));
      if (member) group = groups.find((g) => g.id === member!.groupId)!;
    }
    group ??= groups.find((g) => g.kind === 'personal') ?? groups[0]!;
    const teller = input.tell ? findMembers(members, input.tell).find((m) => m.groupId === group.id) : null;
    if (input.tell && !teller) throw new ToolError(`"${input.tell}" isn't in ${group.name}, so Rhythm can't tell them.`);
    if (teller && !teller.hasAccount) throw new ToolError(`${teller.name} has no account of their own, so Rhythm can't notify them. Prepare it without "tell", and say so.`);

    const schedule = readSchedule(ctx, input, input.amount !== undefined);
    if ('question' in schedule) return schedule;
    const fields = normalizeTask(
      taskFields.parse({
        ...schedule.fields,
        title: cap(input.title.trim()),
        // Only a real emoji: small models sometimes write its name.
        emoji: input.emoji && /\p{Extended_Pictographic}/u.test(input.emoji) ? input.emoji : null,
        assigneeMemberId: member?.id ?? null,
        escalateMemberId: teller?.id ?? null,
        amount: input.amount ?? null,
        ...(input.amount ? { graceMinutes: 0 } : {}),
      }),
      todayIn(group.timezone),
    );

    const [{ currency }] = await ctx.db<{ currency: string }[]>`select ${currencyOf(ctx)} as currency`;
    const twin = (await loadTasks(ctx)).find((t) => t.active && t.groupId === group.id && plain(t.title) === plain(fields.title));
    const card: Card = {
      title: input.amount ? 'New bill' : 'New task',
      lines: [
        { label: 'What', value: [fields.emoji, fields.title].filter(Boolean).join(' ') },
        { label: 'When', value: cap(scheduleWords(fields, ctx.today)) },
        { label: 'Who', value: whoText(member, group) },
        ...(input.amount ? [{ label: 'Amount', value: moneyText(input.amount, currency) }] : []),
        ...(teller ? [{ label: 'If late', value: `Tells ${teller.isYou ? 'you' : teller.name}` }] : []),
      ],
      ...(twin && { note: `${group.kind === 'personal' ? 'You' : group.name} already ${group.kind === 'personal' ? 'have' : 'has'} a task with this name: ${scheduleWords(twin, ctx.today)}.` }),
    };
    return { payload: { groupId: group.id, fields }, card, about: `task:${plain(fields.title)}` };
  },
  async apply(ctx, { groupId, fields }) {
    await ctx.taskActions.create(ctx.user, groupId, taskFields.parse(fields));
    return { href: '/tasks' };
  },
});

const changeTask = change<z.ZodObject, { taskId: string; changes: TaskChanges }>({
  name: 'change_task',
  specialist: 'tasks',
  title: 'Prepare a change to a task',
  description: 'Prepares a change to a task they already have: its name, time, days or person, or pausing it. Pass on only what changes.',
  input: z.object({
    task: z.string().describe('The title it has now'),
    title: z.string().min(1).max(100).describe('A new title').optional(),
    ...scheduleInput,
    person: z.string().describe('Who does it from now on').optional(),
    paused: z.boolean().describe('true to pause it, false to start it again').optional(),
    remind: z.boolean().describe('false to stop its reminders, true to start them again').optional(),
  }),
  async prepare(ctx, raw) {
    const input = raw as { task: string; title?: string; person?: string; paused?: boolean; remind?: boolean } & ScheduleInput;
    const t = await findTask(ctx, input.task);
    const changes: TaskChanges = {};
    const lines: Card['lines'] = [];

    if (input.title && plain(input.title) !== plain(t.title)) {
      changes.title = cap(input.title.trim());
      lines.push({ label: 'Name', value: changes.title, before: t.title });
    }

    const saidNoTime = ctx.said !== undefined && !mentionsTime(ctx.said);
    const time = input.time && !saidNoTime ? readTime(input.time) : null;
    if (input.time && !saidNoTime && !time) throw new ToolError(`"${input.time}" isn't a time. Use 24 hours, like 21:30.`);
    if (input.repeat || input.weekdays?.length || input.day || input.number) {
      // A new rhythm keeps the old time unless they said another.
      const type = t.scheduleType === 'weekly_quota' ? 'times_a_week' : t.scheduleType;
      const schedule = readSchedule({ ...ctx, said: undefined }, { ...input, repeat: input.repeat ?? (input.weekdays?.length ? 'weekly' : type), time: time ?? t.dueTime }, false);
      if ('question' in schedule) return schedule;
      Object.assign(changes, schedule.fields);
    } else if (time && time !== t.dueTime) {
      changes.dueTime = time;
    }
    const [row] = await ctx.db`select * from tasks where id = ${t.id}`;
    const before = taskFields.parse(row);
    const after = normalizeTask({ ...before, ...taskChanges.parse(changes) }, todayIn(t.timezone));
    const [was, willBe] = [scheduleWords(t, ctx.today), scheduleWords(after, ctx.today)];
    if (was !== willBe) lines.push({ label: 'When', value: cap(willBe), before: cap(was) });

    if (input.person) {
      const { members } = await loadPeople(ctx);
      const found = findMembers(members, input.person);
      const member = found.find((m) => m.groupId === t.groupId);
      if (found.length === 0) return { question: whoIs(input.person, members) };
      if (!member) throw new ToolError(`${found[0]!.name} isn't in ${t.groupName}, where this task is. Make a new task in a group you share instead.`);
      if (before.assigneeMemberId !== member.id) {
        changes.assigneeMemberId = member.id;
        lines.push({ label: 'Who', value: member.isYou ? 'You' : member.name, before: t.assigneeName ?? 'Anyone' });
      }
    }
    if (input.paused !== undefined && input.paused === t.active) {
      changes.active = !input.paused;
      lines.push({ label: 'Status', value: input.paused ? 'Paused' : 'On', before: input.paused ? 'On' : 'Paused' });
    }
    if (input.remind !== undefined && input.remind !== t.notify) {
      changes.notify = input.remind;
      lines.push({ label: 'Reminders', value: input.remind ? 'On' : 'Off', before: input.remind ? 'Off' : 'On' });
    }
    if (lines.length === 0) throw new ToolError(`Nothing would change: ${line(t, ctx.today)}. If they want something else, ask what.`);
    return { payload: { taskId: t.id, changes }, card: { title: `Change "${t.title}"`, lines }, about: `task:${t.id}` };
  },
  async apply(ctx, { taskId, changes }) {
    await ctx.taskActions.update(ctx.user, taskId, taskChanges.parse(changes));
    return { href: '/tasks' };
  },
});

const tickOff = change<z.ZodObject, { taskId: string; day: string }>({
  name: 'tick_off',
  specialist: 'tasks',
  title: 'Prepare to tick a task off',
  description: 'Prepares to mark a task as done, when they say they did it.',
  input: z.object({
    task: z.string().describe('Its title'),
    day: z.string().describe('The day it was done. Leave out for today').optional(),
  }),
  async prepare(ctx, raw) {
    const input = raw as { task: string; day?: string };
    const t = await findTask(ctx, input.task);
    const today = todayIn(t.timezone);
    const said = input.day ? readDay(input.day, today, 'back') : today;
    if (!said) throw new ToolError(`"${input.day}" isn't a day. Give a date like ${today}, or a word like yesterday.`);
    // A bill or a one-off counts for the day it was due, however late.
    const { items } = await ctx.tasks.today(ctx.user, said);
    const item = items.find((i) => i.id === t.id);
    const day = carriesOver(t) && t.scheduleType !== 'after_done' ? (item?.occurrenceDate ?? said) : said;
    if (item?.status === 'done') throw new ToolError(`"${t.label}" is already ticked off for ${dayWord(day, today)}.`);
    const at = DateTime.fromISO(day, { zone: t.timezone });
    if (carriesOver(t) && t.scheduleType !== 'after_done' ? !hasDeadlineOn(t, at) : !isAvailableOn(t, at)) {
      throw new ToolError(`"${t.label}" isn't on the list for ${dayWord(day, today)}. It's ${scheduleWords(t, today)}.`);
    }
    if (!carriesOver(t) && day < addDays(today, -7)) throw new ToolError('Only the last 7 days can still be ticked off.');
    if (day > today && !t.amount) throw new ToolError(`${dayWord(day, today)} hasn't happened yet.`);
    return {
      payload: { taskId: t.id, day },
      card: {
        title: 'Tick off',
        lines: [
          { label: 'What', value: [t.emoji, t.title].filter(Boolean).join(' ') },
          { label: 'For', value: cap(dayWord(day, today)) },
        ],
        ...(t.amount && { note: `This also records ${moneyText(t.amount, t.currency)} as spent.` }),
      },
      about: `tick:${t.id}:${day}`,
    };
  },
  async apply(ctx, { taskId, day }) {
    await ctx.taskActions.complete(ctx.user, taskId, day);
    return { href: '/today' };
  },
});

const deleteTask = change<z.ZodObject, { taskId: string }>({
  name: 'delete_task',
  specialist: 'tasks',
  title: 'Prepare to delete a task',
  description: 'Prepares to delete a task for good. Use it only when they ask to delete or remove it; to stop it for a while, pause it with change_task.',
  input: z.object({ task: z.string().describe('Its title') }),
  async prepare(ctx, raw) {
    const t = await findTask(ctx, (raw as { task: string }).task);
    return {
      payload: { taskId: t.id },
      card: {
        title: 'Delete task',
        lines: [
          { label: 'What', value: [t.emoji, t.label].filter(Boolean).join(' ') },
          { label: 'When', value: cap(scheduleWords(t, ctx.today)) },
          ...(t.groupKind === 'shared' ? [{ label: 'Group', value: t.groupName }] : []),
        ],
        note: `Its history goes too, and this can't be undone${t.groupKind === 'shared' ? `. Everyone in ${t.groupName} loses it` : ''}.`,
      },
      about: `task:${t.id}`,
    };
  },
  async apply(ctx, { taskId }) {
    await ctx.taskActions.remove(ctx.user, taskId);
    return { href: '/tasks' };
  },
});

export const taskTools: Tool[] = [lookAtDay, findTasks, taskHistory, newTask, changeTask, tickOff, deleteTask];
