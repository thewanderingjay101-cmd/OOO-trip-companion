// The portal's own logic: due labels, masking, the queue filters, the spend checks and the case summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueLabel, maskEmail, money } from '../src/lib/format.ts';
import { filterQueue, counts } from '../src/lib/queue.ts';
import { byDay, median, overview, runTag, runsCsv, suggestions, allRuns } from '../src/lib/spend.ts';
import { summarise, draftReply } from '../src/lib/summary.ts';
import type { CaseData, QueueItem, SpendData, SpendRun } from '../src/types.ts';

const NOW = Date.UTC(2026, 11, 10, 12, 0), H = 3600e3;

test('due labels', () => {
  assert.deepEqual(dueLabel(NOW - H - 60e3, NOW), { text: '1h overdue', tone: 'bad' });
  assert.deepEqual(dueLabel(NOW + 40 * 60e3, NOW), { text: 'in 40 min', tone: 'warn' });
  assert.deepEqual(dueLabel(NOW + 2 * H, NOW), { text: 'Today 10 PM', tone: 'warn' });
  assert.deepEqual(dueLabel(NOW + 13 * H, NOW), { text: 'Fri 9 AM', tone: 'plain' });
});

test('masked emails keep enough to tell people apart', () => {
  assert.equal(maskEmail('mei.tan@example.com'), 'mei.…@example.com');
  assert.equal(maskEmail('jo@x.com'), 'j…@x.com');
  assert.equal(money(1, 'SGD', 1.35), 'S$1.35');
  assert.equal(money(null, 'USD', 1), '–');
});

const item = (o: Partial<QueueItem>): QueueItem => ({ ref: 'r', source: 'Help', kind: 'bug', what: '', trip: '', who: '', email: '', time: NOW, due: NOW + 5 * H, status: '', key: o.ref || 'r', state: null, ...o });
const owned = (owner: string, status: 'open' | 'closed' = 'open', closedAt: number | null = null) => ({ key: 'k', owner, ownerName: owner, status, closedAt, closedReason: '', lastReplyAt: null, updatedAt: NOW });

test('queue filters: urgent is overdue, due within the hour, or sign-in trouble; mine and unassigned follow the owner', () => {
  const items = [item({ ref: 'a', kind: 'access' }), item({ ref: 'b', due: NOW + 30 * 60e3 }), item({ ref: 'c', source: 'Lockout' }), item({ ref: 'd', source: 'Flag' })];
  assert.deepEqual(filterQueue(items, 'urgent', NOW).map(i => i.ref), ['a', 'b']);
  assert.deepEqual(filterQueue(items, 'mine', NOW), [], 'nothing is mine with no owners');
  items[1]!.state = owned('jy@x.com'); items[3]!.state = owned('sam@x.com');
  assert.deepEqual(filterQueue(items, 'mine', NOW, false, 'jy@x.com').map(i => i.ref), ['b']);
  assert.deepEqual(filterQueue(items, 'unassigned', NOW).map(i => i.ref), ['a', 'c']);
  const closed = [item({ ref: 'x', state: owned('', 'closed', NOW - H) }), item({ ref: 'y', state: owned('', 'closed', NOW) }), item({ ref: 'z', source: 'Lockout', state: owned('', 'closed', NOW) })];
  assert.deepEqual(filterQueue(items, 'closed', NOW, true, '', closed).map(i => i.ref), ['y', 'x'], 'Closed: newest first, cases only on Cases');
  assert.deepEqual(filterQueue(items, 'all', NOW, true).map(i => i.ref), ['a', 'b', 'd'], 'Cases shows help and flags only');
  assert.deepEqual(counts(items, NOW), { all: 4, overdue: 0, urgent: 2, cases: 3 });
});

const run = (o: Partial<SpendRun>): SpendRun => ({ kind: 'apply', id: 'R', time: new Date(NOW - H).toISOString(), trip: 't', status: '', email: '', name: '', credits: 1, rows: 3, session: '',
  note: '', model: 'm', steps: 10, input: 1000, cacheWrite: 1000, cacheRead: 8000, output: 500, cost: 0.2, secs: 60, collected: true, ...o });
