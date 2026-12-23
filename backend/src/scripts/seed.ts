import { hash } from '@node-rs/argon2';
import { Redis } from 'ioredis';
import { DateTime } from 'luxon';
import { config } from '../config.js';
import { closeDb, sql } from '../db.js';
import { logger } from '../logger.js';
import { starterPacks } from '../domain/starter.js';
import { addDays, scheduledBetween } from '../domain/schedule.js';
import { guessAisle, itemKey, type Unit } from '../domain/kitchen.js';
import { neededForWeek, weekRange } from '../domain/kitchen-data.js';
import { createTask, normalizeTask, recomputeTaskTimes, taskFields } from '../domain/tasks.js';
import { exercises } from './catalog/exercises.js';
import { foods } from './catalog/foods.js';
import { helpPages } from './catalog/help.js';

// Loads the exercise and food catalogs, and the help pages the assistant reads.
// Safe to run on every deploy: rows are upserted by name. With --demo it also
// creates a demo account with data, and with --lab a fresh copy of that family
// for the assistant's test (assistant-lab/).

const log = logger.child({ service: 'seed' });
export const DEMO_EMAIL = 'demo@rhythm.local';
export const DEMO_PASSWORD = 'rhythm-demo';
export const PAPA_EMAIL = 'papa@rhythm.local';
const DEMO = { email: DEMO_EMAIL, papaEmail: PAPA_EMAIL, name: 'Demo' };
const LAB = { email: 'lab@rhythm.local', papaEmail: 'lab-papa@rhythm.local', name: 'Asha' };
const TZ = 'Asia/Kolkata';

async function seedCatalog(): Promise<void> {
  await sql`
    insert into exercises ${sql(exercises, 'name', 'muscleGroup', 'equipment', 'kind')}
    on conflict (lower(name)) where owner_user_id is null
    do update set muscle_group = excluded.muscle_group, equipment = excluded.equipment, kind = excluded.kind`;

  const foodRows = foods.map((food) => ({
    ...food,
    fiberG: food.fiberG ?? 0,
    servingG: food.servingG ?? 100,
    servingLabel: food.servingLabel ?? null,
  }));
  await sql`
    insert into foods ${sql(foodRows, 'name', 'kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG', 'servingG', 'servingLabel')}
    on conflict (lower(name)) where owner_user_id is null
    do update set kcal = excluded.kcal, protein_g = excluded.protein_g, carbs_g = excluded.carbs_g,
                  fat_g = excluded.fat_g, fiber_g = excluded.fiber_g, serving_g = excluded.serving_g,
                  serving_label = excluded.serving_label`;
  await sql`
    insert into help_pages ${sql(helpPages, 'slug', 'title', 'body')}
    on conflict (slug) do update set title = excluded.title, body = excluded.body`;
  // A page that's gone from the list must not be told to anyone any more.
  await sql`delete from help_pages where slug not in ${sql(helpPages.map((page) => page.slug))}`;
  log.info({ exercises: exercises.length, foods: foods.length, help: helpPages.length }, 'catalog seeded');
  await dropCatalogCache();
}

/**
 * The API keeps the catalogue in Valkey for up to an hour. After seeding a
 * fresh database the ids are new, so drop it: otherwise people pick
 * exercises that no longer exist ("Unknown exercise").
 */
async function dropCatalogCache(): Promise<void> {
  const cache = new Redis(config.CACHE_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2000 });
  try {
    await cache.connect();
    const keys = ['exercises:catalog'];
    let cursor = '0';
    do {
      const [next, found] = await cache.scan(cursor, 'MATCH', 'foods:catalog:*', 'COUNT', 200);
      keys.push(...found);
      cursor = next;
    } while (cursor !== '0');
    await cache.del(...keys);
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'cache not reachable: the catalogue cache expires on its own within the hour');
  } finally {
    cache.disconnect();
  }
}

/** A pseudo-random number from 0 to 99 that depends only on the text, so the history has believable gaps. */
function roll(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) % 100;
}

async function seedDemo(): Promise<void> {
  const [existing] = await sql`select id from users where lower(email) = ${DEMO_EMAIL}`;
  if (existing) {
    // Weight came later: add it to a demo account from before.
    const added = await seedWeight(existing.id, DateTime.now().setZone(TZ).startOf('day'));
    log.info(added ? 'demo account already exists: added its weight history' : 'demo account already exists, skipping');
    return;
  }
  await seedFamily(DEMO);
}

/** The same family again, made anew, so that every run of the test starts from the same day-by-day history. */
async function seedLab(): Promise<void> {
  if (config.isProduction) throw new Error('--lab makes an account with a password everybody knows. Not in production');
  const old = (await sql<{ id: string }[]>`select id from users where lower(email) in (${LAB.email}, ${LAB.papaEmail})`).map((u) => u.id);
  if (old.length > 0) {
    await sql`delete from groups where created_by = any(${old}::uuid[])`;
    await sql`delete from users where id = any(${old}::uuid[])`;
  }
  await seedFamily(LAB);
}

