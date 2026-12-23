import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimsAChange, cleanText, unsupportedNumbers } from '../src/assistant/checks.js';
import { makeRoom, ModelError, type Answer, type Ask, type Model, type Turn } from '../src/assistant/model.js';
import { answerQuestion, guessHelper, jsonSchema, tidyInput, type Question } from '../src/assistant/orchestrator.js';
import { isNo, isYes, quickReply } from '../src/assistant/quick-reply.js';
import { tools } from '../src/assistant/tools/index.js';
import { ToolError } from '../src/assistant/tools/tool.js';
import { mentionsTime, readDay, readTime, readWeekday, scheduleWords } from '../src/assistant/words.js';
import type { Schedule } from '../src/domain/schedule.js';

// A Tuesday.
const today = '2026-12-22';

describe('days people name', () => {
  const ahead: [string, string | null][] = [
    ['today', '2026-12-22'],
    ['Tomorrow', '2026-12-23'],
    ['the day after tomorrow', '2026-12-24'],
    ['tuesday', '2026-12-22'],
    ['next tuesday', '2026-12-29'],
    ['friday', '2026-12-25'],
    ['on Mon', '2026-12-28'],
    ['in 3 days', '2026-12-25'],
    ['in a week', '2026-12-29'],
    ['in 2 months', '2027-02-22'],
    ['the end of May', '2027-05-31'],
    ['end of dec', '2026-12-31'],
    ['end of february 2028', '2028-02-29'],
    ['by the end of the month', '2026-12-31'],
    ['end of next month', '2027-01-31'],
    ['end of the world', null],
    ['2027-01-15', '2027-01-15'],
    ['2026-02-31', null],
    ['31 dec', '2026-12-31'],
    ['5 January', '2027-01-05'],
    ['Jan 5', '2027-01-05'],
    ['1 march 2028', '2028-03-01'],
    ['the 5th', '2027-01-05'],
    ['25', '2026-12-25'],
    ['31st', '2026-12-31'],
    ['soon', null],
    ['', null],
  ];
  for (const [said, expected] of ahead) it(`"${said}" is ${expected}`, () => assert.equal(readDay(said, today), expected));

  it('looks back for something already done', () => {
    assert.equal(readDay('monday', today, 'back'), '2026-12-21');
    assert.equal(readDay('last tuesday', today, 'back'), '2026-12-15');
    assert.equal(readDay('20 dec', today, 'back'), '2026-12-20');
    assert.equal(readDay('28 dec', today, 'back'), '2025-12-28');
    assert.equal(readDay('2 days ago', today, 'back'), '2026-12-20');
  });

  it('knows weekdays by their short names', () => {
    assert.deepEqual(['mon', 'Tues', 'wednesday', 'thu', 'sundays', 'x', 'today'].map(readWeekday), [1, 2, 3, 4, 7, null, null]);
  });
});

describe('times people name', () => {
  it('reads the usual ways to write one', () => {
    const times = { '21:30': '21:30', '9 pm': '21:00', '9.30am': '09:30', '12 am': '00:00', '12pm': '12:00', '7': '07:00', noon: '12:00', 'at 6:05 pm': '18:05', '08:00:00': '08:00' };
    for (const [said, expected] of Object.entries(times)) assert.equal(readTime(said), expected, said);
  });
  it('refuses what is not a time', () => {
    for (const said of ['25:00', '9:75', '13 pm', 'later', '']) assert.equal(readTime(said), null, said);
  });
  it('notices whether a time was mentioned at all', () => {
    for (const said of ['every day at 9', 'tomorrow morning', 'before bed', 'सुबह ९ बजे', 'raat ko yaad dilana']) assert.equal(mentionsTime(said), true, said);
    for (const said of ['water the plants every day', 'remind me on friday']) assert.equal(mentionsTime(said), false, said);
  });
});

describe('schedules in words', () => {
  const s = (over: Partial<Schedule>): Schedule => ({ scheduleType: 'daily', daysOfWeek: null, dueTime: '09:00', timesPerWeek: null, graceMinutes: 15, ...over });
  it('reads like a person wrote it', () => {
    assert.equal(scheduleWords(s({}), today), 'every day by 09:00');
    assert.equal(scheduleWords(s({ scheduleType: 'weekly', daysOfWeek: [1, 3, 5] }), today), 'every Mon, Wed and Fri by 09:00');
    assert.equal(scheduleWords(s({ scheduleType: 'once', startDate: '2026-12-23' }), today), 'once, tomorrow by 09:00');
    assert.equal(scheduleWords(s({ scheduleType: 'monthly', dayOfMonth: 22 }), today), 'every month on the 22nd by 09:00');
    assert.equal(scheduleWords(s({ scheduleType: 'monthly', dayOfMonth: 31 }), today), 'every month on the last day by 09:00');
    assert.equal(scheduleWords(s({ scheduleType: 'after_done', intervalDays: 7 }), today), '7 days after it was last done, by 09:00');
  });
});