const spend = (runs: SpendRun[], questions: SpendRun[] = []): SpendData => ({ email: '', now: new Date(NOW).toISOString(), days: 120, env: 'test', runs, questions,
  trips: { t: 'Trip' }, people: {}, packs: [{ name: 'p', credits: 10, price: 20, currency: 'SGD' }], quality: { trips: {}, flags: [] } });

test('spend overview: unmeasured runs are not zero, medians, margin', () => {
  const d = spend([run({ id: 'a', cost: 0.1 }), run({ id: 'b', cost: 0.3 }), run({ id: 'c', cost: null, collected: false, session: 'https://claude.ai/x' })]);
  const o = overview(d, '30', NOW, 1.35);
  assert.equal(o.measured.length, 2);
  assert.equal(o.waiting, 1);
  assert.ok(Math.abs(o.spend - 0.4) < 1e-9);
  assert.ok(Math.abs(o.perApplyMedian! - 0.2) < 1e-9);
  assert.ok(Math.abs(o.marginPerCreditSgd! - (2 - 0.2 * 1.35)) < 1e-9);
  assert.equal(median([3, 1, 2]), 2);
});

test('spend checks: low cache, single-request runs and outliers are found and ranked', () => {
  const runs = [1, 2, 3, 4, 5, 6].map(i => run({ id: 'r' + i, rows: i <= 3 ? 1 : 5 }));
  runs.push(run({ id: 'big', cost: 2 }));
  const qs = [1, 2, 3].map(i => run({ id: 'q' + i, kind: 'question', cacheRead: 100, input: 5000, cacheWrite: 5000 }));
  const s = suggestions(spend(runs, qs), '30', NOW);
  assert.deepEqual(s.map(x => x.id), ['cache', 'outliers', 'single']);
  assert.deepEqual(s.find(x => x.id === 'outliers')!.runs, ['big']);
  assert.equal(runTag(run({ cost: 2 }), 0.2), 'Over US$1.50');
  assert.equal(runTag(run({ cost: 0.9 }), 0.2), '5× the median');
  assert.equal(runTag(run({ rows: 1 }), 0.2), 'Single request');
});

test('spend by day has every day, and the CSV neutralises formulas', () => {
  const d = spend([run({ cost: 0.5 })]);
  const days = byDay(allRuns(d), '7', NOW);
  assert.ok(days.length >= 7 && days.length <= 8);
  assert.ok(Math.abs(days[days.length - 1]!.apply - 0.5) < 1e-9);
  assert.match(runsCsv([{ ...run({ name: '=HYPERLINK("x")' }), t: NOW }], {}), /"'=HYPERLINK\(""x""\)"/);
});

const kase = (o: Partial<CaseData> = {}): CaseData => ({
  me: { email: 's@x.com', role: 'Owner' }, now: NOW,
  case: { ref: 'JF-1', source: 'Help', kind: 'access', message: 'no code', details: '', trip: 't', name: 'Mei T.', email: 'mei.t@work.com', time: NOW - H, status: '' },
  trip: { name: 'Danang', start: '', end: '', tz: '', place: '' },
  records: [{ time: NOW - 2 * H, where: 'Email log', what: 'code', status: 'Failed: bounced', email: 'mei.t@work.com' }],
  invites: ['mei.tan@work.com', 'org@work.com'], codeTimes: [1, 2, 3, 4, 5].map(i => NOW - i * 5 * 60e3), state: null, history: [], staff: {}, ...o
});

test('case summary: the bounced address and the invite it was meant to be', () => {
  const s = summarise(kase());
  assert.equal(s.meant, 'mei.tan@work.com');
  assert.match(s.text, /invite went to mei\.tan@work\.com/);
  assert.match(s.text, /code limit/);
  assert.deepEqual(s.fixes, ['clearLimit', 'resendInvite', 'openPerson']);
  assert.match(draftReply(kase(), s, 'JY'), /Your invite to Danang went to mei\.tan@work\.com/);
});

test('case summary: someone already on the trip gets no "did you mean"', () => {
  const s = summarise(kase({ invites: ['mei.t@work.com'], codeTimes: [] , records: [] }));
  assert.equal(s.meant, '');
  assert.deepEqual(s.fixes, ['openPerson']);
});
