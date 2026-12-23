import { DateTime } from 'luxon';
import { z } from 'zod';
import type { ProfileChanges } from '../../api/me/profile.service.js';
import { config } from '../../config.js';
import { dueAt, hasDeadlineOn, isValidTimezone, type Schedule } from '../../domain/schedule.js';
import { helpPages } from '../../scripts/catalog/help.js';
import { searchHelp as findPages } from '../help.js';
import { dayWord, plain, scheduleWords } from '../words.js';
import { change, lookUp, ToolError, type Card, type Tool, type ToolContext } from './tool.js';

// What the Support specialist can look up and prepare: Rhythm's help, why a
// reminder did or didn't arrive, a test notification, and the settings.

const searchHelp = lookUp({
  name: 'search_help',
  specialist: 'support',
  title: 'Search the help',
  description: "Searches Rhythm's help pages. Use it for every question about how something works or where to find it.",
  input: z.object({ words: z.string().describe('The words that matter, like invite family or dark theme') }),
  async run(_, { words }) {
    if (!words.trim()) throw new ToolError('Give a few words to search for.');
    const pages = findPages(words);
    // The search goes by words. Whoever reads this knows what they mean, so with
    // the other titles in sight a miss is put right with one more search.
    const others = helpPages.filter((p) => !pages.includes(p)).map((p) => `- ${p.title}`).join('\n');
    if (pages.length === 0) throw new ToolError(`No page has these words. Search again with the title of the page that fits:\n${others}\nIf none of them fits, say that the help has nothing about it.`);
    return { text: pages.map((p) => `# ${p.title}\n${p.body}`).join('\n\n'), hint: `If that doesn't answer it, search with the title of another page:\n${others}` };
  },
});

interface Checked extends Schedule {
  id: string;
  title: string;
  notify: boolean;
  remindAtDue: boolean;
  active: boolean;
  timezone: string;
  createdAt: Date;
  assigneeName: string | null;
  assigneeUserId: string | null;
  assigneeMemberId: string | null;
  escalateUserId: string | null;
  escalateAfterMinutes: number;
  myRole: string;
}

interface Sent {
  title: string;
  kind: string;
  status: 'queued' | 'sent' | 'skipped' | 'failed' | 'cancelled';
  channels: string[];
  error: string | null;
  createdAt: Date;
}

const WHAT_HAPPENED: Record<Sent['status'], (n: Sent) => string> = {
  sent: (n) => `sent by ${n.channels.join(' and ') || 'Rhythm'}${n.error ? `, but failed elsewhere (${n.error.slice(0, 120)})` : ''}`,
  queued: () => 'still waiting to be sent',
  skipped: () => 'not sent: there was nowhere to send it',
  failed: (n) => `failed (${(n.error ?? 'no reason given').slice(0, 160)})`,
  cancelled: () => 'not needed: it was done before the reminder went out',
};

/** The ways a reminder can reach this person right now, and what's missing. */
async function reach({ db, user }: ToolContext) {
  const [me] = await db<{ notifyPush: boolean; notifyEmail: boolean; ntfyTopic: string | null; devices: number; webhooks: number }[]>`
    select notify_push, notify_email, ntfy_topic,
           (select count(*)::int from push_subscriptions where user_id = users.id) as devices,
           (select count(*)::int from webhooks where user_id = users.id) as webhooks
    from users where id = ${user.id}`;
  const push = !config.pushEnabled
    ? 'Push: not set up on this Rhythm server.'
    : !me!.notifyPush
      ? 'Push: switched off in Settings.'
      : me!.devices === 0
        ? 'Push: on, but no phone or computer is signed up for it.'
        : `Push: on, for ${me!.devices} ${me!.devices === 1 ? 'device' : 'devices'}.`;
  const email = !config.SMTP_URL ? 'Email: not set up on this Rhythm server.' : me!.notifyEmail ? `Email: on, to ${user.email}.` : 'Email: switched off in Settings.';
  const ntfy = !config.ntfyEnabled ? 'ntfy: not set up on this Rhythm server.' : me!.ntfyTopic ? 'ntfy: on.' : 'ntfy: off.';
  const works = (config.pushEnabled && me!.notifyPush && me!.devices > 0) || (Boolean(config.SMTP_URL) && me!.notifyEmail) || (config.ntfyEnabled && Boolean(me!.ntfyTopic)) || me!.webhooks > 0;
  return { works, noDevice: config.pushEnabled && me!.devices === 0, lines: [push, email, ntfy, ...(me!.webhooks > 0 ? [`Webhooks: ${me!.webhooks}.`] : [])] };
}