/** Demo, Papa and Kiddo, with six weeks of tasks, workouts, weight and meals, and a year of money. */
async function seedFamily({ email, papaEmail, name }: typeof DEMO): Promise<void> {
  const passwordHash = await hash(DEMO_PASSWORD);
  const today = DateTime.now().setZone(TZ).startOf('day');
  const todayIso = today.toISODate() as string;
  const ago = (days: number) => today.minus({ days }).toISODate() as string;

  // The person, plus Papa with his own account (his BP tablet tells them if it's
  // missed), and Kiddo, a managed member without one.
  const { user, papa, personal, home, me, papaMember, kid } = await sql.begin(async (tx) => {
    const account = async (email: string, name: string, targets: number[] | null) => {
      const [kcal = null, protein = null, carbs = null, fat = null] = targets ?? [];
      const [u] = await tx`
        insert into users (email, password_hash, name, timezone, kcal_target, protein_target_g, carbs_target_g, fat_target_g)
        values (${email}, ${passwordHash}, ${name}, ${TZ}, ${kcal}, ${protein}, ${carbs}, ${fat}) returning id`;
      const [g] = await tx`
        insert into groups (name, kind, timezone, created_by) values ('Personal', 'personal', ${TZ}, ${u.id}) returning id`;
      await tx`insert into members (group_id, user_id, name, role) values (${g.id}, ${u.id}, ${name}, 'owner')`;
      return { user: u, personal: g };
    };
    const demo = await account(email, name, [2000, 130, 220, 65]);
    const papa = await account(papaEmail, 'Papa', null);
    const [home] = await tx`
      insert into groups (name, kind, timezone, created_by) values ('Home', 'shared', ${TZ}, ${demo.user.id}) returning id`;
    const [me] = await tx`insert into members (group_id, user_id, name, role) values (${home.id}, ${demo.user.id}, ${name}, 'owner') returning id`;
    const [papaMember] = await tx`
      insert into members (group_id, user_id, name, role) values (${home.id}, ${papa.user.id}, 'Papa', 'member') returning id`;
    const [kid] = await tx`insert into members (group_id, name, role) values (${home.id}, 'Kiddo', 'member') returning id`;
    return { user: demo.user, papa: papa.user, personal: demo.personal, home, me, papaMember, kid };
  });

  const add = (groupId: string, fields: object) =>
    createTask(sql, groupId, TZ, user.id, normalizeTask(taskFields.parse(fields), todayIso));

  const personalTasks = [];
  for (const starter of starterPacks.personal) personalTasks.push(await add(personal.id, starter));
  const homeTasks = [];
  for (const starter of starterPacks.home) homeTasks.push(await add(home.id, starter));
  const kidBrush = await add(home.id, { title: 'Brush teeth', emoji: '🪥', scheduleType: 'daily', dueTime: '07:30', assigneeMemberId: kid.id });
  const bpTablet = await add(home.id, {
    title: 'BP tablet',
    emoji: '💊',
    scheduleType: 'daily',
    dueTime: '09:00',
    graceMinutes: 0,
    assigneeMemberId: papaMember.id,
    escalateMemberId: me.id,
    escalateAfterMinutes: 30,
  });

  // One of each of the other schedules, with dates around today.
  const birthday = today.plus({ days: 26 });
  // Bills are tasks with an amount. The car insurance falls just before
  // payday (the 1st), which the money forecast will warn about.
  const nextFirst = today.plus({ months: 1 }).startOf('month');
  const insuranceDay = DateTime.max(today.plus({ days: 2 }), nextFirst.minus({ days: 3 })).toISODate() as string;
  const rent = await add(home.id, { title: 'Pay rent', emoji: '🏠', scheduleType: 'monthly', dayOfMonth: 1, dueTime: '10:00', graceMinutes: 0, assigneeMemberId: me.id, amount: 28_000, moneyCategory: 'housing' });
  const power = await add(home.id, { title: 'Electricity bill', emoji: '💡', scheduleType: 'monthly', dayOfMonth: 10, dueTime: '18:00', graceMinutes: 0, assigneeMemberId: me.id, amount: 2_400 });
  const papasBirthday = await add(home.id, { title: "Papa's birthday", emoji: '🎂', scheduleType: 'yearly', monthOfYear: birthday.month, dayOfMonth: birthday.day, dueTime: '09:00', graceMinutes: 0 });
  const insurance = await add(personal.id, { title: 'Renew car insurance', emoji: '🚗', scheduleType: 'once', startDate: insuranceDay, dueTime: '12:00', graceMinutes: 0, amount: 18_500, moneyCategory: 'insurance' });
  const filter = await add(home.id, { title: 'Replace water filter', emoji: '🚰', scheduleType: 'every_n_days', intervalDays: 90, startDate: ago(75), dueTime: '11:00', graceMinutes: 0, amount: 1_800 });
  const broadband = await add(personal.id, { title: 'Broadband', emoji: '🛜', scheduleType: 'monthly', dayOfMonth: 15, dueTime: '20:00', graceMinutes: 0, amount: 999 });
  const sip = await add(personal.id, { title: 'SIP: Nifty 50 fund', emoji: '📈', scheduleType: 'monthly', dayOfMonth: 5, dueTime: '10:00', graceMinutes: 0, amount: 15_000, moneyCategory: 'saving' });

  // The routines are as old as their history below, so nothing before it
  // counts as missed; the bills are older, so last month's rent shows too.
  const HISTORY_DAYS = 42;
  const dated = [rent.id, power.id, papasBirthday.id, insurance.id, filter.id, broadband.id, sip.id];
  await sql`
    update tasks set created_at = case when id = any(${dated}::uuid[]) then ${today.minus({ days: 60 }).toJSDate()}::timestamptz
                                       else ${today.minus({ days: HISTORY_DAYS }).toJSDate()}::timestamptz end
    where group_id in (${personal.id}, ${home.id})`;

  const tick = async (task: { id: string; dueTime: string }, occurrence: string, doneOn: string, memberId: string, by: string) => {
    const [hour, minute] = task.dueTime.split(':').map(Number);
    const at = DateTime.fromISO(doneOn, { zone: TZ }).set({ hour, minute }).plus({ minutes: roll(task.id + doneOn) % 40 });
    const completedAt = new Date(Math.min(at.toMillis(), Date.now()));
    await sql`
      insert into task_completions (task_id, member_id, completed_by, occurrence_date, completed_at)
      values (${task.id}, ${memberId}, ${by}, ${occurrence}, ${completedAt})
      on conflict do nothing`;
  };
  const [myPersonal] = await sql`select id from members where group_id = ${personal.id} and user_id = ${user.id}`;

  // Six weeks of daily and weekly routines, with misses: a few more at weekends.
  // Meals and the gym follow the food log and workouts below, as log-once would.
  const routine = [
    ...personalTasks.map((t) => ({ t, member: myPersonal.id, by: user.id, missRate: 10 })),
    ...homeTasks.map((t) => ({ t, member: me.id, by: user.id, missRate: 14 })),
    { t: kidBrush, member: kid.id, by: user.id, missRate: 20 },
    { t: bpTablet, member: papaMember.id, by: papa.id, missRate: 8 },
  ];
  const mealDays = new Map<string, Set<string>>(); // meal -> dates with a food entry, from the menu below
  for (let back = HISTORY_DAYS; back >= 1; back -= 1) {
    const day = today.minus({ days: back });
    const date = day.toISODate() as string;
    for (const { t, member, by, missRate } of routine) {
      if (t.scheduleType !== 'daily' && t.scheduleType !== 'weekly') continue;
      if (t.scheduleType === 'weekly' && !t.daysOfWeek?.includes(day.weekday)) continue;
      if (t.autoComplete) continue;
      if (roll(`${t.title}:${date}`) < (day.weekday >= 6 ? missRate * 2 : missRate)) continue;
      await tick(t, date, date, member, by);
    }
  }

  // Weekly quotas: the bathroom twice most weeks, vacuuming on Sundays.
  for (let weeksAgo = 6; weeksAgo >= 0; weeksAgo -= 1) {
    const monday = today.minus({ weeks: weeksAgo }).startOf('week');
    const days: [title: string, weekday: number][] = [['Clean bathroom', 3], ['Clean bathroom', 6], ['Vacuum and mop', 7]];
    for (const [title, weekday] of days) {
      const day = monday.plus({ days: weekday - 1 });
      if (day >= today || roll(`${title}:${weeksAgo}:${weekday}`) < 15) continue;
      const t = homeTasks.find((h) => h.title === title)!;
      await tick(t, day.toISODate() as string, day.toISODate() as string, me.id, user.id);
    }
  }

  // Bills: rent paid on the day (the oldest one two days late); this month's
  // electricity is still to pay, so it waits on Today.
  const rentDates = scheduledBetween(rent, ago(60), todayIso);
  for (const [i, date] of rentDates.entries()) {
    await tick(rent, date, i === 0 && rentDates.length > 1 ? addDays(date, 2) : date, me.id, user.id);
  }
  for (const date of scheduledBetween(power, ago(60), todayIso).slice(0, -1)) await tick(power, date, date, me.id, user.id);
  for (const date of scheduledBetween(broadband, ago(60), todayIso)) await tick(broadband, date, date, myPersonal.id, user.id);
  for (const date of scheduledBetween(sip, ago(60), todayIso)) await tick(sip, date, date, myPersonal.id, user.id);
  await tick(filter, ago(75), ago(75), me.id, user.id);
  // Bedsheets: changed every week or so; next due in two days.
  const sheets = homeTasks.find((h) => h.title === 'Change bedsheets')!;
  for (const back of [20, 12, 5]) await tick(sheets, ago(back), ago(back), me.id, user.id);
  await recomputeTaskTimes(sql, sheets.id);

  // Six weeks of push, legs and pull on Monday, Wednesday and Friday, a little
  // heavier each week, so the progress charts have a story to show.
  const exerciseIds = new Map<string, string>();
  const exerciseId = async (name: string) => {
    if (!exerciseIds.has(name)) exerciseIds.set(name, (await sql`select id from exercises where name = ${name}`)[0].id);
    return exerciseIds.get(name)!;
  };
  type Lift = [name: string, sets: number, reps: number, startKg: number, stepKg: number];
  const plan: [title: string, weekday: number, lifts: Lift[]][] = [
    ['Push day', 1, [['Barbell bench press', 3, 8, 50, 2.5], ['Overhead press', 3, 8, 30, 1.25], ['Triceps pushdown', 2, 12, 20, 1.25]]],
    ['Leg day', 3, [['Barbell back squat', 3, 6, 70, 2.5], ['Romanian deadlift', 2, 10, 50, 2.5], ['Lying leg curl', 2, 12, 30, 1.25]]],
    ['Pull day', 5, [['Deadlift', 2, 5, 90, 5], ['Lat pulldown', 3, 10, 40, 2.5], ['Barbell row', 3, 8, 40, 2.5], ['Dumbbell curl', 2, 12, 10, 0.5]]],
  ];
  // The three days are routines too, so the Fitness page can start them in
  // a tap and say which is up next.
  const routineIds = new Map<string, string>();
  const plans = new Map<string, { exerciseId: string; sets: number; reps: number }[]>();
  const routineEmoji: Record<string, string> = { 'Push day': '🏋️', 'Leg day': '🦵', 'Pull day': '💪' };
  for (const [title, , lifts] of plan) {
    const [routine] = await sql`insert into routines (user_id, name, emoji) values (${user.id}, ${title}, ${routineEmoji[title] ?? null}) returning id`;
    routineIds.set(title, routine.id);
    const items = [];
    for (const [name, sets, reps] of lifts) items.push({ exerciseId: await exerciseId(name), sets, reps });
    plans.set(title, items);
    await sql`insert into routine_exercises ${sql(items.map((i, position) => ({ routine_id: routine.id, position, exercise_id: i.exerciseId, sets: i.sets, reps: i.reps })))}`;
  }
  const WEEKS = 6;
  for (let weeksAgo = WEEKS - 1; weeksAgo >= 0; weeksAgo -= 1) {
    for (const [title, weekday, lifts] of plan) {
      const day = today.minus({ weeks: weeksAgo }).set({ weekday: weekday as 1 | 3 | 5 });
      if (day >= today) continue;
      const startedAt = day.set({ hour: 18, minute: 10 });
      const [workout] = await sql`
        insert into workouts (user_id, title, started_at, ended_at, routine_id, plan)
        values (${user.id}, ${title}, ${startedAt.toJSDate()}, ${startedAt.plus({ minutes: 55 }).toJSDate()},
                ${routineIds.get(title)!}, ${sql.json(plans.get(title)!)}) returning id`;
      let position = 0;
      for (const [name, sets, reps, startKg, stepKg] of lifts) {
        const weightKg = startKg + stepKg * (WEEKS - 1 - weeksAgo);
        for (let set = 0; set < sets; set += 1) {
          position += 1;
          await sql`
            insert into workout_sets (workout_id, exercise_id, position, reps, weight_kg)
            values (${workout.id}, ${await exerciseId(name)}, ${position}, ${reps}, ${weightKg})`;
        }
      }
      const gym = personalTasks.find((t) => t.autoComplete === 'workout')!;
      await tick(gym, day.toISODate() as string, day.toISODate() as string, myPersonal.id, user.id);
    }
  }

  // A week of meals; today has breakfast and lunch so far.
  const menu: [meal: string, food: string, grams: number][][] = [
    [['breakfast', 'Oats, dry', 60], ['breakfast', 'Milk, toned', 250], ['breakfast', 'Banana', 118], ['lunch', 'Roti / chapati', 120], ['lunch', 'Dal (lentils), cooked', 150], ['lunch', 'Chicken curry, home-style', 200]],
    [['breakfast', 'Egg, whole', 150], ['breakfast', 'Whole wheat bread', 60], ['lunch', 'White rice, cooked', 200], ['lunch', 'Rajma (kidney beans), cooked', 180], ['snack', 'Whey protein', 30], ['dinner', 'Paneer', 100], ['dinner', 'Roti / chapati', 80]],
    [['breakfast', 'Poha, cooked', 200], ['breakfast', 'Chai (milk and sugar)', 150], ['lunch', 'Chicken biryani', 300], ['snack', 'Almonds', 25], ['dinner', 'Khichdi', 300], ['dinner', 'Curd (dahi)', 150]],
    [['breakfast', 'Idli', 160], ['breakfast', 'Sambar', 200], ['lunch', 'Roti / chapati', 120], ['lunch', 'Chana (chickpeas), cooked', 180], ['snack', 'Greek yogurt, plain, non-fat', 170], ['dinner', 'Fish, grilled (white fish)', 180], ['dinner', 'Brown rice, cooked', 150]],
    [['breakfast', 'Oats, dry', 60], ['breakfast', 'Milk, toned', 250], ['lunch', 'Dosa, plain', 180], ['lunch', 'Sambar', 200], ['snack', 'Protein bar', 60], ['dinner', 'Chicken breast, cooked', 150], ['dinner', 'Mixed vegetable sabzi', 200], ['dinner', 'Roti / chapati', 80]],
    [['breakfast', 'Paratha, plain', 160], ['breakfast', 'Curd (dahi)', 100], ['lunch', 'White rice, cooked', 250], ['lunch', 'Dal (lentils), cooked', 200], ['snack', 'Banana', 118], ['dinner', 'Paneer', 120], ['dinner', 'Roti / chapati', 120]],
    [['breakfast', 'Egg, whole', 100], ['breakfast', 'Whole wheat bread', 60], ['lunch', 'Quinoa, cooked', 200], ['lunch', 'Chicken breast, cooked', 150], ['snack', 'Whey protein', 30], ['dinner', 'Mutton curry, home-style', 180], ['dinner', 'Roti / chapati', 80]],
  ];
  for (const [daysAgo, meals] of menu.entries()) {
    for (const [meal, foodName, grams] of meals) {
      const [food] = await sql`select * from foods where name = ${foodName} and owner_user_id is null`;
      const k = grams / 100;
      await sql`
        insert into food_entries (user_id, food_id, food_name, eaten_on, meal, quantity_g, kcal, protein_g, carbs_g, fat_g)
        values (${user.id}, ${food.id}, ${food.name}, ${ago(daysAgo)}, ${meal}, ${grams},
                ${food.kcal * k}, ${food.proteinG * k}, ${food.carbsG * k}, ${food.fatG * k})`;
      if (!mealDays.has(meal)) mealDays.set(meal, new Set());
      mealDays.get(meal)!.add(ago(daysAgo));
    }
  }
  // Meal tasks: ticked by the food log this week (log-once), earlier weeks by hand.
  for (const t of personalTasks.filter((p) => p.autoComplete && p.autoComplete !== 'workout')) {
    for (let back = HISTORY_DAYS; back >= 0; back -= 1) {
      const date = ago(back);
      const logged = back < menu.length ? mealDays.get(t.autoComplete as string)?.has(date) : roll(`${t.title}:${date}`) >= 12;
      if (logged) await tick(t, date, date, myPersonal.id, user.id);
    }
  }

  await seedWeight(user.id, today);
  await seedMoney(user.id, today, [personal.id, home.id]);
  await seedKitchen({ homeId: home.id, personalId: personal.id, userId: user.id, papaId: papa.id, today });
  await add(home.id, { title: 'Meal prep for the week', emoji: '🥘', scheduleType: 'weekly', daysOfWeek: [7], dueTime: '10:00', assigneeMemberId: me.id });
  log.info(`account created: sign in as ${email} (or ${papaEmail}) with password ${DEMO_PASSWORD}`);
}

