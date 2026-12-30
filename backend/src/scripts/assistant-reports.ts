import { DateTime } from 'luxon';
import { allReports, REPORT_DAYS, type Report } from '../assistant/traces.js';
import { closeDb, sql } from '../db.js';

// Prints the answers people reported as wrong ("Wrong answer?" in Ask Rhythm),
// with every step behind them. People chose to share these; nothing else in
// their chats is shown here.
//
//   npm run assistant:reports
//   kubectl -n rhythm exec deploy/worker -- node dist/scripts/assistant-reports.js
//
// What to do with one: find the step that went wrong, change a tool or the
// instructions, add the question to assistant-lab/questions.mjs, run the test.

const indent = (text: string, by: number) => text.trim().replaceAll('\n', `\n${' '.repeat(by)}`);

function print({ createdAt, name, comment, question, answer, details }: Report): void {
  const at = DateTime.fromJSDate(createdAt).toFormat('d LLL yyyy, HH:mm');
  console.log(`\n=== ${at}, ${name}. Instructions ${details.instructions ?? 'unknown'}`);
  for (const m of details.before) console.log(`${m.role === 'person' ? 'Before:   ' : '          '}${indent(m.text, 10)}`);
  console.log(`Asked:    ${indent(question, 10)}`);
  console.log(`Answered: ${indent(answer || `(${details.error ?? 'nothing'})`, 10)}`);
  for (const { card, status } of details.cards) console.log(`Card:     ${card.title}: ${card.lines.map((l) => `${l.label} ${l.before ? `${l.before} -> ` : ''}${l.value}`).join(', ')} (${status})`);
  if (comment) console.log(`They say: ${indent(comment, 10)}`);
  details.calls.forEach((c, i) => {
    const tokens = c.tokensIn === null ? '' : `, ${c.tokensIn} tokens in, ${c.tokensOut} out`;
    console.log(`  ${i + 1}. ${c.helper}, ${c.model}, ${(c.ms / 1000).toFixed(1)} s${tokens}`);
    if (c.said) console.log(`     wrote:   ${indent(c.said, 14)}`);
    for (const t of c.tools) console.log(`     used:    ${t.name} ${JSON.stringify(t.input)}\n              ${indent(t.result, 14)}`);
    if (c.problem) console.log(`     problem: ${indent(c.problem, 14)}`);
  });
}

try {
  const reports = await allReports(sql);
  if (reports.length === 0) console.log('Nobody reported a wrong answer.');
  else {
    for (const report of reports) print(report);
    console.log(`\n${reports.length} reported, the newest last. They're deleted after ${REPORT_DAYS} days.`);
  }
} finally {
  await closeDb();
}