describe('numbers in an answer', () => {
  const sources = ['Weight now: 75.04 kg. 2.3 kg to go. Late: Brush teeth, by 21:30. A bill of ₹28,000. 2026-12-31'];
  it('accepts what the tools returned, in any usual form', () => {
    for (const answer of ['You weigh 75 kg.', "You're at 75.0 kg, 2.3 to go.", 'Brush your teeth by 9:30 pm.', 'The rent is 28000.', 'The rent is ₹28,000, due on 31 December.', 'You have 2 things left.', 'आपका वज़न ७५ किलो है।']) {
      assert.deepEqual(unsupportedNumbers(answer, sources), [], answer);
    }
  });
  it('catches what nobody said', () => {
    assert.deepEqual(unsupportedNumbers('You weigh 74 kg and lost 3.5 kg.', sources), ['74', '3.5']);
    assert.deepEqual(unsupportedNumbers('Do it at 8:30.', sources), ['8:30']);
    assert.deepEqual(unsupportedNumbers('You did 80% of them.', ['24 of 30 done']), ['80']);
  });
});

describe('claims that something was done', () => {
  it('catches them', () => {
    for (const text of [
      "I've added the task.",
      'I have now logged your weight.',
      'I just set your goal to 70 kg.',
      'Your task has been created.',
      'Your weight is now logged.',
      'Done! The reminder is there.',
      'मैंने काम जोड़ दिया है।',
    ]) {
      assert.equal(claimsAChange(text), true, text);
    }
  });
  it('leaves ordinary answers alone', () => {
    for (const text of ['You logged 74.6 kg yesterday.', "It's ready: tap the button to add it.", 'You have done 26 of 29.', 'Papa ticked it off at 09:17.', 'I can prepare that for you.', 'Tap "Turn on for this device".']) {
      assert.equal(claimsAChange(text), false, text);
    }
  });
  it('takes formatting out', () => {
    assert.equal(cleanText('## Today\n**3 tasks** left:\n* `Dinner`\n\n\n\n* Trash <tool_call>'), 'Today\n3 tasks left:\n- Dinner\n- Trash');
  });
});

describe('tidying what a small model sends', () => {
  const schema = (name: string) => jsonSchema(tools.find((t) => t.name === name)!);
  it('puts the form right and leaves the meaning alone', () => {
    assert.deepEqual(tidyInput(schema('new_task'), { title: ' Yoga ', repeat: 'Weekly', weekdays: 'mon, wed and fri', number: '', person: null, group: 'none', amount: 0, tell: '', made_up: 1 }), {
      title: 'Yoga',
      repeat: 'weekly',
      weekdays: ['mon', 'wed', 'fri'],
    });
    assert.deepEqual(tidyInput(schema('log_weight'), { weight: '72,4 kg', unit: 'KG' }), { weight: 72.4, unit: 'kg' });
    assert.deepEqual(tidyInput(schema('change_settings'), { theme: 'Large text', push: 'true' }), { theme: 'large', push: true });
    assert.deepEqual(tidyInput(schema('log_workout'), { exercises: { exercise: 'squat', sets: '3', reps: 5.0 } }), { exercises: [{ exercise: 'squat', sets: 3, reps: 5 }] });
  });
  it('gives every tool a plain schema', () => {
    for (const tool of tools) {
      const s = JSON.stringify(jsonSchema(tool));
      assert.ok(s.includes('"type":"object"'), tool.name);
      assert.doesNotMatch(s, /\$schema|anyOf|minimum/, tool.name);
      assert.match(tool.name, /^[a-z_]{3,30}$/);
    }
    assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
  });
});

describe('a typed yes or no', () => {
  const card = (id: string) => ({ id, status: 'waiting' }) as never;
  const approve = async (id: string) => ({ id, status: 'approved' }) as never;
  const decline = async (id: string) => ({ id, status: 'declined' }) as never;
  it('only counts when it is all they wrote', () => {
    assert.ok(isYes('Yes!') && isYes('do it') && isYes('हाँ') && isNo("Don't.") && isNo('no thanks'));
    assert.ok(!isYes('yes but at 8') && !isYes('yesterday') && !isNo('no, at 8 instead'));
  });
  it('answers one waiting card, and asks when there are more', async () => {
    assert.equal(await quickReply('yes', [card('a')], approve, decline), 'Done.');
    assert.equal(await quickReply('no', [card('a')], approve, decline), 'Okay, nothing changed.');
    assert.match((await quickReply('yes', [card('a'), card('b')], approve, decline))!, /more than one/);
    assert.equal(await quickReply('yes', [], approve, decline), null);
    assert.equal(await quickReply('what about friday?', [card('a')], approve, decline), null);
  });
});