/**
 * Demo's weight: ten weeks of mornings, most days, coming down slowly towards a
 * goal, and a weekly "Weigh in" task that ticks itself off. Does nothing if
 * there are weights already.
 */
async function seedWeight(userId: string, today: DateTime): Promise<boolean> {
  const [any] = await sql`select 1 from weights where user_id = ${userId} limit 1`;
  if (any) return false;
  const DAYS = 70;
  const day = (back: number) => today.minus({ days: back }).toISODate() as string;
  const weights: { userId: string; day: string; kg: number }[] = [];
  for (let back = DAYS; back >= 0; back -= 1) {
    if (back > 0 && roll(`weigh:${day(back)}`) < 35) continue;
    const trend = 78.6 - 0.35 * ((DAYS - back) / 7);
    const water = (roll(`water:${day(back)}`) - 50) / 80; // up to 0.6 kg either way
    weights.push({ userId, day: day(back), kg: Math.round((trend + water) * 10) / 10 });
  }
  await sql`insert into weights ${sql(weights, 'userId', 'day', 'kg')}`;
  await sql`
    insert into weight_goals (user_id, target_kg, start_kg, start_day)
    values (${userId}, 73, ${weights[0]!.kg}, ${weights[0]!.day})`;
  await sql`update users set height_cm = 172 where id = ${userId}`;

  const [me] = await sql<{ id: string; groupId: string }[]>`
    select m.id, m.group_id from members m join groups g on g.id = m.group_id and g.kind = 'personal' where m.user_id = ${userId}`;
  const task = await createTask(
    sql,
    me!.groupId,
    TZ,
    userId,
    normalizeTask(taskFields.parse({ title: 'Weigh in', emoji: '⚖️', scheduleType: 'weekly', daysOfWeek: [1], dueTime: '07:30', graceMinutes: 60, autoComplete: 'weight' })),
  );
  await sql`update tasks set created_at = ${today.minus({ days: DAYS }).toJSDate()} where id = ${task.id}`;
  for (const w of weights) {
    if (DateTime.fromISO(w.day).weekday !== 1) continue;
    const at = DateTime.fromISO(w.day, { zone: TZ }).set({ hour: 7, minute: 20 }).toJSDate();
    await sql`
      insert into task_completions (task_id, member_id, completed_by, occurrence_date, completed_at)
      values (${task.id}, ${me!.id}, ${userId}, ${w.day}, ${new Date(Math.min(at.getTime(), Date.now()))})`;
  }
  return true;
}