/**
 * Works out why a reminder did or didn't come, from the task, what was sent and
 * how the person can be reached. The reasoning is here rather than in the
 * prompt: these are Rhythm's own rules, and a small model would get them wrong.
 */
const checkReminders = lookUp({
  name: 'check_reminders',
  specialist: 'support',
  title: 'Check why a reminder did or didn’t come',
  description: "Finds out why a reminder or notification did or didn't arrive: how they can be reached, what was sent lately, and the most likely reason. Use it whenever notifications are the problem.",
  input: z.object({ task: z.string().describe('The task it was about, if they named one').optional() }),
  async run(ctx, { task }) {
    const { db, user } = ctx;
    const { works, noDevice, lines } = await reach(ctx);
    const time = (at: Date) => DateTime.fromJSDate(at, { zone: user.timezone });
    const when = (at: Date) => `${dayWord(time(at).toISODate()!, ctx.today)} at ${time(at).toFormat('HH:mm')}`;
    const parts = [`How reminders reach them now:\n${lines.map((l) => `- ${l}`).join('\n')}`];
    let reason: string | null = null;

    if (task) {
      const all = await db<Checked[]>`
        select t.id, t.title, t.schedule_type, t.days_of_week, t.due_time, t.times_per_week, t.grace_minutes, t.start_date, t.interval_days,
               t.day_of_month, t.month_of_year, t.notify, t.remind_at_due, t.active, g.timezone,
               a.name as assignee_name, a.user_id as assignee_user_id, t.assignee_member_id, e.user_id as escalate_user_id, t.escalate_after_minutes,
               t.created_at, me.role as my_role
        from tasks t
        join groups g on g.id = t.group_id
        join members me on me.group_id = t.group_id and me.user_id = ${user.id}
        left join members a on a.id = t.assignee_member_id
        left join members e on e.id = t.escalate_member_id`;
      const wanted = plain(task);
      const found = all.filter((t) => plain(t.title) === wanted);
      const near = found.length > 0 ? found : all.filter((t) => plain(t.title).includes(wanted) || wanted.includes(plain(t.title)));
      if (near.length === 0) throw new ToolError(`There is no task called "${task}". Their tasks: ${all.filter((t) => t.active).slice(0, 15).map((t) => t.title).join(', ')}.`);
      // Two with the same name (theirs and a child's): the one that reminds them.
      const t = near.find((x) => x.assigneeUserId === user.id || !x.assigneeMemberId) ?? near[0]!;
      const sent = await db<Sent[]>`
        select title, kind, status, channels, error, created_at from notifications
        where user_id = ${user.id} and task_id = ${t.id} order by created_at desc limit 5`;
      const done = await db<{ day: string; completedAt: Date }[]>`
        select occurrence_date as day, completed_at from task_completions where task_id = ${t.id} order by occurrence_date desc limit 10`;
      const last = done[0];

      // When this person hears about it: with everyone who does it, or later, as the one to tell.
      const others = t.assigneeUserId !== null && t.assigneeUserId !== user.id;
      const child = t.assigneeMemberId !== null && t.assigneeUserId === null;
      const told = t.escalateUserId === user.id;
      const theirs = !others && !(child && t.myRole === 'member');
      const wait = t.graceMinutes + (theirs ? 0 : t.escalateAfterMinutes);
      const day = DateTime.fromISO(ctx.today, { zone: t.timezone });
      const remindAt = t.scheduleType === 'weekly_quota' ? null : dueAt(t, day).plus({ minutes: wait });
      const at = remindAt?.setZone(user.timezone).toFormat('HH:mm');

      parts.push(
        [
          `"${t.title}": ${scheduleWords(t, ctx.today)}${t.assigneeName && t.assigneeUserId !== user.id ? `, for ${t.assigneeName}` : ''}.`,
          !t.notify
            ? 'Reminder: off.'
            : `Reminder: on${at ? `, ${theirs ? 'sent' : told ? 'and they are told' : 'sent'} at ${at} if it isn't done by then` : ', sent at the end of the week if it falls short'}${t.remindAtDue && theirs ? `, with a heads-up at ${t.dueTime}` : ''}.`,
          last ? `Last ticked off for ${dayWord(last.day, ctx.today)}, ${when(last.completedAt)}.` : 'Never ticked off yet.',
          sent.length > 0 ? `Sent to them about it:\n${sent.map((n) => `- ${when(n.createdAt)}: ${WHAT_HAPPENED[n.status](n)}`).join('\n')}` : 'Nothing was sent to them about it lately.',
        ].join('\n'),
      );

      const now = DateTime.now();
      const doneToday = done.find((d) => d.day === ctx.today);
      const dueToday = remindAt !== null && hasDeadlineOn(t, day, last?.day ?? null);
      const sentToday = sent.some((n) => time(n.createdAt).toISODate() === ctx.today);
      if (!t.active) reason = 'The task is paused, and a paused task sends nothing.';
      else if (!t.notify) reason = 'The reminder of this task is off. It can be switched on again.';
      else if (!theirs && !told) {
        reason = child
          ? `It's ${t.assigneeName}'s task. Only the group's owner and admins are reminded about someone without an account.`
          : `It's ${t.assigneeName}'s task, so ${t.assigneeName} gets the reminder, not them. "If it's still not done, also tell" on the task can add them.`;
      } else if (dueToday && doneToday && doneToday.completedAt < remindAt.toJSDate()) reason = `It was ticked off today at ${time(doneToday.completedAt).toFormat('HH:mm')}, before the reminder at ${at}.`;
      else if (dueToday && !doneToday && now < remindAt) reason = `It isn't time yet. Today's reminder goes out at ${at}, if it isn't done by then.`;
      else if (dueToday && !doneToday && !sentToday) {
        reason =
          DateTime.fromJSDate(t.createdAt) > remindAt
            ? `The task was only added today, after ${at}. The next one should come.`
            : `It should have come today at ${at}, but Rhythm made no reminder. Its scheduler may not have been running then. The person who runs the server should look at that.`;
      } else reason = reasonFrom(sent[0], when, works, noDevice) ?? (dueToday ? null : "It isn't due today, so nothing went out.");
    } else {
      const sent = await db<Sent[]>`
        select title, kind, status, channels, error, created_at from notifications where user_id = ${user.id} order by created_at desc limit 6`;
      parts.push(sent.length > 0 ? `Last notifications:\n${sent.map((n) => `- ${n.title}, ${when(n.createdAt)}: ${WHAT_HAPPENED[n.status](n)}`).join('\n')}` : 'No notification was ever made for them. Reminders only go out for tasks that are late.');
      reason = reasonFrom(sent[0], when, works, noDevice);
    }
    if (!works) reason = `${noDevice ? 'No phone or computer is signed up. On that device, open Settings and tap "Turn on for this device"' : 'There is no working way to reach them. Turn one on in Settings, under Notifications'}. ${reason ?? ''}`.trim();
    parts.push(`Most likely reason: ${reason ?? 'none found. Suggest a test notification.'}`);
    return parts.join('\n\n');
  },
});