describe('the memory of the private model', () => {
  it('drops the oldest results first, and never the question', () => {
    const result = (n: number): Turn => ({ role: 'result', call: { id: String(n), name: 'x', input: {} }, text: String(n).repeat(20_000) });
    const turns: Turn[] = [{ role: 'person', text: 'question' }, result(1), result(2), result(3)];
    const kept = makeRoom('system', turns);
    assert.equal(kept[0]!.text, 'question');
    assert.match(kept[1]!.text, /Left out/);
    assert.equal(kept[3]!.text.length, 20_000);
  });
});

// ------------------------------------------------------------------ the whole loop, with a model that plays from a script

type Script = (Partial<Answer> | ((ask: Ask) => Partial<Answer>))[];

function play(script: Script, over: Partial<Question> = {}) {
  const asked: Ask[] = [];
  const model: Model = {
    name: 'script',
    async ask(ask) {
      asked.push(structuredClone({ ...ask, signal: undefined }));
      const next = script[Math.min(asked.length - 1, script.length - 1)]!;
      return { role: 'assistant', text: '', calls: [], ...(typeof next === 'function' ? next(ask) : next) };
    },
  };
  // Stands in for postgres.js: whatever is asked, these help pages come back.
  const db = Object.assign(async () => [{ title: 'Pause a task', body: 'Open the task and switch on "Paused". Reminders stop after 15 minutes.' }], { json: (x: unknown) => x });
  const steps: string[] = [];
  const outcome = answerQuestion({
    model,
    ctx: { db, user: { id: 'u', name: 'Asha', email: 'a@example.com', timezone: 'Asia/Kolkata' }, today, tasks: null } as never,
    text: 'How do I pause a task?',
    history: [],
    lastSpecialist: null,
    situation: { name: 'Asha', now: 'Tuesday 22 December 2026, 20:00', people: 'Home: Papa', cards: [] },
    onStep: async (s) => void steps.push(s.at(-1)!.tool),
    ...over,
  });
  return { outcome, asked, steps };
}
const to = (...parts: [string, string][]) => ({ text: JSON.stringify({ parts: parts.map(([helper, request]) => ({ helper, request })) }) });
const use = (name: string, input: Record<string, unknown>) => ({ calls: [{ id: '1', name, input }] });

