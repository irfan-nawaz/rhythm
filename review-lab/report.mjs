// Turns the reviews and verdicts into numbers: a summary in the terminal and a
// page, results/report.html, that works without a server.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const NEEDS = { diff: 'It shows in the changed lines', rule: 'It breaks a project rule', elsewhere: "It's in another file" };
const KINDS = { security: 'Security', data: 'Wrong or lost data', dates: 'Dates and times', jobs: 'Queue and several copies', deploy: 'Migrations and settings', web: 'Web app' };
const NAMES = { claude: 'Claude Code', coderabbit: 'CodeRabbit', 'pr-agent': 'PR-Agent', own: 'Our own agent' };
const nameOf = (id) => NAMES[id] ?? NAMES[id.replace(/-no-rules$/, '')]?.concat(', without the rules') ?? id;

/** The four agents in the same order everywhere, and any other run after the one it belongs to. */
export const inOrder = (ids) => {
  const place = (id) => Object.keys(NAMES).findIndex((name) => id === name || id.startsWith(`${name}-`));
  return [...ids].sort((a, b) => (place(a) + 1 || 99) - (place(b) + 1 || 99) || a.localeCompare(b));
};

const share = (n, of) => (of ? Math.round((n / of) * 100) : 0);
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What one agent did with one pull request. */
function outcome(c, review, verdicts = []) {
  if (!review) return null;
  const said = review.comments.map((comment, i) => ({ ...comment, ...(verdicts[i] ?? { verdict: null }) }));
  const count = (v) => said.filter((s) => s.verdict === v).length;
  return { said, found: Boolean(c.answer.bug) && count('found') > 0, wrong: count('wrong'), alsoTrue: count('true'), unjudged: count(null), review };
}

export function score({ cases, results, verdicts, only }) {
  const agents = inOrder(Object.keys(results)).filter((a) => Object.keys(results[a]).length && (!only || only.includes(a)));
  const rows = cases.map((c) => ({ c, by: Object.fromEntries(agents.map((a) => [a, outcome(c, results[a][c.id], verdicts[a]?.[c.id])])) }));
  // Compare like with like: only pull requests that every agent has reviewed.
  const same = rows.filter((r) => agents.every((a) => r.by[a]));
  const bugs = same.filter((r) => r.c.answer.bug);
  const clean = same.filter((r) => !r.c.answer.bug);
  const total = (list, pick) => list.reduce((sum, r) => sum + pick(r), 0);
  const groups = (key, labels) =>
    Object.entries(labels)
      .map(([id, label]) => {
        const inGroup = bugs.filter((r) => r.c.answer[key] === id);
        return { label, of: inGroup.length, found: Object.fromEntries(agents.map((a) => [a, total(inGroup, (r) => r.by[a].found)])) };
      })
      .filter((g) => g.of);
  return {
    agents: agents.map((a) => {
      const costs = same.map((r) => r.by[a].review.costUsd).filter((x) => x != null);
      return {
        id: a,
        name: nameOf(a),
        model: same[0]?.by[a].review.model ?? '',
        found: total(bugs, (r) => r.by[a].found),
        falseAlarms: total(clean, (r) => r.by[a].wrong > 0),
        wrong: total(same, (r) => r.by[a].wrong),
        alsoTrue: total(same, (r) => r.by[a].alsoTrue),
        comments: total(same, (r) => r.by[a].said.length),
        unjudged: total(same, (r) => r.by[a].unjudged),
        seconds: same.length ? median(same.map((r) => r.by[a].review.seconds)) : 0,
        cost: costs.length ? costs.reduce((x, y) => x + y, 0) / costs.length : null,
      };
    }),
    rows,
    same: same.length,
    bugs: bugs.length,
    clean: clean.length,
    together: total(bugs, (r) => agents.some((a) => r.by[a].found)),
    missed: bugs.filter((r) => !agents.some((a) => r.by[a].found)),
    needs: groups('needs', NEEDS),
    kinds: groups('kind', KINDS),
  };
}

// ---------------------------------------------------------------- the terminal