function reasonFrom(last: Sent | undefined, when: (at: Date) => string, works: boolean, noDevice: boolean): string | null {
  if (!last) return null;
  if (last.status === 'sent' && last.channels.includes('push')) return `Rhythm sent it by push, ${when(last.createdAt)}. If it didn't show, the phone is holding it back: allow notifications for Rhythm in the phone's settings, and check Do Not Disturb.`;
  if (last.status === 'sent') return `It went out by ${last.channels.join(' and ')}, ${when(last.createdAt)}, not as a notification on the phone${noDevice ? ', because no phone is signed up for push' : ''}.`;
  if (last.status === 'failed') return `Sending failed: ${(last.error ?? 'no reason given').slice(0, 160)}. The person who runs the server may need to look at it.`;
  if (last.status === 'cancelled') return 'It was done before the reminder went out, so it was cancelled.';
  if (last.status === 'skipped' && works) return 'At the time there was nowhere to send it. That works now, so the next one should arrive.';
  if (last.status === 'queued') return 'It is still waiting to be sent. If that lasts more than a few minutes, the person who runs the server should look at the worker.';
  return null;
}

// ------------------------------------------------------------------ preparing changes

const THEMES = { system: 'Match device', light: 'Light', dark: 'Dark', kids: 'Kids', large: 'Large text' } as const;
const LANGUAGES = { en: 'English', hi: 'Hindi' } as const;
const LOCALES = { english: 'en', hindi: 'hi' } as const;
const onOff = (on: boolean) => (on ? 'On' : 'Off');

