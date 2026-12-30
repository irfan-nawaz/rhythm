import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { config } from '../src/config.js';
import { occurrenceDate } from '../src/domain/reminders.js';
import { TOPIC_PATTERN, actionLinks, newTopic, ntfyPayload, subscribeLink } from '../src/ntfy.js';

const labels = { done: 'Done', snooze: 'Snooze 15 min' };
const reminder = { id: '6f1c0e9a-3b2d-4c8e-9f7a-1d2e3f4a5b6c', kind: 'task_overdue', title: '💊 BP tablet', body: 'Not done yet. Due at 09:00.', url: '/today' };

describe('newTopic', () => {
  it('is the prefix plus 24 random lowercase letters and digits, a valid ntfy topic', () => {
    const topic = newTopic('rhythm-');
    assert.match(topic, /^rhythm-[a-z0-9]{24}$/);
    assert.match(topic, TOPIC_PATTERN);
  });

  it('never repeats', () => {
    const topics = new Set(Array.from({ length: 1000 }, () => newTopic('')));
    assert.equal(topics.size, 1000);
  });

  it('stays within ntfy’s 64 characters with the longest prefix config allows', () => {
    assert.match(newTopic('p'.repeat(40)), TOPIC_PATTERN);
  });
});

describe('subscribeLink', () => {
  it('opens the Android app on the topic, named Rhythm', () => {
    assert.equal(subscribeLink('https://ntfy.example.com', 'rhythm-abc'), 'ntfy://ntfy.example.com/rhythm-abc?display=Rhythm');
  });

  it('keeps the port, and says so when the server is plain HTTP', () => {
    assert.equal(subscribeLink('http://localhost:2586', 'rhythm-abc'), 'ntfy://localhost:2586/rhythm-abc?display=Rhythm&secure=false');
  });
});

describe('ntfyPayload', () => {
  it('gives task reminders Done and Snooze buttons that call Rhythm and then clear', () => {
    const payload = ntfyPayload('rhythm-abc', reminder, actionLinks('tok123', labels));
    assert.equal(payload.topic, 'rhythm-abc');
    assert.equal(payload.title, '💊 BP tablet');
    assert.equal(payload.message, 'Not done yet. Due at 09:00.');
    assert.equal(payload.click, `${config.APP_URL}/today`);
    assert.deepEqual(payload.actions, [
      { action: 'http', label: 'Done', url: `${config.APP_URL}/api/reminder-actions/tok123/done`, method: 'POST', clear: true },
      { action: 'http', label: 'Snooze 15 min', url: `${config.APP_URL}/api/reminder-actions/tok123/snooze`, method: 'POST', clear: true },
    ]);
  });

  it('uses the notification id as the sequence ID, so a retry replaces the first one', () => {
    assert.equal(ntfyPayload('t', reminder).sequence_id, reminder.id);
  });

  it('leaves buttons off notifications that are not about a task', () => {
    const payload = ntfyPayload('t', { ...reminder, kind: 'money_short' });
    assert.equal('actions' in payload, false);
  });

  it('raises the priority of escalations only', () => {
    assert.equal(ntfyPayload('t', { ...reminder, kind: 'task_escalated' }).priority, 4);
    assert.equal('priority' in ntfyPayload('t', reminder), false);
  });
});

describe('occurrenceDate', () => {
  it('finds the day in task reminders and snoozes, and nothing in weekly or money keys', () => {
    assert.equal(occurrenceDate('2026-11-19'), '2026-11-19');
    assert.equal(occurrenceDate('2026-11-19@2026-11-19T03:45'), '2026-11-19');
    assert.equal(occurrenceDate('2026-W47'), null);
    assert.equal(occurrenceDate('short:2026-11-20'), null);
  });
});