/**
 * Demo's money: a bank account running low before payday, cash, a deposit,
 * stocks, an index fund, PPF and gold with a year of balances; three months
 * of spending and salary; budgets, goals and a target mix. With the car
 * insurance due before the salary, the daily check warns of a shortfall.
 */
async function seedMoney(userId: string, today: DateTime, groupIds: string[]): Promise<void> {
  const ago = (days: number) => today.minus({ days }).toISODate() as string;
  const at = (date: string, hour: number) => {
    const t = DateTime.fromISO(date, { zone: TZ }).set({ hour }).toJSDate();
    return new Date(Math.min(t.getTime(), Date.now()));
  };

  const account = async (name: string, kind: string, assetClass: string, spendable: boolean) => {
    const [row] = await sql<{ id: string }[]>`
      insert into money_accounts (user_id, name, kind, asset_class, spendable, created_at)
      values (${userId}, ${name}, ${kind}, ${assetClass}, ${spendable}, ${today.minus({ months: 13 }).toJSDate()})
      returning id`;
    return row!.id;
  };
  const bank = await account('HDFC savings', 'bank', 'cash', true);
  const cash = await account('Cash', 'cash', 'cash', true);
  const deposit = await account('SBI fixed deposit', 'deposit', 'debt', false);
  const stocks = await account('Zerodha stocks', 'stocks', 'equity', false);
  const fund = await account('Nifty 50 index fund', 'funds', 'equity', false);
  const ppf = await account('PPF', 'retirement', 'debt', false);
  const gold = await account('Sovereign gold bonds', 'gold', 'gold', false);

  await sql`
    insert into money_settings (user_id, currency, cushion, emergency_months, target_cash, target_debt, target_equity,
                                target_gold, target_other, main_account_id, next_check_at)
    values (${userId}, 'INR', 5000, 6, 10, 30, 50, 10, 0, ${bank}, now())`;
  await sql`
    insert into money_income (user_id, name, amount, schedule_type, day_of_month, account_id)
    values (${userId}, 'Salary', 110000, 'monthly', 1, ${bank})`;
  await sql`
    insert into money_budgets (user_id, category, monthly_limit)
    values (${userId}, 'groceries', 14000), (${userId}, 'eating_out', 4000), (${userId}, 'transport', 6000),
           (${userId}, 'shopping', 4000), (${userId}, 'fun', 1500)`;

  // Three months of everyday spending, mostly by UPI from the bank, some in cash.
  const spending: [category: string, notes: string[], everyDays: number, min: number, max: number, cashPercent: number][] = [
    ['groceries', ['BigBasket', 'Vegetables', 'Milk and bread', 'DMart', 'Fruits'], 3, 400, 2200, 30],
    ['eating_out', ['Swiggy', 'Zomato', 'Dinner out', 'Chai and snacks'], 4, 250, 1100, 10],
    ['transport', ['Petrol', 'Uber', 'Auto'], 4, 150, 2000, 40],
    ['health', ['Pharmacy', 'Doctor visit'], 20, 400, 1500, 0],
    ['kids', ['School books', 'Dance class', 'Toys'], 12, 400, 1500, 0],
    ['shopping', ['Amazon', 'Clothes', 'Myntra'], 12, 600, 2500, 0],
    ['fun', ['Movie', 'Bowling', 'Concert tickets'], 15, 300, 900, 0],
  ];
  const entries: Record<string, unknown>[] = [];
  for (let back = 89; back >= 0; back -= 1) {
    const date = ago(back);
    for (const [category, notes, every, min, max, cashPercent] of spending) {
      if (roll(`${category}:${date}`) % every !== 0) continue;
      const amount = Math.round((min + (roll(`${category}:${date}:amount`) / 99) * (max - min)) / 10) * 10;
      entries.push({
        userId,
        kind: 'expense',
        amount,
        category,
        note: notes[roll(`${category}:${date}:note`) % notes.length],
        spentOn: date,
        accountId: roll(`${category}:${date}:cash`) < cashPercent ? cash : bank,
        createdAt: at(date, 19),
      });
    }
    if (date.endsWith('-01')) {
      entries.push({ userId, kind: 'income', amount: 110000, category: 'salary', note: 'Salary', spentOn: date, accountId: bank, createdAt: at(date, 9) });
    }
  }
  await sql`insert into money_entries ${sql(entries, 'userId', 'kind', 'amount', 'category', 'note', 'spentOn', 'accountId', 'createdAt')}`;

  // Bills ticked off above were paid from the bank, as ticking one in the app records.
  await sql`
    insert into money_entries (user_id, kind, amount, category, note, spent_on, account_id, task_id, occurrence_date, created_at)
    select ${userId}, 'expense', t.amount, coalesce(t.money_category, 'bills'), t.title,
           (c.completed_at at time zone ${TZ})::date, ${bank}, t.id, c.occurrence_date, c.completed_at
    from task_completions c join tasks t on t.id = c.task_id
    where t.amount is not null and t.group_id = any(${groupIds}::uuid[])
    on conflict do nothing`;

  // A year of month-end values, then today's (typed three days ago).
  const months = Array.from({ length: 11 }, (_, i) => today.minus({ months: 11 - i }).endOf('month').toISODate() as string);
  const growth = (from: number, to: number, i: number, wobble: number, key: string) =>
    Math.round((from + ((to - from) * i) / 11 + ((roll(key) - 50) / 50) * wobble) / 100) * 100;
  const history: [string, (i: number) => number][] = [
    [bank, (i) => 45_000 + (roll(`bank:${i}`) % 30) * 1_000],
    [cash, (i) => 2_000 + (roll(`cash:${i}`) % 4) * 500],
    [deposit, () => 200_000],
    [stocks, (i) => growth(240_000, 305_000, i, 12_000, `stocks:${i}`)],
    [fund, (i) => growth(85_000, 236_000, i, 6_000, `fund:${i}`)],
    [ppf, (i) => (i < 5 ? 390_000 : 450_000) + i * 2_500],
    [gold, (i) => growth(70_000, 89_000, i, 2_000, `gold:${i}`)],
  ];
  const balances: Record<string, unknown>[] = [];
  for (const [accountId, value] of history) {
    months.forEach((date, i) => balances.push({ accountId, recordedOn: date, balance: value(i), recordedAt: at(date, 21) }));
  }
  const latest: [string, number][] = [[deposit, 200_000], [stocks, 310_000], [fund, 245_000], [ppf, 480_000], [gold, 90_000]];
  for (const [accountId, balance] of latest) balances.push({ accountId, recordedOn: ago(3), balance, recordedAt: at(ago(3), 21) });
  await sql`insert into money_balances ${sql(balances, 'accountId', 'recordedOn', 'balance', 'recordedAt')} on conflict do nothing`;

  // The bank and cash were typed three days ago; what's been logged since
  // brings them to about 21,500 and 2,500 now: not quite enough before payday.
  for (const [accountId, now] of [[bank, 21_500], [cash, 2_500]] as const) {
    const [since] = await sql<{ net: number }[]>`
      select coalesce(sum(case when kind = 'income' then amount else -amount end), 0) as net
      from money_entries where account_id = ${accountId} and created_at > ${at(ago(3), 21)}`;
    await sql`
      insert into money_balances (account_id, recorded_on, balance, recorded_at)
      values (${accountId}, ${ago(3)}, ${now - since!.net}, ${at(ago(3), 21)})
      on conflict (account_id, recorded_on) do update set balance = excluded.balance, recorded_at = excluded.recorded_at`;
  }

  await sql`
    insert into money_goals (user_id, name, emoji, target_amount, target_date, account_id, saved_amount)
    values (${userId}, 'Goa trip', '🏖️', 60000, ${today.plus({ months: 6 }).endOf('month').toISODate()}, null, 15000),
           (${userId}, 'New laptop', '💻', 90000, ${today.plus({ months: 10 }).endOf('month').toISODate()}, null, 30000),
           (${userId}, 'Kiddo''s college', '🎓', 1500000, '2040-06-30', ${fund}, 0)`;
}