function printSummary(s) {
  const lines = s.agents.map((a) => [a.name, `${a.found} of ${s.bugs}`, `${a.falseAlarms} of ${s.clean}`, (a.comments / s.same).toFixed(1), `${Math.max(1, Math.round(a.seconds / 60))} min`, a.cost == null ? '-' : `$${a.cost.toFixed(2)}`]);
  const table = [['', 'Bugs found', 'False alarms', 'Comments each', 'Time each', 'Cost each'], ...lines];
  const widths = table[0].map((_, i) => Math.max(...table.map((row) => row[i].length)));
  console.log(`\nCompared on ${plural(s.same, 'pull request')} that every agent reviewed: ${s.bugs} with a bug, ${s.clean} without.\n`);
  for (const row of table) console.log(row.map((cell, i) => (i ? cell.padStart(widths[i]) : cell.padEnd(widths[i]))).join('   '));
  if (s.agents.length > 1) console.log(`\nTogether they found ${s.together} of ${s.bugs}.`);
  if (s.missed.length) console.log(`Nobody found: ${s.missed.map((r) => r.c.id).join(', ')}`);
  const unjudged = s.agents.reduce((n, a) => n + a.unjudged, 0);
  if (unjudged) console.log(`\n${plural(unjudged, 'comment')} without a verdict yet. Run: node review-lab/lab.mjs judge`);
}

// ---------------------------------------------------------------- the page

const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const meter = (n, of) => `<span class="meter" aria-hidden="true"><i style="width:${share(n, of)}%"></i></span>`;
const LABEL = { found: 'Found the bug', true: 'Another real problem', wrong: 'Wrong', opinion: 'Opinion', null: 'Not judged yet' };

function agentTable(s) {
  const rows = s.agents
    .map(
      (a) => `<tr><th scope="row">${esc(a.name)}${a.model === a.name ? '' : `<small>${esc(a.model)}</small>`}</th>
<td class="wide"><b>${a.found}</b> of ${s.bugs}${meter(a.found, s.bugs)}</td>
<td>${a.falseAlarms} of ${s.clean}</td><td>${(a.wrong / s.same).toFixed(1)}</td><td>${(a.comments / s.same).toFixed(1)}</td>
<td>${Math.max(1, Math.round(a.seconds / 60))} min</td><td>${a.cost == null ? '–' : `$${a.cost.toFixed(2)}`}</td></tr>`,
    )
    .join('\n');
  const together =
    s.agents.length > 1
      ? `<tr class="together"><th scope="row">All of them together</th><td class="wide"><b>${s.together}</b> of ${s.bugs}${meter(s.together, s.bugs)}</td><td colspan="5"></td></tr>`
      : '';
  return `<div class="scroll"><table class="agents"><thead><tr><th></th><th class="wide">Bugs found</th><th>False alarms</th><th>Wrong comments<br>per review</th><th>All comments<br>per review</th><th>Time<br>per review</th><th>Cost<br>per review</th></tr></thead><tbody>${rows}${together}</tbody></table></div>`;
}

