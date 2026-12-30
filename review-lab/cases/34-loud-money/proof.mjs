export default async function (t) {
  const { ntfyPayload } = await t.load('ntfy.js');
  const priority = (kind) => ntfyPayload('topic', { id: '1', kind, title: '', body: '', url: '/' }).priority;
  t.assert.deepEqual(['task_escalated', 'money_short', 'task_overdue', 'budget_over'].map(priority), [4, 4, undefined, undefined]);
}