type SeedIngredient = [name: string, quantity: number | null, unit?: Unit];
type SeedRecipe = { title: string; emoji: string; servings: number; minutes: number; macros: [kcal: number, protein: number, carbs: number, fat: number]; steps?: string; ingredients: SeedIngredient[] };

const HOME_RECIPES: SeedRecipe[] = [
  { title: 'Poha', emoji: '🥣', servings: 4, minutes: 20, macros: [280, 6, 48, 8], steps: 'Rinse the poha and let it soften. Temper mustard seeds and curry leaves, fry onions and chillies, add turmeric, then the poha and peanuts. Finish with lemon and coriander.',
    ingredients: [['Poha', 300, 'g'], ['Onions', 2], ['Green chillies', 3], ['Peanuts', 50, 'g'], ['Curry leaves', 0.25, 'bunch'], ['Mustard seeds', 1, 'tsp'], ['Turmeric', 1, 'tsp'], ['Oil', 2, 'tbsp'], ['Lemon', 1], ['Coriander', 0.25, 'bunch'], ['Salt', null]] },
  { title: 'Rajma chawal', emoji: '🍛', servings: 4, minutes: 60, macros: [520, 18, 86, 11], steps: 'Soak the rajma overnight and pressure cook for 6 whistles. Cook onions, ginger garlic paste and tomatoes down with the spices, add the rajma and simmer 20 minutes. Serve with rice.',
    ingredients: [['Rajma', 250, 'g'], ['Basmati rice', 300, 'g'], ['Onions', 2], ['Tomatoes', 3], ['Ginger garlic paste', 1, 'tbsp'], ['Garam masala', 1, 'tsp'], ['Red chilli powder', 1, 'tsp'], ['Turmeric', 0.5, 'tsp'], ['Ghee', 2, 'tbsp'], ['Salt', null]] },
  { title: 'Dal tadka and jeera rice', emoji: '🍲', servings: 4, minutes: 40, macros: [450, 16, 74, 10],
    ingredients: [['Toor dal', 200, 'g'], ['Basmati rice', 300, 'g'], ['Onions', 1], ['Tomatoes', 2], ['Garlic', 6], ['Cumin seeds', 2, 'tsp'], ['Dried red chilli', 2], ['Turmeric', 0.5, 'tsp'], ['Ghee', 2, 'tbsp'], ['Salt', null]] },
  { title: 'Paneer bhurji', emoji: '🧀', servings: 2, minutes: 20, macros: [380, 22, 10, 28],
    ingredients: [['Paneer', 250, 'g'], ['Onions', 1], ['Tomatoes', 2], ['Capsicum', 1], ['Green chillies', 2], ['Butter', 1, 'tbsp'], ['Garam masala', 0.5, 'tsp'], ['Coriander', 0.25, 'bunch'], ['Salt', null]] },
  { title: 'Chicken curry', emoji: '🍗', servings: 4, minutes: 50, macros: [420, 32, 12, 26],
    ingredients: [['Chicken', 1, 'kg'], ['Onions', 3], ['Tomatoes', 3], ['Curd', 200, 'g'], ['Ginger garlic paste', 2, 'tbsp'], ['Garam masala', 2, 'tsp'], ['Red chilli powder', 2, 'tsp'], ['Coriander powder', 2, 'tsp'], ['Oil', 3, 'tbsp'], ['Coriander', 0.5, 'bunch'], ['Salt', null]] },
  { title: 'Chana salad', emoji: '🥗', servings: 2, minutes: 10, macros: [260, 12, 36, 7],
    ingredients: [['Kabuli chana', 100, 'g'], ['Cucumber', 1], ['Tomatoes', 1], ['Onions', 1], ['Lemon', 1], ['Chaat masala', 1, 'tsp'], ['Coriander', 0.25, 'bunch']] },
  { title: 'Idli sambar', emoji: '🫓', servings: 4, minutes: 30, macros: [340, 12, 62, 5],
    ingredients: [['Idli batter', 1, 'kg'], ['Toor dal', 100, 'g'], ['Drumsticks', 2], ['Tomatoes', 2], ['Onions', 1], ['Sambar powder', 2, 'tbsp'], ['Tamarind', 20, 'g'], ['Mustard seeds', 1, 'tsp'], ['Curry leaves', 0.25, 'bunch'], ['Oil', 1, 'tbsp']] },
  { title: 'Overnight oats', emoji: '🫙', servings: 2, minutes: 5, macros: [330, 14, 48, 9], steps: 'Stir everything except the banana together in two jars and leave in the fridge overnight. Slice the banana on top in the morning.',
    ingredients: [['Oats', 120, 'g'], ['Milk', 400, 'ml'], ['Curd', 100, 'g'], ['Bananas', 2], ['Honey', 2, 'tbsp'], ['Chia seeds', 2, 'tbsp']] },
  { title: 'Masala omelette', emoji: '🍳', servings: 2, minutes: 10, macros: [220, 14, 4, 16],
    ingredients: [['Eggs', 4], ['Onions', 1], ['Tomatoes', 1], ['Green chillies', 1], ['Butter', 1, 'tbsp'], ['Brown bread', 0.5, 'pack'], ['Salt', null]] },
  { title: 'Veg pulao', emoji: '🍚', servings: 4, minutes: 35, macros: [400, 9, 70, 10],
    ingredients: [['Basmati rice', 300, 'g'], ['Carrots', 2], ['French beans', 100, 'g'], ['Frozen peas', 150, 'g'], ['Onions', 1], ['Bay leaves', 2], ['Ghee', 2, 'tbsp'], ['Salt', null]] },
];