describe('answering a question', () => {
  it('asks the right specialist, which looks it up and answers', async () => {
    const { outcome, asked, steps } = play([to(['support', 'pause']), use('search_help', { words: 'pause task' }), { text: 'Open the task and switch on "Paused".' }]);
    const { text, specialists, drafts } = await outcome;
    assert.equal(text, 'Open the task and switch on "Paused".');
    assert.deepEqual([specialists, drafts, steps], [['support'], [], ['search_help']]);
    assert.ok(asked[0]!.form && !asked[0]!.tools, 'the coordinator fills in a form');
    assert.deepEqual(asked[1]!.tools!.map((t) => t.name), ['search_help', 'check_reminders', 'change_settings', 'send_test'], 'a specialist only gets its own tools');
    assert.equal(asked[1]!.turns.at(-1)!.text, 'How do I pause a task?', "and the person's own words");
  });

  it('gives two specialists each their part', async () => {
    const { outcome, asked } = play([to(['support', 'How do I pause a task?'], ['other', 'thanks'], ['fitness', "How's my weight?"]), { text: 'Open the task.' }, { text: 'It is steady.' }]);
    const { text, specialists } = await outcome;
    assert.equal(text, 'Open the task.\n\nIt is steady.');
    assert.deepEqual(specialists, ['support', 'fitness']);
    assert.equal(asked[2]!.turns.at(-1)!.text, "How's my weight?");
  });

  it('goes by the words when the coordinator makes no sense', async () => {
    for (const nonsense of ['tasks, I think', '{"parts":[]}', '{"parts":[{"helper":"cook","request":"x"}]}', '']) {
      const { outcome } = play([{ text: nonsense }, { text: 'Open the task.' }]);
      assert.deepEqual((await outcome).specialists, ['support'], nonsense);
    }
    assert.equal(guessHelper('What do I still have to do?', null), 'tasks');
    assert.equal(guessHelper('I ran 5 km', 'tasks'), 'fitness');
    assert.equal(guessHelper('9 pm', 'tasks'), 'tasks');
    assert.equal(guessHelper('namaste', null), 'other');
  });

  it("doesn't let a made-up number through", async () => {
    const wrong = { text: 'Reminders stop after 45 minutes.' };
    const corrected = play([to(['support', '']), use('search_help', { words: 'pause' }), wrong, { text: 'Reminders stop after 15 minutes.' }]);
    assert.equal((await corrected.outcome).text, 'Reminders stop after 15 minutes.');
    assert.match(corrected.asked[3]!.turns.at(-1)!.text, /Where does 45 come from/);
    const stubborn = await play([to(['support', '']), use('search_help', { words: 'pause' }), wrong]).outcome;
    assert.match(stubborn.text, /^Here's what I found:\n# Pause a task/);
  });

  it('lets it pass on a number from a refusal', async () => {
    const search = tools.find((t) => t.name === 'search_help')! as { run: unknown };
    const original = search.run;
    search.run = async () => { throw new ToolError('For someone 172 cm tall, 54.8 kg is the lowest healthy goal'); };
    try {
      const { outcome, asked } = play([to(['support', '']), use('search_help', { words: 'x2' }), { text: "54.8 kg is the lowest I'd go." }]);
      assert.equal((await outcome).text, "54.8 kg is the lowest I'd go.");
      assert.equal(asked.length, 3);
    } finally {
      search.run = original;
    }
  });

  it("doesn't let it say something was done when nothing was", async () => {
    const { outcome, asked } = play([to(['tasks', '']), { text: "I've paused the task for you." }]);
    const { text, drafts } = await outcome;
    assert.match(text, /^I didn't change anything/);
    assert.equal(drafts.length, 0);
    assert.match(asked[2]!.turns.at(-1)!.text, /Nothing was changed/);
  });

  it('tells the model what was wrong with a tool call, and lets it try again', async () => {
    const { outcome, asked } = play([to(['support', '']), use('find_page', {}), use('search_help', {}), use('search_help', { words: 'pause' }), { text: 'Switch on "Paused".' }]);
    const { text, steps } = await outcome;
    assert.equal(text, 'Switch on "Paused".');
    assert.deepEqual(steps.map((s) => s.ok), [false, false, true]);
    assert.match(asked[2]!.turns.at(-1)!.text, /There is no tool "find_page". You have: search_help/);
    assert.match(asked[3]!.turns.at(-1)!.text, /words/);
  });

  it('stops a model that keeps going in circles', async () => {
    const { outcome, asked } = play([to(['support', '']), use('search_help', { words: 'pause' })]);
    const { text, steps } = await outcome;
    assert.match(text, /^Here's what I found/);
    assert.equal(steps.length, 1, 'the same look-up runs once');
    assert.equal(asked.length, 8);
    assert.equal(asked.at(-1)!.answerNow, true);
  });

  it('answers in Hindi when the fixed sentences are needed', async () => {
    const { outcome } = play([to(['tasks', '']), { text: "I've added it." }], { text: 'रोज़ सुबह पौधों को पानी देना याद दिलाओ' });
    assert.match((await outcome).text, /^मैंने अभी कुछ नहीं बदला/);
  });

  it('starts the history with the person, as Claude insists', async () => {
    const { outcome, asked } = play([to(['other', '']), { text: 'Hello!' }], { history: [{ role: 'assistant', text: 'old' }, { role: 'person', text: 'hi' }, { role: 'assistant', text: 'hey' }] });
    await outcome;
    assert.deepEqual(asked[1]!.turns.map((t) => t.role), ['person', 'assistant', 'person']);
  });

  it('passes on a model that is not there', async () => {
    const { outcome } = play([() => { throw new ModelError('unreachable', 'nobody home'); }]);
    await assert.rejects(outcome, ModelError);
  });

  it('turns a refused change into words for the model, not a crash', async () => {
    const broken = tools.find((t) => t.name === 'search_help')! as { run: unknown };
    const original = broken.run;
    broken.run = async () => { throw new ToolError('Nothing there.'); };
    try {
      const { outcome, asked } = play([to(['support', '']), use('search_help', { words: 'x1' }), { text: 'The help has nothing about it.' }]);
      assert.equal((await outcome).text, 'The help has nothing about it.');
      assert.equal(asked[2]!.turns.at(-1)!.text, 'Nothing there.');
    } finally {
      broken.run = original;
    }
  });
});