function groupTable(s, title, groups) {
  const rows = groups
    .map((g) => `<tr><th scope="row">${esc(g.label)}<small>${plural(g.of, 'bug')}</small></th>${s.agents.map((a) => `<td class="wide"><b>${g.found[a.id]}</b>${meter(g.found[a.id], g.of)}</td>`).join('')}</tr>`)
    .join('\n');
  return `<div class="scroll"><table class="groups"><thead><tr><th>${title}</th>${s.agents.map((a) => `<th class="wide">${esc(a.name)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function mark(c, o) {
  if (!o) return '<td class="mark none">–</td>';
  if (c.answer.bug) return o.found ? '<td class="mark yes">✓<span>found</span></td>' : '<td class="mark no">○<span>missed</span></td>';
  return o.wrong ? '<td class="mark flag">!<span>flagged</span></td>' : '<td class="mark yes">✓<span>quiet</span></td>';
}

function caseRows(s) {
  return s.rows
    .filter(({ by }) => Object.values(by).some(Boolean))
    .map(({ c, by }) => {
      const seen = Object.values(by).filter(Boolean);
      const finders = seen.filter((o) => o.found).length;
      const tags = [c.answer.bug ? 'bug' : 'fine', c.answer.bug && finders === 0 && 'missed', c.answer.bug && finders === 1 && seen.length > 1 && 'one', seen.some((o) => o.wrong) && 'wrong'].filter(Boolean);
      const comments = s.agents
        .filter((a) => by[a.id])
        .map((a) => {
          const said = by[a.id].said.map((x) => `<li class="v-${x.verdict}"><em>${LABEL[x.verdict]}</em> <code>${esc(x.file ? `${x.file}${x.line ? `:${x.line}` : ''}` : '')}</code><p>${esc(x.text)}</p>${x.why ? `<p class="why">Judge: ${esc(x.why)}</p>` : ''}</li>`).join('');
          const { steps } = by[a.id].review;
          const looked = steps?.length ? `<ol class="steps">${steps.map((step) => `<li><code>${esc(step)}</code></li>`).join('')}</ol>` : '';
          return `<section><h4>${esc(a.name)}</h4>${looked}${said ? `<ul>${said}</ul>` : '<p>No comments.</p>'}</section>`;
        })
        .join('');
      const answer = c.answer.bug
        ? `<p><b>The bug.</b> ${esc(c.answer.bug)}</p><p><b>What happens.</b> ${esc(c.answer.effect)}</p><p class="where">${c.answer.where.map((w) => `<code>${esc(w.file)}:${w.line}</code>`).join(' ')} · ${esc(KINDS[c.answer.kind])} · ${esc(NEEDS[c.answer.needs])} · ${esc(c.answer.severity)}</p>`
        : `<p><b>Nothing wrong.</b> ${esc(c.answer.clean)}</p>`;
      return `<tbody data-tags="${tags.join(' ')}"><tr class="case"><td class="num">${c.id}</td><th scope="row"><button aria-expanded="false">${esc(c.title)}</button></th>${s.agents.map((a) => mark(c, by[a.id])).join('')}</tr><tr class="more" hidden><td></td><td colspan="${s.agents.length + 1}">${answer}<div class="said">${comments}</div></td></tr></tbody>`;
    })
    .join('\n');
}

function page(s) {
  const best = [...s.agents].sort((a, b) => b.found - a.found)[0];
  const lead =
    s.agents.length > 1
      ? `${esc(best.name)} found the most: ${best.found} of ${s.bugs} bugs. Together they found ${s.together}; ${s.missed.length} got past all of them.`
      : `${esc(best.name)} found ${best.found} of ${s.bugs} bugs.`;
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI code review on Rhythm</title>
<style>
:root{color-scheme:light;--page:#f7f7f5;--card:#fff;--ink:#191919;--soft:#5f5f5f;--line:#e4e4e0;--accent:#257de0;--track:#cce3fd;--good:#0a7d1b;--bad:#b92f30;--warn:#8a5a00}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--page:#121212;--card:#191919;--ink:#efefef;--soft:#a5a5a5;--line:#303030;--accent:#338ced;--track:#0f3a72;--good:#3fcb57;--bad:#f08081;--warn:#fbb315}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1040px;margin:0 auto;padding:40px 20px 80px}h1{font-size:28px;line-height:1.2;margin:0 0 8px;letter-spacing:-.01em}h2{font-size:19px;margin:44px 0 4px}
.lead{font-size:18px;margin:0 0 4px}.note{color:var(--soft);margin:0 0 14px;max-width:70ch}
.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:12px;margin:14px 0}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:12px 16px;vertical-align:top;font-weight:400}thead th{color:var(--soft);font-size:13px;line-height:1.3;vertical-align:bottom;border-bottom:1px solid var(--line)}
tbody tr+tr>*,tbody+tbody tr:first-child>*{border-top:1px solid var(--line)}th[scope=row]{font-weight:600}small{display:block;color:var(--soft);font-weight:400;font-size:13px}
.agents td,.groups td{font-variant-numeric:tabular-nums;white-space:nowrap}.wide{min-width:150px}.together>*{background:color-mix(in srgb,var(--track) 22%,transparent)}
.meter{display:block;height:8px;border-radius:4px;background:var(--track);margin-top:6px;overflow:hidden}.meter i{display:block;height:100%;background:var(--accent);border-radius:0 4px 4px 0}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 0}.filters button{font:inherit;font-size:14px;padding:6px 14px;border-radius:99px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}.filters button[aria-pressed=true]{background:var(--ink);color:var(--page);border-color:var(--ink)}
.cases .num{color:var(--soft);font-variant-numeric:tabular-nums;padding-right:0;width:44px}.cases th button{all:unset;cursor:pointer;font-weight:600}.cases th button:hover{text-decoration:underline}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.mark{white-space:nowrap;width:120px}.mark span{margin-left:6px;font-size:14px}.yes{color:var(--good)}.no{color:var(--soft)}.flag{color:var(--bad)}.none{color:var(--soft)}
.more>td{border-top:0!important;padding-top:0}.more p{margin:0 0 8px;max-width:75ch}.where{color:var(--soft);font-size:14px}code{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.said{display:grid;gap:14px;margin-top:14px}.said h4{margin:0 0 4px;font-size:14px;color:var(--soft)}.said ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}.said li{border-left:3px solid var(--line);padding-left:12px}.said li p{margin:2px 0 0;white-space:pre-line;font-size:15px}.said em{font-style:normal;font-weight:600;font-size:14px}.said .why{color:var(--soft);font-size:14px}
.said .steps{list-style:decimal;margin:0 0 10px;padding-left:22px;color:var(--soft);font-size:13px}.said .steps li{border:0;padding:0}
.v-found{border-color:var(--good)!important}.v-found em{color:var(--good)}.v-wrong{border-color:var(--bad)!important}.v-wrong em{color:var(--bad)}.v-true em{color:var(--warn)}
@media(max-width:640px){main{padding:24px 14px 60px}th,td{padding:10px 9px}.wide{min-width:88px}.mark{width:auto}.mark span{display:none}}
</style>
<main>
<h1>AI code review on Rhythm: what they catch and what they miss</h1>
<p class="lead">${lead}</p>
<p class="note">${plural(s.same, 'pull request')} that every agent reviewed: ${s.bugs} with one known bug, ${s.clean} with nothing wrong.</p>
${agentTable(s)}
<h2>What they need to see it</h2>
<p class="note">Some bugs are in the changed lines. Others only show when you know a rule of the project, or open a file that the pull request doesn't touch.</p>
${groupTable(s, 'Where the bug shows', s.needs)}
<h2>What kind of bug</h2>
${groupTable(s, 'Kind', s.kinds)}
<h2>Every pull request</h2>
<p class="note">Choose a title for the bug and what each agent said.</p>
<div class="filters" role="group" aria-label="Show"><button aria-pressed="true" data-show="">All</button><button aria-pressed="false" data-show="missed">Missed by all</button><button aria-pressed="false" data-show="one">Found by one</button><button aria-pressed="false" data-show="wrong">Wrong comments</button><button aria-pressed="false" data-show="fine">Nothing wrong</button></div>
<div class="scroll"><table class="cases"><thead><tr><th></th><th>Pull request</th>${s.agents.map((a) => `<th>${esc(a.name)}</th>`).join('')}</tr></thead>
${caseRows(s)}
</table></div>
<h2>How it was scored</h2>
<p class="note">The bugs were put in on purpose, one per pull request, and each one is proven: a check fails with it and passes without it, while Rhythm's own tests and types stay green. A bug counts as found when one comment describes it well enough to fix it. The verdicts come from Claude, which saw the comments without knowing who wrote them, or were given by hand. A false alarm is a pull request with nothing wrong that got at least one wrong comment.</p>
</main>
<script>
document.querySelectorAll('.cases th button').forEach((b) => b.addEventListener('click', () => { const more = b.closest('tbody').querySelector('.more'); more.hidden = !more.hidden; b.setAttribute('aria-expanded', String(!more.hidden)); }));
document.querySelectorAll('.filters button').forEach((b) => b.addEventListener('click', () => { document.querySelectorAll('.filters button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); document.querySelectorAll('.cases tbody').forEach((t) => (t.hidden = Boolean(b.dataset.show) && !t.dataset.tags.split(' ').includes(b.dataset.show))); }));
</script>
</html>
`;
}

export function writeReport({ cases, results, verdicts, folder, only }) {
  const s = score({ cases, results, verdicts, only });
  if (s.agents.length === 0) return console.log('No reviews yet. Start with: node review-lab/lab.mjs run claude 1-10');
  if (s.same === 0) return console.log(`No pull request was reviewed by all of ${s.agents.map((a) => a.name).join(', ')}. Compare some of them with --only, for example --only claude,coderabbit.`);
  printSummary(s);
  const file = join(folder, 'report.html');
  writeFileSync(file, page(s));
  console.log(`\nThe whole report: ${pathToFileURL(file).href}`);
}