/** Home's breakfast, lunch and dinner for each weekday, Monday first; a string is a note. */
const WEEK_MENU: (string | { recipe: string; servings?: number })[][] = [
  [{ recipe: 'Poha' }, { recipe: 'Rajma chawal' }, { recipe: 'Dal tadka and jeera rice' }],
  [{ recipe: 'Overnight oats', servings: 2 }, { recipe: 'Dal tadka and jeera rice' }, { recipe: 'Paneer bhurji' }],
  [{ recipe: 'Masala omelette' }, { recipe: 'Chana salad', servings: 2 }, { recipe: 'Chicken curry' }],
  [{ recipe: 'Idli sambar' }, { recipe: 'Rajma chawal' }, 'Eating out'],
  [{ recipe: 'Poha' }, { recipe: 'Chicken curry' }, { recipe: 'Paneer bhurji' }],
  [{ recipe: 'Masala omelette' }, { recipe: 'Veg pulao' }, { recipe: 'Chicken curry' }],
  [{ recipe: 'Idli sambar' }, { recipe: 'Rajma chawal' }, 'Leftovers'],
];
const MENU_MEALS = ['breakfast', 'lunch', 'dinner'] as const;

/**
 * Home's kitchen: ten family recipes, last week and this week planned in
 * full (Rajma cooked once for three lunches is the prep list's story), the
 * first days of next week, and a shopping list half done by Papa: one item
 * came back because the plan grew after he bought it.
 */