const changeSettings = change<z.ZodObject, ProfileChanges>({
  name: 'change_settings',
  specialist: 'support',
  title: 'Prepare a change to settings',
  description: 'Prepares to change their settings: the look (large is bigger text), the language, their time zone, or push and email notifications.',
  input: z.object({
    theme: z.enum(['system', 'light', 'dark', 'kids', 'large']).optional(),
    language: z.enum(['english', 'hindi']).optional(),
    timezone: z.string().describe('Like Asia/Dubai').optional(),
    push: z.boolean().optional(),
    email: z.boolean().optional(),
  }),
  async prepare({ db, user }, raw) {
    const input = raw as { theme?: keyof typeof THEMES; language?: keyof typeof LOCALES; timezone?: string; push?: boolean; email?: boolean };
    const [now] = await db<{ theme: keyof typeof THEMES; locale: keyof typeof LANGUAGES; timezone: string; notifyPush: boolean; notifyEmail: boolean }[]>`
      select theme, locale, timezone, notify_push, notify_email from users where id = ${user.id}`;
    const changes: ProfileChanges = {};
    const lines: Card['lines'] = [];
    if (input.theme && input.theme !== now!.theme) {
      changes.theme = input.theme;
      lines.push({ label: 'Theme', value: THEMES[input.theme], before: THEMES[now!.theme] });
    }
    const locale = input.language && LOCALES[input.language];
    if (locale && locale !== now!.locale) {
      changes.locale = locale;
      lines.push({ label: 'Language', value: LANGUAGES[locale], before: LANGUAGES[now!.locale] });
    }
    if (input.timezone && input.timezone !== now!.timezone) {
      if (!isValidTimezone(input.timezone)) throw new ToolError(`"${input.timezone}" isn't a time zone. Use a name like Asia/Dubai or Europe/London.`);
      changes.timezone = input.timezone;
      lines.push({ label: 'Time zone', value: input.timezone.replaceAll('_', ' '), before: now!.timezone.replaceAll('_', ' ') });
    }
    if (input.push !== undefined && input.push !== now!.notifyPush) {
      changes.notifyPush = input.push;
      lines.push({ label: 'Push notifications', value: onOff(input.push), before: onOff(!input.push) });
    }
    if (input.email !== undefined && input.email !== now!.notifyEmail) {
      changes.notifyEmail = input.email;
      lines.push({ label: 'Email reminders', value: onOff(input.email), before: onOff(!input.email) });
    }
    if (lines.length === 0) throw new ToolError('Nothing would change: it is already set like that, or no setting was named.');
    const silent = (changes.notifyPush ?? now!.notifyPush) === false && (changes.notifyEmail ?? now!.notifyEmail) === false && (input.push === false || input.email === false);
    return {
      payload: changes,
      card: { title: 'Change settings', lines, ...(silent && { note: 'With push and email both off, reminders only reach you through ntfy or a webhook.' }) },
      about: `settings:${Object.keys(changes).sort().join()}`,
    };
  },
  async apply(ctx, changes) {
    await ctx.profile.update(ctx.user, changes);
    return { href: '/settings' };
  },
});

const sendTest = change<z.ZodObject, Record<string, never>>({
  name: 'send_test',
  specialist: 'support',
  title: 'Prepare a test notification',
  description: 'Prepares a test notification to all their devices and channels, to see which ones work.',
  input: z.object({}),
  async prepare(ctx) {
    const { lines } = await reach(ctx);
    return {
      payload: {},
      card: { title: 'Send a test notification', lines: lines.map((l) => ({ label: l.split(':')[0]!, value: l.slice(l.indexOf(':') + 2) })) },
      about: 'test_notification',
    };
  },
  async apply(ctx) {
    await ctx.testNotification.send(ctx.user);
    return { href: '/settings' };
  },
});

export const supportTools: Tool[] = [searchHelp, checkReminders, changeSettings, sendTest];