async function seedKitchen({ homeId, personalId, userId, papaId, today }: { homeId: string; personalId: string; userId: string; papaId: string; today: DateTime }): Promise<void> {
  const ids = new Map<string, string>();
  const insertRecipe = async (groupId: string, r: SeedRecipe) => {
    const [kcal, protein, carbs, fat] = r.macros;
    const [row] = await sql`
      insert into recipes (group_id, title, emoji, servings, prep_minutes, steps, kcal, protein_g, carbs_g, fat_g, created_by)
      values (${groupId}, ${r.title}, ${r.emoji}, ${r.servings}, ${r.minutes}, ${r.steps ?? null}, ${kcal}, ${protein}, ${carbs}, ${fat}, ${userId})
      returning id`;
    const rows = r.ingredients.map(([name, quantity, unit], position) => ({ recipe_id: row.id, position, name, quantity, unit: quantity === null ? null : (unit ?? 'pcs') }));
    await sql`insert into recipe_ingredients ${sql(rows)}`;
    ids.set(r.title, row.id);
  };
  for (const r of HOME_RECIPES) await insertRecipe(homeId, r);
  await insertRecipe(personalId, { title: 'Protein smoothie', emoji: '🥤', servings: 1, minutes: 5, macros: [450, 35, 45, 14], ingredients: [['Milk', 300, 'ml'], ['Bananas', 1], ['Whey protein', 30, 'g'], ['Peanut butter', 1, 'tbsp']] });

  const monday = today.startOf('week');
  const planWeek = async (start: DateTime, days: number) => {
    for (const [i, meals] of WEEK_MENU.slice(0, days).entries()) {
      const day = start.plus({ days: i }).toISODate() as string;
      for (const [m, item] of meals.entries()) {
        const recipeId = typeof item === 'string' ? null : ids.get(item.recipe)!;
        const servings = typeof item === 'string' ? 3 : (item.servings ?? 3);
        await sql`
          insert into meal_plan (group_id, day, meal, recipe_id, servings, note, created_by)
          values (${homeId}, ${day}, ${MENU_MEALS[m]}, ${recipeId}, ${servings}, ${typeof item === 'string' ? item : null}, ${userId})`;
      }
    }
  };
  await planWeek(monday.minus({ weeks: 1 }), 7);
  await planWeek(monday, 7);
  await planWeek(monday.plus({ weeks: 1 }), 3);

  // Usually at home: kept off the list.
  const staples = ['Salt', 'Turmeric', 'Oil', 'Ghee', 'Mustard seeds', 'Cumin seeds', 'Garam masala', 'Red chilli powder', 'Coriander powder'];
  await sql`insert into pantry_staples ${sql(staples.map((name) => ({ group_id: homeId, item_key: itemKey(name), name, created_by: userId })))}`;

  // This week's shop, started: the list asks for what's planned from today.
  const week = weekRange(monday.toISODate() as string, today.toISODate() as string);
  const needed = new Map((await neededForWeek(sql, homeId, week)).map((i) => [i.key, i.needed]));
  const tick = async (name: string, status: 'bought' | 'have', by: string, covered?: Record<string, number>) => {
    const key = itemKey(name);
    if (!needed.has(key)) return;
    await sql`
      insert into grocery_checks (group_id, week_start, item_key, status, covered, checked_by)
      values (${homeId}, ${week.start}, ${key}, ${status}, ${sql.json(covered ?? (needed.get(key) as Record<string, number>))}, ${by})`;
  };
  await tick('Onions', 'bought', papaId);
  await tick('Tomatoes', 'bought', papaId);
  await tick('Chicken', 'bought', papaId);
  await tick('Basmati rice', 'have', userId);
  // Papa bought one pack before Friday's bhurji was planned, so it comes back with the difference.
  await tick('Paneer', 'bought', papaId, { g: 250 });
  await sql`
    insert into grocery_extras (group_id, week_start, name, note, aisle, created_by)
    values (${homeId}, ${week.start}, 'Atta', '5 kg bag', ${guessAisle('Atta')}, ${userId}),
           (${homeId}, ${week.start}, 'Dish soap', null, ${guessAisle('Dish soap')}, ${userId}),
           (${homeId}, ${week.start}, 'Tea', 'Papa''s usual', ${guessAisle('Tea')}, ${papaId})`;
}

try {
  await seedCatalog();
  if (process.argv.includes('--demo')) await seedDemo();
  if (process.argv.includes('--lab')) await seedLab();
} catch (err) {
  log.error({ err }, 'seed failed');
  process.exitCode = 1;
} finally {
  await closeDb();
}
